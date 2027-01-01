/**
 * The diagnostic model (proposal 5.1, SRS 4.5), as plain functions so it can be tested and explained:
 *
 *   after each answer:  M_t <- (1 - alpha) * M_t + alpha * c     (c = 1 correct, 0 wrong; M_t starts at 0.5)
 *   study priority:     P_t = w_t * (1 - M_t)                      (high = heavily tested AND weak)
 *   ranked only when a topic has at least MIN_ATTEMPTS answers ("insufficient data" otherwise)
 *
 * The frontend uses the same formula for the dashboard table (frontend/src/lib/mastery.ts).
 */
import { INITIAL_MASTERY } from '../schemas/topic-mastery.schema';

export { INITIAL_MASTERY };
export const DEFAULT_ALPHA = 0.3;
export const MIN_ATTEMPTS = 5;

/** One answer's effect on a mastery score. */
export function updateMastery(mastery: number, correct: boolean, alpha: number = DEFAULT_ALPHA): number {
  return (1 - alpha) * mastery + alpha * (correct ? 1 : 0);
}

export function priority(weightage: number, mastery: number): number {
  return weightage * (1 - mastery);
}

/**
 * REQ-DIA-7: the mastery score is reproducible from the stored attempts alone.
 * `answers` must be in time order (oldest first), as stored in the attempts collection.
 */
export function masteryFromHistory(answers: boolean[], alpha: number = DEFAULT_ALPHA): { mastery: number; attemptCount: number } {
  const mastery = answers.reduce((m, correct) => updateMastery(m, correct, alpha), INITIAL_MASTERY);
  return { mastery, attemptCount: answers.length };
}

export interface TopicScore {
  topicId: string;
  weightage: number;
  mastery: number;
  attempts: number;
}

/** Topics with enough data, highest priority first (REQ-DIA-4, REQ-DIA-5). */
export function rankTopics<T extends TopicScore>(topics: T[]): T[] {
  return topics
    .filter((t) => t.attempts >= MIN_ATTEMPTS)
    .sort((a, b) => priority(b.weightage, b.mastery) - priority(a.weightage, a.mastery) || a.topicId.localeCompare(b.topicId));
}

/**
 * REQ-PRQ-7 adaptive quizzing: pick a topic for each of `count` questions, with probability proportional to
 * P_t. Topics never practised count with M_t = 0.5, so they are offered too. `available` caps how many
 * questions a topic can still give; a topic that runs out is left out of later draws.
 * `random` returns a number in [0, 1); tests pass a seeded one.
 */
export function sampleTopicsByPriority(
  topics: TopicScore[],
  count: number,
  available: Map<string, number>,
  random: () => number = Math.random,
): string[] {
  const left = new Map(available);
  const picks: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const candidates = topics.filter((t) => (left.get(t.topicId) ?? 0) > 0);
    if (candidates.length === 0) break;
    const weights = candidates.map((t) => priority(t.weightage, t.mastery));
    const total = weights.reduce((a, b) => a + b, 0);
    let chosen = candidates[candidates.length - 1];
    if (total > 0) {
      let r = random() * total;
      for (let j = 0; j < candidates.length; j += 1) {
        r -= weights[j];
        if (r < 0) {
          chosen = candidates[j];
          break;
        }
      }
    } else {
      // Every candidate fully mastered (P = 0): pick uniformly rather than not at all
      chosen = candidates[Math.floor(random() * candidates.length)];
    }
    picks.push(chosen.topicId);
    left.set(chosen.topicId, (left.get(chosen.topicId) ?? 0) - 1);
  }
  return picks;
}

/** A small seeded random generator (mulberry32), so simulations and tests repeat exactly. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
