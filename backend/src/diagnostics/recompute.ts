import { Db, ObjectId } from 'mongodb';
import { masteryFromHistory } from './mastery';

export interface RecomputeReport {
  rows: number; // (student, topic) pairs with at least one attempt
  changed: number; // rows whose stored mastery or attempt count differed
}

/**
 * REQ-DIA-7: rebuild every topic_mastery row from the attempts collection alone (oldest answer first).
 * With `write: false` it only reports how many stored rows differ (a check that nothing drifted).
 */
export async function recomputeMastery(db: Db, alpha: number, options: { write: boolean } = { write: true }): Promise<RecomputeReport> {
  const histories = await db
    .collection('attempts')
    .aggregate<{ _id: { userId: ObjectId; topicId: ObjectId }; answers: boolean[] }>([
      { $sort: { timestamp: 1, _id: 1 } },
      { $lookup: { from: 'questions', localField: 'questionId', foreignField: '_id', as: 'q' } },
      { $match: { 'q.0': { $exists: true } } },
      { $group: { _id: { userId: '$userId', topicId: { $first: '$q.topicId' } }, answers: { $push: '$correct' } } },
    ])
    .toArray();

  let changed = 0;
  for (const h of histories) {
    const { mastery, attemptCount } = masteryFromHistory(h.answers, alpha);
    const stored = await db.collection('topic_mastery').findOne(h._id);
    const same = stored && stored.attemptCount === attemptCount && Math.abs((stored.mastery as number) - mastery) < 1e-9;
    if (same) continue;
    changed += 1;
    if (options.write) {
      const now = new Date();
      await db
        .collection('topic_mastery')
        .updateOne(h._id, { $set: { mastery, attemptCount, updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true });
    }
  }
  return { rows: histories.length, changed };
}
