/**
 * Practice quizzes, the diagnostic engine and the dashboard end to end: the real AppModule (JWT guard,
 * ValidationPipe, Mongoose) against a throwaway MongoDB, with the syllabus seeded by the real seed code.
 */
import { INestApplication, Logger } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import { configureApp } from '../src/app.setup';
import { seededRandom } from '../src/diagnostics/mastery';
import { recomputeMastery } from '../src/diagnostics/recompute';
import { QUIZ_RANDOM } from '../src/quiz/quiz.service';
import { seedTopics } from '../src/syllabus/seed-topics';
import { computeWeights, loadSyllabus } from '../src/syllabus/syllabus';
import { User } from '../src/schemas/user.schema';

jest.setTimeout(120_000);

const PASSWORD = 'Secret123';

describe('quiz, diagnostics and dashboard against a real MongoDB (e2e)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let db: Connection;
  let users: Model<User>;
  const topicIds: Record<string, Types.ObjectId> = {};
  const book = new Types.ObjectId();
  const chunk = new Types.ObjectId();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('medprep_quiz_e2e');
    process.env.LOGIN_2FA = 'false';
    const { AppModule } = await import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(QUIZ_RANDOM)
      .useValue(seededRandom(2026))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, 'http://localhost:5173');
    await app.init();
    db = app.get<Connection>(getConnectionToken());
    users = db.model<User>('User');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // autoIndex is off in the app (db:setup creates indexes), so create the ones these tests rely on
    for (const name of ['Attempt', 'TopicMastery', 'User']) await db.model(name).syncIndexes();

    await seedTopics(db.db!, computeWeights(loadSyllabus()));
    for (const t of await db.collection('topics').find().toArray()) topicIds[t.name as string] = t._id as Types.ObjectId;
    await db.collection('source_documents').insertOne({ _id: book, source: 'STBB_Biology_XI.pdf', type: 'textbook' });
    await db.collection('chunks').insertOne({ _id: chunk, docId: book, page: 112, text: 'Enzymes are biological catalysts...' });

    // 6 Enzymes questions (key = option 1), 3 Bioenergetics, 2 Electrostatics (physics)
    const question = (topic: string, i: number) => ({
      topicId: topicIds[topic],
      sourceChunkIds: [chunk],
      stem: `${topic} question ${i}?`,
      options: ['wrong A', 'right B', 'wrong C', 'wrong D'],
      answerKey: 1,
      explanation: `Because the textbook says so (${topic} ${i}).`,
      aiGenerated: true,
    });
    await db.collection('questions').insertMany([
      ...[1, 2, 3, 4, 5, 6].map((i) => question('Enzymes', i)),
      ...[1, 2, 3].map((i) => question('Bioenergetics', i)),
      ...[1, 2].map((i) => question('Electrostatics', i)),
    ]);
  });

  beforeEach(async () => {
    for (const name of ['users', 'quiz_sessions', 'attempts', 'topic_mastery']) await db.collection(name).deleteMany({});
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    await mongo?.stop();
  });

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function student(email: string): Promise<string> {
    await users.create({ name: 'Test Student', email, passwordHash: await bcrypt.hash(PASSWORD, 10), role: 'student', emailVerified: true });
    const res = await http().post('/auth/login').send({ email, password: PASSWORD });
    return res.body.accessToken as string;
  }

  const startTopic = (token: string, topic: string, count = 5) =>
    http().post('/quiz/sessions').set(auth(token)).send({ mode: 'topic', topicId: topicIds[topic].toString(), count });
  const answer = (token: string, sessionId: string, questionId: string, selectedOption: number) =>
    http().post(`/quiz/sessions/${sessionId}/answers`).set(auth(token)).send({ questionId, selectedOption });

  it('every route needs a login', async () => {
    expect((await http().get('/quiz/catalog')).status).toBe(401);
    expect((await http().post('/quiz/sessions').send({ mode: 'adaptive' })).status).toBe(401);
    expect((await http().get('/dashboard')).status).toBe(401);
  });

  it('catalog: the 3 subjects with all 52 syllabus topics and their question counts', async () => {
    const token = await student('cat@example.com');
    const res = await http().get('/quiz/catalog').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.map((s: { key: string }) => s.key)).toEqual(['biology', 'chemistry', 'physics']);
    const topics = res.body.flatMap((s: { topics: { name: string; questionCount: number }[] }) => s.topics);
    expect(topics).toHaveLength(52);
    expect(topics.find((t: { name: string }) => t.name === 'Enzymes').questionCount).toBe(6);
    expect(topics.find((t: { name: string }) => t.name === 'Evolution').questionCount).toBe(0);
  });

  it('topic quiz: 5 questions of the topic, one minute each, and never the answer key', async () => {
    const token = await student('topic@example.com');
    const res = await startTopic(token, 'Enzymes', 5);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ mode: 'topic', title: 'Biology · Enzymes', timeLimit: 300 });
    expect(res.body.questions).toHaveLength(5);
    for (const q of res.body.questions) {
      expect(q).toMatchObject({ topic: 'Enzymes', subject: 'Biology', aiGenerated: true, options: ['wrong A', 'right B', 'wrong C', 'wrong D'] });
      expect(q.answerKey).toBeUndefined();
      expect(q.explanation).toBeUndefined();
    }
    const session = await db.collection('quiz_sessions').findOne({ _id: new Types.ObjectId(res.body.sessionId as string) });
    expect(session).toMatchObject({ mode: 'topic', status: 'in_progress', score: 0, timeLimit: 300 });
    expect(session!.questionIds).toHaveLength(5);
  });

  it('answering records the attempt, updates mastery (0.5 -> 0.65 -> 0.455) and returns the explanation with its citation', async () => {
    const token = await student('answer@example.com');
    const quiz = (await startTopic(token, 'Enzymes', 5)).body;
    const [q1, q2] = quiz.questions;

    const right = await answer(token, quiz.sessionId, q1.id, 1);
    expect(right.status).toBe(200);
    expect(right.body).toMatchObject({ correct: true, answerKey: 1, source: { book: 'Biology XI', page: 112 } });
    expect(right.body.explanation).toContain('Because the textbook says so');
    expect(right.body.topic).toEqual({ name: 'Enzymes', masteryBefore: 0.5, mastery: expect.closeTo(0.65, 10), attempts: 1 });

    const wrong = await answer(token, quiz.sessionId, q2.id, 3);
    expect(wrong.body).toMatchObject({ correct: false, answerKey: 1 });
    expect(wrong.body.topic.mastery).toBeCloseTo(0.455, 10);
    expect(wrong.body.topic.attempts).toBe(2);

    const attempts = await db.collection('attempts').find().sort({ timestamp: 1 }).toArray();
    expect(attempts.map((a) => [a.selectedOption, a.correct])).toEqual([[1, true], [3, false]]);
    const row = await db.collection('topic_mastery').findOne({ topicId: topicIds.Enzymes });
    expect(row!.mastery).toBeCloseTo(0.455, 10);
    expect(row!.attemptCount).toBe(2);
  });

  it('refuses a second answer, a foreign question, an impossible option and other people’s quizzes', async () => {
    const token = await student('rules@example.com');
    const other = await student('other@example.com');
    const quiz = (await startTopic(token, 'Enzymes', 5)).body;
    const q = quiz.questions[0];
    expect((await answer(token, quiz.sessionId, q.id, 1)).status).toBe(200);

    const twice = await answer(token, quiz.sessionId, q.id, 0);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('ALREADY_ANSWERED');
    expect((await answer(token, quiz.sessionId, new Types.ObjectId().toString(), 0)).status).toBe(400);
    expect((await answer(token, quiz.sessionId, quiz.questions[1].id, 7)).status).toBe(400);
    expect((await answer(other, quiz.sessionId, quiz.questions[1].id, 1)).status).toBe(404);
    expect((await answer(token, 'not-an-id', q.id, 1)).status).toBe(404);
    expect(await db.collection('attempts').countDocuments()).toBe(1);
  });

  it('finish: score out of the questions asked; skipped questions have no attempt; no answers after finishing', async () => {
    const token = await student('finish@example.com');
    const quiz = (await startTopic(token, 'Enzymes', 5)).body;
    await answer(token, quiz.sessionId, quiz.questions[0].id, 1);
    await answer(token, quiz.sessionId, quiz.questions[1].id, 1);
    await answer(token, quiz.sessionId, quiz.questions[2].id, 0);

    const done = await http().post(`/quiz/sessions/${quiz.sessionId}/finish`).set(auth(token));
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ score: 2, answered: 3, total: 5 });
    const session = await db.collection('quiz_sessions').findOne({ _id: new Types.ObjectId(quiz.sessionId as string) });
    expect(session).toMatchObject({ status: 'completed', score: 2 });
    const late = await answer(token, quiz.sessionId, quiz.questions[3].id, 1);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('QUIZ_FINISHED');
  });

  it('a repeated quiz shows questions the student has not answered yet first', async () => {
    const token = await student('repeat@example.com');
    const first = (await startTopic(token, 'Enzymes', 5)).body;
    for (const q of first.questions) await answer(token, first.sessionId, q.id, 1);
    const seen = new Set(first.questions.map((q: { id: string }) => q.id));
    const second = (await startTopic(token, 'Enzymes', 5)).body;
    expect(seen.has(second.questions[0].id)).toBe(false); // the 6th question comes first
  });

  it('clear errors: no questions yet (409), unknown topic (404), bad input (400)', async () => {
    const token = await student('errors@example.com');
    const empty = await startTopic(token, 'Evolution');
    expect(empty.status).toBe(409);
    expect(empty.body).toMatchObject({ code: 'NO_QUESTIONS', message: 'There are no practice questions for Evolution yet.' });
    expect((await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'topic', topicId: new Types.ObjectId().toString() })).status).toBe(404);
    expect((await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'topic' })).status).toBe(400);
    expect((await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'adaptive', count: 3 })).status).toBe(400);
    expect((await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'adaptive', subject: 'english' })).status).toBe(400);
  });

  it('adaptive quiz: mixes topics that have questions, and stays inside the chosen subject', async () => {
    const token = await student('adaptive@example.com');
    const all = await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'adaptive', count: 10 });
    expect(all.status).toBe(201);
    expect(all.body.title).toBe('Weakest topics first · All subjects');
    expect(all.body.questions).toHaveLength(10);
    expect(new Set(all.body.questions.map((q: { id: string }) => q.id)).size).toBe(10);

    const physics = await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'adaptive', subject: 'physics', count: 5 });
    expect(physics.body.title).toBe('Weakest topics first · Physics');
    expect(physics.body.questions.map((q: { topic: string }) => q.topic)).toEqual(['Electrostatics', 'Electrostatics']); // only 2 exist
  });

  it('adaptive quiz prefers the weak topic: P_t = w_t (1 - M_t)', async () => {
    const token = await student('prefer@example.com');
    const me = await users.findOne({ email: 'prefer@example.com' });
    // Bioenergetics weak, Enzymes mastered; same weightage, so P is 0.9 w versus 0.05 w
    await db.collection('topic_mastery').insertMany([
      { userId: me!._id, topicId: topicIds.Bioenergetics, mastery: 0.1, attemptCount: 10 },
      { userId: me!._id, topicId: topicIds.Enzymes, mastery: 0.95, attemptCount: 10 },
    ]);
    const quiz = (await http().post('/quiz/sessions').set(auth(token)).send({ mode: 'adaptive', subject: 'biology', count: 5 })).body;
    const fromWeak = quiz.questions.filter((q: { topic: string }) => q.topic === 'Bioenergetics').length;
    expect(fromWeak).toBe(3); // all its questions, before the mastered topic gets the rest
  });

  it('dashboard: own attempts, accuracy per subject, all 52 topics with weightage and mastery; others see nothing of it', async () => {
    const token = await student('dash@example.com');
    const quiz = (await startTopic(token, 'Enzymes', 5)).body;
    await answer(token, quiz.sessionId, quiz.questions[0].id, 1);
    await answer(token, quiz.sessionId, quiz.questions[1].id, 0);

    const res = await http().get('/dashboard').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ correct: 1, attempts: 2, topicsPractised: 1, subjectsPractised: 1 });
    expect(res.body.subjects).toEqual([
      { subject: 'Biology', attempts: 2, correct: 1 },
      { subject: 'Chemistry', attempts: 0, correct: 0 },
      { subject: 'Physics', attempts: 0, correct: 0 },
    ]);
    expect(res.body.topics).toHaveLength(52);
    const enzymes = res.body.topics.find((t: { name: string }) => t.name === 'Enzymes');
    expect(enzymes).toMatchObject({ subject: 'Biology', weightage: 0.5 / 16, attempts: 2 });
    expect(enzymes.mastery).toBeCloseTo(0.455, 10);
    expect(res.body.topics.find((t: { name: string }) => t.name === 'Waves')).toMatchObject({ mastery: 0.5, attempts: 0 });

    const other = await student('dash-other@example.com');
    const theirs = await http().get('/dashboard').set(auth(other));
    expect(theirs.body.summary).toEqual({ correct: 0, attempts: 0, topicsPractised: 0, subjectsPractised: 0 });
  });

  it('REQ-DIA-7: stored mastery equals a recompute from the attempt history, and a drifted row is repaired', async () => {
    const token = await student('recompute@example.com');
    const quiz = (await startTopic(token, 'Enzymes', 5)).body;
    for (const [i, option] of [1, 0, 1, 1].entries()) await answer(token, quiz.sessionId, quiz.questions[i].id, option);

    expect(await recomputeMastery(db.db!, 0.3, { write: false })).toEqual({ rows: 1, changed: 0 });
    await db.collection('topic_mastery').updateOne({ topicId: topicIds.Enzymes }, { $set: { mastery: 0.99 } });
    expect(await recomputeMastery(db.db!, 0.3, { write: false })).toEqual({ rows: 1, changed: 1 });
    expect(await recomputeMastery(db.db!, 0.3)).toEqual({ rows: 1, changed: 1 });
    const row = await db.collection('topic_mastery').findOne({ topicId: topicIds.Enzymes });
    // 0.5 -> 0.65 (right) -> 0.455 (wrong) -> 0.6185 -> 0.73295
    expect(row!.mastery).toBeCloseTo(0.73295, 10);
  });

  it('seeding the syllabus again changes no ids', async () => {
    const before = await db.collection('topics').find().sort({ name: 1 }).toArray();
    const report = await seedTopics(db.db!, computeWeights(loadSyllabus()));
    expect(report).toMatchObject({ subjects: 3, topicsCreated: 0, topicsUpdated: 52, topicsRetired: [] });
    const after = await db.collection('topics').find().sort({ name: 1 }).toArray();
    expect(after.map((t) => t._id.toString())).toEqual(before.map((t) => t._id.toString()));
  });
});
