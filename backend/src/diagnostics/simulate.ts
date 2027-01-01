import { masteryFromHistory, priority, rankTopics, seededRandom } from './mastery';

/**
 * SRS REQ-EVL-6: run simulated students through the diagnostic engine and measure how often it finds
 * their truly weakest topics.
 *
 * Each simulated student has a hidden chance of answering correctly in every topic they practise. Weak
 * topics (the "known weak topics") get a low chance, the others a high one. The student answers
 * `answersPerTopic` questions per topic; the engine only sees those answers. We then compare:
 *   - the engine's top 3: rankTopics() on the estimated mastery (the dashboard's ranking)
 *   - the true top 3: the same priority formula with the hidden chance, P = w (1 - p)
 * Top-3 hit rate = share of the true top 3 that the engine also puts in its top 3 (target 0.80, REQ-EVL-7).
 */
export interface SimTopic {
  id: string;
  weightage: number;
}

export interface SimSettings {
  students: number;
  topicsPerStudent: number; // topics each student practises
  weakTopics: number; // of those, how many are weak
  answersPerTopic: number;
  weakChance: [number, number]; // range of the hidden chance of a right answer in a weak topic
  strongChance: [number, number]; // ... and in the other topics
  alpha: number;
  seed: number;
}

export const DEFAULT_SIM: SimSettings = {
  students: 1000,
  topicsPerStudent: 10,
  weakTopics: 3,
  answersPerTopic: 10,
  weakChance: [0.2, 0.45],
  strongChance: [0.65, 0.95],
  alpha: 0.3,
  seed: 2026,
};

export interface SimResult {
  hitRate: number; // mean share of the true top 3 found in the engine's top 3
  allThree: number; // share of students where all 3 matched
  students: number;
}

export function simulate(topics: SimTopic[], settings: SimSettings = DEFAULT_SIM): SimResult {
  const random = seededRandom(settings.seed);
  const between = ([lo, hi]: [number, number]) => lo + (hi - lo) * random();
  let hits = 0;
  let allThree = 0;

  for (let s = 0; s < settings.students; s += 1) {
    // Choose this student's topics (partial Fisher-Yates) and hide a chance of success for each
    const pool = [...topics];
    for (let i = 0; i < settings.topicsPerStudent; i += 1) {
      const j = i + Math.floor(random() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const practised = pool.slice(0, settings.topicsPerStudent).map((t, i) => ({
      ...t,
      chance: between(i < settings.weakTopics ? settings.weakChance : settings.strongChance),
    }));

    const estimated = practised.map((t) => {
      const answers = Array.from({ length: settings.answersPerTopic }, () => random() < t.chance);
      const { mastery, attemptCount } = masteryFromHistory(answers, settings.alpha);
      return { topicId: t.id, weightage: t.weightage, mastery, attempts: attemptCount };
    });
    const engineTop = new Set(rankTopics(estimated).slice(0, 3).map((t) => t.topicId));
    const trueTop = [...practised].sort((a, b) => priority(b.weightage, b.chance) - priority(a.weightage, a.chance)).slice(0, 3);
    const found = trueTop.filter((t) => engineTop.has(t.id)).length;
    hits += found / 3;
    if (found === 3) allThree += 1;
  }
  return { hitRate: hits / settings.students, allThree: allThree / settings.students, students: settings.students };
}
