import { Db, ObjectId } from 'mongodb';
import { WeightedSubject } from './syllabus';

export interface SeedReport {
  subjects: number;
  topicsCreated: number;
  topicsUpdated: number;
  // Topics already in the database that the syllabus no longer lists: kept (questions may point to them)
  // but given weightage 0, so the weights in use still sum to 1.
  topicsRetired: string[];
}

/**
 * Writes the syllabus into `subjects` and `topics`. Safe to run again: subjects are matched by code and
 * topics by (subject, name), so ids never change and questions, attempts and mastery rows stay valid.
 */
export async function seedTopics(db: Db, subjects: WeightedSubject[], now: Date = new Date()): Promise<SeedReport> {
  const report: SeedReport = { subjects: 0, topicsCreated: 0, topicsUpdated: 0, topicsRetired: [] };
  for (const subject of subjects) {
    const saved = await db.collection('subjects').findOneAndUpdate(
      { code: subject.code },
      { $set: { name: subject.name, weightShare: subject.weightShare, updatedAt: now }, $setOnInsert: { code: subject.code, createdAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
    const subjectId = saved!._id as ObjectId;
    report.subjects += 1;

    for (const topic of subject.topics) {
      const result = await db.collection('topics').updateOne(
        { subjectId, name: topic.name },
        { $set: { weightage: topic.weightage, updatedAt: now }, $setOnInsert: { subjectId, name: topic.name, createdAt: now } },
        { upsert: true },
      );
      if (result.upsertedCount) report.topicsCreated += 1;
      else report.topicsUpdated += 1;
    }

    const keep = subject.topics.map((t) => t.name);
    const retired = await db.collection('topics').find({ subjectId, name: { $nin: keep } }, { projection: { name: 1 } }).toArray();
    if (retired.length) {
      await db.collection('topics').updateMany({ _id: { $in: retired.map((t) => t._id) } }, { $set: { weightage: 0, updatedAt: now } });
      report.topicsRetired.push(...retired.map((t) => `${subject.name} / ${String(t.name)}`));
    }
  }
  return report;
}
