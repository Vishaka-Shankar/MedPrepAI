import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SUBJECT_CODES } from '../chat/subjects';
import { INITIAL_MASTERY } from '../diagnostics/mastery';
import { Attempt } from '../schemas/attempt.schema';
import { Subject } from '../schemas/subject.schema';
import { Topic } from '../schemas/topic.schema';
import { TopicMastery } from '../schemas/topic-mastery.schema';

export interface TopicStatView {
  topicId: string;
  subject: string;
  name: string;
  weightage: number; // w_t
  mastery: number; // M_t (0.5 until the first answer)
  attempts: number;
}
export interface SubjectStatView {
  subject: string;
  attempts: number;
  correct: number;
}
export interface DashboardView {
  summary: { correct: number; attempts: number; topicsPractised: number; subjectsPractised: number };
  subjects: SubjectStatView[];
  topics: TopicStatView[];
}

/**
 * GET /dashboard (SRS 4.6): the logged-in student's own numbers only (REQ-DSH-5).
 * Mastery comes from topic_mastery (kept up to date after every answer); attempts and accuracy are
 * counted from the attempts collection. The page ranks the topics with P_t = w_t (1 - M_t).
 */
@Injectable()
export class DashboardService {
  constructor(
    @InjectModel(Subject.name) private readonly subjects: Model<Subject>,
    @InjectModel(Topic.name) private readonly topics: Model<Topic>,
    @InjectModel(TopicMastery.name) private readonly mastery: Model<TopicMastery>,
    @InjectModel(Attempt.name) private readonly attempts: Model<Attempt>,
  ) {}

  async forUser(userId: string): Promise<DashboardView> {
    const user = new Types.ObjectId(userId);
    const codes = Object.values(SUBJECT_CODES);
    const subjects = (await this.subjects.find({ code: { $in: codes } }).lean()).sort((a, b) => codes.indexOf(a.code as never) - codes.indexOf(b.code as never));
    const topics = await this.topics.find({ subjectId: { $in: subjects.map((s) => s._id) }, weightage: { $gt: 0 } }).sort({ _id: 1 }).lean();
    const rows = await this.mastery.find({ userId: user }).lean();
    const masteryOf = new Map(rows.map((r) => [r.topicId.toString(), r]));
    const subjectName = new Map(subjects.map((s) => [s._id.toString(), s.name]));

    // Attempts and correct answers per topic: attempt -> question -> topic
    const perTopic = await this.attempts.aggregate<{ _id: Types.ObjectId; attempts: number; correct: number }>([
      { $match: { userId: user } },
      { $lookup: { from: 'questions', localField: 'questionId', foreignField: '_id', as: 'q' } },
      { $group: { _id: { $first: '$q.topicId' }, attempts: { $sum: 1 }, correct: { $sum: { $cond: ['$correct', 1, 0] } } } },
    ]);
    const countsOf = new Map(perTopic.filter((p) => p._id).map((p) => [p._id.toString(), p]));

    const topicViews: TopicStatView[] = topics.map((t) => {
      const row = masteryOf.get(t._id.toString());
      return {
        topicId: t._id.toString(),
        subject: subjectName.get(t.subjectId.toString()) ?? '',
        name: t.name,
        weightage: t.weightage,
        mastery: row?.mastery ?? INITIAL_MASTERY,
        attempts: row?.attemptCount ?? 0,
      };
    });

    const subjectViews: SubjectStatView[] = subjects.map((s) => {
      const own = topics.filter((t) => t.subjectId.equals(s._id)).map((t) => countsOf.get(t._id.toString()));
      return {
        subject: s.name,
        attempts: own.reduce((sum, c) => sum + (c?.attempts ?? 0), 0),
        correct: own.reduce((sum, c) => sum + (c?.correct ?? 0), 0),
      };
    });

    const attempts = subjectViews.reduce((sum, s) => sum + s.attempts, 0);
    const correct = subjectViews.reduce((sum, s) => sum + s.correct, 0);
    return {
      summary: {
        correct,
        attempts,
        topicsPractised: topicViews.filter((t) => t.attempts > 0).length,
        subjectsPractised: subjectViews.filter((s) => s.attempts > 0).length,
      },
      subjects: subjectViews,
      topics: topicViews,
    };
  }
}
