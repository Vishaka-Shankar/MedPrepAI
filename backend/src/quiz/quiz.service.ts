import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SUBJECT_CODES, SubjectKey, subjectKeyForCode } from '../chat/subjects';
import { AppEnv } from '../config/env';
import { INITIAL_MASTERY, sampleTopicsByPriority, TopicScore, updateMastery } from '../diagnostics/mastery';
import { Attempt } from '../schemas/attempt.schema';
import { Chunk } from '../schemas/chunk.schema';
import { Question } from '../schemas/question.schema';
import { QuizSession } from '../schemas/quiz-session.schema';
import { SourceDocument } from '../schemas/source-document.schema';
import { Subject } from '../schemas/subject.schema';
import { Topic } from '../schemas/topic.schema';
import { TopicMastery } from '../schemas/topic-mastery.schema';
import { AnswerDto, DEFAULT_QUESTIONS, StartQuizDto } from './dto/quiz.dto';
import { bookTitle, SECONDS_PER_QUESTION, shuffle, unseenFirst } from './select';

/** Replaced in tests by a seeded generator, so question order is predictable. */
export const QUIZ_RANDOM = Symbol('QUIZ_RANDOM');

export interface CatalogTopic {
  id: string;
  name: string;
  questionCount: number;
}
export interface CatalogSubject {
  key: SubjectKey;
  name: string;
  topics: CatalogTopic[];
}

/** A question as the student sees it before answering: never the answer key. */
export interface QuizQuestionView {
  id: string;
  stem: string;
  options: string[];
  subject: string;
  topic: string;
  aiGenerated: boolean;
  year: number | null;
}
export interface QuizView {
  sessionId: string;
  mode: 'topic' | 'adaptive';
  title: string;
  timeLimit: number;
  questions: QuizQuestionView[];
}

export interface AnswerResult {
  correct: boolean;
  answerKey: number;
  explanation: string;
  source: { book: string; page: number | null } | null;
  topic: { name: string; masteryBefore: number; mastery: number; attempts: number };
}

export interface QuizResult {
  score: number;
  answered: number;
  total: number;
}

const ALL_SUBJECTS = 'All subjects';

@Injectable()
export class QuizService {
  private readonly alpha: number;

  constructor(
    @InjectModel(Question.name) private readonly questions: Model<Question>,
    @InjectModel(Topic.name) private readonly topics: Model<Topic>,
    @InjectModel(Subject.name) private readonly subjects: Model<Subject>,
    @InjectModel(QuizSession.name) private readonly sessions: Model<QuizSession>,
    @InjectModel(Attempt.name) private readonly attempts: Model<Attempt>,
    @InjectModel(TopicMastery.name) private readonly mastery: Model<TopicMastery>,
    @InjectModel(Chunk.name) private readonly chunks: Model<Chunk>,
    @InjectModel(SourceDocument.name) private readonly documents: Model<SourceDocument>,
    config: ConfigService<AppEnv, true>,
    @Inject(QUIZ_RANDOM) private readonly random: () => number,
  ) {
    this.alpha = config.get('MASTERY_ALPHA', { infer: true });
  }

  /** GET /quiz/catalog: subjects and their topics, with how many questions each topic has. */
  async catalog(): Promise<CatalogSubject[]> {
    const [subjects, topics, counts] = await Promise.all([
      this.subjects.find({ code: { $in: Object.values(SUBJECT_CODES) } }).lean(),
      this.topics.find({ weightage: { $gt: 0 } }).sort({ _id: 1 }).lean(),
      this.questions.aggregate<{ _id: Types.ObjectId; n: number }>([{ $group: { _id: '$topicId', n: { $sum: 1 } } }]),
    ]);
    const countOf = new Map(counts.map((c) => [c._id.toString(), c.n]));
    return (Object.keys(SUBJECT_CODES) as SubjectKey[])
      .map((key) => subjects.find((s) => s.code === SUBJECT_CODES[key]))
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((s) => ({
        key: subjectKeyForCode(s.code) as SubjectKey,
        name: s.name,
        topics: topics
          .filter((t) => t.subjectId.equals(s._id))
          .map((t) => ({ id: t._id.toString(), name: t.name, questionCount: countOf.get(t._id.toString()) ?? 0 })),
      }));
  }

  /** POST /quiz/sessions */
  async start(userId: string, dto: StartQuizDto): Promise<QuizView> {
    const count = dto.count ?? DEFAULT_QUESTIONS;
    const user = new Types.ObjectId(userId);
    let questionIds: string[];
    let title: string;
    let topicId: Types.ObjectId | undefined;

    if (dto.mode === 'topic') {
      const topic = await this.topics.findById(dto.topicId).lean();
      if (!topic) throw new NotFoundException('That topic does not exist');
      const subject = await this.subjects.findById(topic.subjectId).lean();
      topicId = topic._id;
      title = `${subject?.name ?? 'Topic'} · ${topic.name}`;
      questionIds = await this.pickFromTopic(user, topic._id, count);
      if (questionIds.length === 0) {
        throw new ConflictException({ statusCode: 409, code: 'NO_QUESTIONS', message: `There are no practice questions for ${topic.name} yet.` });
      }
    } else {
      const subjectName = dto.subject ? ((await this.subjects.findOne({ code: SUBJECT_CODES[dto.subject] }).lean())?.name ?? dto.subject) : ALL_SUBJECTS;
      title = `Weakest topics first · ${subjectName}`;
      questionIds = await this.pickAdaptive(user, dto.subject ?? null, count);
      if (questionIds.length === 0) {
        throw new ConflictException({ statusCode: 409, code: 'NO_QUESTIONS', message: 'There are no practice questions yet.' });
      }
    }

    const session = await this.sessions.create({
      userId: user,
      topicId,
      mode: dto.mode,
      timeLimit: questionIds.length * SECONDS_PER_QUESTION,
      status: 'in_progress',
      score: 0,
      questionIds: questionIds.map((id) => new Types.ObjectId(id)),
    });
    return { sessionId: session.id as string, mode: dto.mode, title, timeLimit: session.timeLimit!, questions: await this.views(questionIds) };
  }

  /** POST /quiz/sessions/:id/answers: records the attempt (REQ-PRQ-3) and updates mastery (REQ-DIA-2). */
  async answer(userId: string, sessionId: string, dto: AnswerDto): Promise<AnswerResult> {
    const session = await this.ownSession(userId, sessionId);
    if (session.status !== 'in_progress') {
      throw new ConflictException({ statusCode: 409, code: 'QUIZ_FINISHED', message: 'This quiz is already finished.' });
    }
    const questionId = new Types.ObjectId(dto.questionId);
    if (!session.questionIds.some((id) => id.equals(questionId))) throw new BadRequestException('That question is not part of this quiz');
    const question = await this.questions.findById(questionId).lean();
    if (!question) throw new NotFoundException('That question no longer exists');
    if (dto.selectedOption >= question.options.length) throw new BadRequestException('selectedOption is not one of the options');

    const correct = dto.selectedOption === question.answerKey;
    try {
      await this.attempts.create({
        userId: session.userId,
        questionId,
        quizSessionId: session._id,
        selectedOption: dto.selectedOption,
        correct,
        timestamp: new Date(),
      });
    } catch (err) {
      // The unique (quizSessionId, questionId) index: a second answer to the same question
      if ((err as { code?: number }).code === 11000) {
        throw new ConflictException({ statusCode: 409, code: 'ALREADY_ANSWERED', message: 'You already answered this question.' });
      }
      throw err;
    }
    if (correct) await this.sessions.updateOne({ _id: session._id }, { $inc: { score: 1 } });

    // One atomic update, so two answers at the same moment can't overwrite each other:
    // M_t <- (1 - alpha) * M_t + alpha * c, with M_t = 0.5 for a topic's first answer.
    const c = correct ? 1 : 0;
    const before = await this.mastery.collection.findOneAndUpdate(
      { userId: session.userId, topicId: question.topicId },
      [
        {
          $set: {
            mastery: { $add: [{ $multiply: [1 - this.alpha, { $ifNull: ['$mastery', INITIAL_MASTERY] }] }, this.alpha * c] },
            attemptCount: { $add: [{ $ifNull: ['$attemptCount', 0] }, 1] },
            createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
            updatedAt: '$$NOW',
          },
        },
      ],
      { upsert: true, returnDocument: 'before' },
    );
    const masteryBefore = typeof before?.mastery === 'number' ? before.mastery : INITIAL_MASTERY;
    const topic = await this.topics.findById(question.topicId, { name: 1 }).lean();

    return {
      correct,
      answerKey: question.answerKey,
      explanation: question.explanation ?? '',
      source: await this.sourceOf(question.sourceChunkIds?.[0]),
      topic: {
        name: topic?.name ?? 'Topic',
        masteryBefore,
        mastery: updateMastery(masteryBefore, correct, this.alpha),
        attempts: (typeof before?.attemptCount === 'number' ? before.attemptCount : 0) + 1,
      },
    };
  }

  /** POST /quiz/sessions/:id/finish. Unanswered (skipped) questions simply have no attempt. */
  async finish(userId: string, sessionId: string): Promise<QuizResult> {
    const session = await this.ownSession(userId, sessionId);
    if (session.status === 'in_progress') await this.sessions.updateOne({ _id: session._id }, { $set: { status: 'completed' } });
    const answered = await this.attempts.countDocuments({ quizSessionId: session._id });
    const score = await this.attempts.countDocuments({ quizSessionId: session._id, correct: true });
    return { score, answered, total: session.questionIds.length };
  }

  /** A session of this user, or 404 (also for someone else's session: never reveal that it exists). */
  private async ownSession(userId: string, sessionId: string) {
    const session = Types.ObjectId.isValid(sessionId) ? await this.sessions.findById(sessionId).lean() : null;
    if (!session || !session.userId.equals(userId)) throw new NotFoundException('Quiz not found');
    return session;
  }

  /** Up to `count` questions of one topic, never-answered first. */
  private async pickFromTopic(user: Types.ObjectId, topicId: Types.ObjectId, count: number): Promise<string[]> {
    const ids = (await this.questions.find({ topicId }, { _id: 1 }).lean()).map((q) => q._id.toString());
    return (await this.unseenOrder(user, ids)).slice(0, count);
  }

  /** REQ-PRQ-7: topics drawn in proportion to P_t = w_t (1 - M_t), then questions inside each topic. */
  private async pickAdaptive(user: Types.ObjectId, subject: SubjectKey | null, count: number): Promise<string[]> {
    const topicFilter: Record<string, unknown> = { weightage: { $gt: 0 } };
    if (subject) {
      const s = await this.subjects.findOne({ code: SUBJECT_CODES[subject] }).lean();
      if (!s) return [];
      topicFilter.subjectId = s._id;
    }
    const topics = await this.topics.find(topicFilter).lean();
    const byTopic = new Map<string, string[]>();
    for (const q of await this.questions.find({ topicId: { $in: topics.map((t) => t._id) } }, { topicId: 1 }).lean()) {
      const key = q.topicId.toString();
      byTopic.set(key, [...(byTopic.get(key) ?? []), q._id.toString()]);
    }
    const rows = await this.mastery.find({ userId: user, topicId: { $in: topics.map((t) => t._id) } }).lean();
    const masteryOf = new Map(rows.map((r) => [r.topicId.toString(), r]));
    const scores: TopicScore[] = topics
      .filter((t) => byTopic.has(t._id.toString()))
      .map((t) => {
        const row = masteryOf.get(t._id.toString());
        return { topicId: t._id.toString(), weightage: t.weightage, mastery: row?.mastery ?? INITIAL_MASTERY, attempts: row?.attemptCount ?? 0 };
      });
    const available = new Map(scores.map((s) => [s.topicId, byTopic.get(s.topicId)!.length]));
    const picks = sampleTopicsByPriority(scores, count, available, this.random);

    const wanted = new Map<string, number>();
    for (const id of picks) wanted.set(id, (wanted.get(id) ?? 0) + 1);
    const chosen: string[] = [];
    for (const [id, n] of wanted) chosen.push(...(await this.unseenOrder(user, byTopic.get(id)!)).slice(0, n));
    return shuffle(chosen, this.random);
  }

  private async unseenOrder(user: Types.ObjectId, ids: string[]): Promise<string[]> {
    const last = await this.attempts.aggregate<{ _id: Types.ObjectId; at: Date }>([
      { $match: { userId: user, questionId: { $in: ids.map((id) => new Types.ObjectId(id)) } } },
      { $group: { _id: '$questionId', at: { $max: '$timestamp' } } },
    ]);
    return unseenFirst(ids, new Map(last.map((l) => [l._id.toString(), l.at])), this.random);
  }

  /** The questions in the given order, without answer keys or explanations. */
  private async views(ids: string[]): Promise<QuizQuestionView[]> {
    const docs = await this.questions.find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } }).lean();
    const topics = await this.topics.find({ _id: { $in: docs.map((d) => d.topicId) } }).lean();
    const subjects = await this.subjects.find({ _id: { $in: topics.map((t) => t.subjectId) } }).lean();
    const topicOf = new Map(topics.map((t) => [t._id.toString(), t]));
    const subjectOf = new Map(subjects.map((s) => [s._id.toString(), s.name]));
    const byId = new Map(docs.map((d) => [d._id.toString(), d]));
    return ids
      .map((id) => byId.get(id))
      .filter((d): d is NonNullable<typeof d> => !!d)
      .map((d) => {
        const topic = topicOf.get(d.topicId.toString());
        return {
          id: d._id.toString(),
          stem: d.stem,
          options: d.options,
          subject: topic ? (subjectOf.get(topic.subjectId.toString()) ?? '') : '',
          topic: topic?.name ?? '',
          aiGenerated: d.aiGenerated,
          year: d.year ?? null,
        };
      });
  }

  /** Citation for the explanation: the book and page of the passage the question came from. */
  private async sourceOf(chunkId: Types.ObjectId | undefined): Promise<AnswerResult['source']> {
    if (!chunkId) return null;
    const chunk = await this.chunks.findById(chunkId, { docId: 1, page: 1 }).lean();
    if (!chunk) return null;
    const doc = await this.documents.findById(chunk.docId, { source: 1 }).lean();
    return { book: bookTitle(doc?.source), page: chunk.page ?? null };
  }
}
