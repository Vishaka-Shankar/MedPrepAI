import { computeWeights, loadSyllabus } from '../syllabus/syllabus';
import { DEFAULT_SIM, simulate } from './simulate';

const topics = computeWeights(loadSyllabus()).flatMap((s) => s.topics.map((t) => ({ id: `${s.code}/${t.name}`, weightage: t.weightage })));
const quick = { ...DEFAULT_SIM, students: 300 };

describe('REQ-EVL-6 simulated students', () => {
  it('repeats exactly for the same seed', () => {
    expect(simulate(topics, quick)).toEqual(simulate(topics, quick));
  });

  it('finds the weak topics far more often than chance (3 random picks of 10 = 0.30)', () => {
    expect(simulate(topics, quick).hitRate).toBeGreaterThan(0.6);
  });

  it('with a small alpha and plenty of practice the engine reaches the 0.80 target', () => {
    expect(simulate(topics, { ...quick, alpha: 0.1, answersPerTopic: 30 }).hitRate).toBeGreaterThanOrEqual(0.8);
  });

  it('when the weak topics are clearly weak, it finds them almost always', () => {
    const clear = { ...quick, weakChance: [0.05, 0.1] as [number, number], strongChance: [0.9, 0.95] as [number, number] };
    expect(simulate(topics, clear).hitRate).toBeGreaterThan(0.9);
  });
});
