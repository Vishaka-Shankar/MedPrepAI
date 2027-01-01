import {
  INITIAL_MASTERY,
  masteryFromHistory,
  priority,
  rankTopics,
  sampleTopicsByPriority,
  seededRandom,
  TopicScore,
  updateMastery,
} from './mastery';

describe('diagnostic model (proposal 5.1)', () => {
  it('M_t <- (1 - 0.3) * M_t + 0.3 * c, starting at 0.5', () => {
    expect(INITIAL_MASTERY).toBe(0.5);
    expect(updateMastery(0.5, true)).toBeCloseTo(0.65, 10);
    expect(updateMastery(0.5, false)).toBeCloseTo(0.35, 10);
    expect(updateMastery(0.65, false)).toBeCloseTo(0.455, 10);
    expect(updateMastery(0.5, true, 0.5)).toBeCloseTo(0.75, 10);
  });

  it('stays between 0 and 1 however long the streak', () => {
    let m = 0.5;
    for (let i = 0; i < 100; i += 1) m = updateMastery(m, true);
    expect(m).toBeLessThanOrEqual(1);
    expect(m).toBeGreaterThan(0.999);
    for (let i = 0; i < 100; i += 1) m = updateMastery(m, false);
    expect(m).toBeGreaterThanOrEqual(0);
    expect(m).toBeLessThan(0.001);
  });

  it('REQ-DIA-7: recomputing from the stored answers gives the same score as updating one by one', () => {
    const answers = [true, false, false, true, true, false, true];
    let live = INITIAL_MASTERY;
    for (const a of answers) live = updateMastery(live, a);
    expect(masteryFromHistory(answers)).toEqual({ mastery: live, attemptCount: 7 });
    expect(masteryFromHistory([])).toEqual({ mastery: 0.5, attemptCount: 0 });
  });

  it('P_t = w_t * (1 - M_t): the proposal example ranks the heavily tested topic first', () => {
    // Proposal 5.1: w 0.03 / M 0.40 (P 0.018) beats w 0.005 / M 0.20 (P 0.004), although the second is weaker
    expect(priority(0.03, 0.4)).toBeCloseTo(0.018, 10);
    expect(priority(0.005, 0.2)).toBeCloseTo(0.004, 10);
  });

  it('ranks by P_t and leaves out topics with fewer than 5 attempts', () => {
    const topics: TopicScore[] = [
      { topicId: 'rare-weak', weightage: 0.005, mastery: 0.2, attempts: 9 },
      { topicId: 'tested', weightage: 0.03, mastery: 0.4, attempts: 6 },
      { topicId: 'new', weightage: 0.05, mastery: 0.1, attempts: 4 },
      { topicId: 'strong', weightage: 0.03, mastery: 0.9, attempts: 20 },
    ];
    expect(rankTopics(topics).map((t) => t.topicId)).toEqual(['tested', 'rare-weak', 'strong']);
  });

  describe('adaptive sampling (REQ-PRQ-7)', () => {
    const topics: TopicScore[] = [
      { topicId: 'weak', weightage: 0.03, mastery: 0.2, attempts: 10 }, // P = 0.024
      { topicId: 'strong', weightage: 0.03, mastery: 0.9, attempts: 10 }, // P = 0.003
      { topicId: 'new', weightage: 0.01, mastery: 0.5, attempts: 0 }, // P = 0.005
    ];

    it('picks topics in proportion to P_t', () => {
      const plenty = new Map(topics.map((t) => [t.topicId, 100_000]));
      const picks = sampleTopicsByPriority(topics, 32_000, plenty, seededRandom(7));
      const share = (id: string) => picks.filter((p) => p === id).length / picks.length;
      expect(share('weak')).toBeCloseTo(0.024 / 0.032, 1);
      expect(share('new')).toBeCloseTo(0.005 / 0.032, 1);
      expect(share('strong')).toBeCloseTo(0.003 / 0.032, 1);
    });

    it('never asks a topic for more questions than it has, and stops when all run out', () => {
      const few = new Map([['weak', 2], ['strong', 1], ['new', 0]]);
      const picks = sampleTopicsByPriority(topics, 10, few, seededRandom(1));
      expect(picks.sort()).toEqual(['strong', 'weak', 'weak']);
    });

    it('still picks when every topic is fully mastered (P = 0)', () => {
      const done = topics.map((t) => ({ ...t, mastery: 1 }));
      const picks = sampleTopicsByPriority(done, 3, new Map(done.map((t) => [t.topicId, 5])), seededRandom(3));
      expect(picks).toHaveLength(3);
    });

    it('the seeded generator repeats exactly', () => {
      const a = seededRandom(42);
      const b = seededRandom(42);
      expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    });
  });
});
