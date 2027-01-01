import { checkSyllabus, computeWeights, loadSyllabus, Syllabus } from './syllabus';

describe('MDCAT syllabus weights', () => {
  it('reads the real config: 52 units in the three science subjects, PMDC 2025 MCQ counts', () => {
    const syllabus = loadSyllabus();
    expect(syllabus.subjects.map((s) => [s.code, s.mcqs, s.units.length])).toEqual([
      ['BIO', 81, 16],
      ['CHEM', 45, 20],
      ['PHY', 36, 16],
    ]);
  });

  it('topic weights sum to 1, and each subject gets its share of the 162 science MCQs', () => {
    const subjects = computeWeights(loadSyllabus());
    const all = subjects.flatMap((s) => s.topics.map((t) => t.weightage));
    expect(all.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(subjects.map((s) => s.weightShare)).toEqual([81 / 162, 45 / 162, 36 / 162]);
    // Equal split inside a subject: a Biology unit is worth 0.5 / 16
    expect(subjects[0].topics[0]).toEqual({ name: 'Acellular Life', weightage: 0.5 / 16 });
  });

  it('a unit "weight" changes its part of the subject share, not the subject total', () => {
    const syllabus: Syllabus = {
      subjects: [
        { key: 'biology', code: 'BIO', name: 'Biology', mcqs: 3, units: [{ name: 'A', subtopics: [], weight: 2 }, { name: 'B', subtopics: [] }] },
        { key: 'physics', code: 'PHY', name: 'Physics', mcqs: 1, units: [{ name: 'C', subtopics: [] }] },
      ],
    };
    const [bio, phy] = computeWeights(syllabus);
    expect(bio.topics.map((t) => t.weightage)).toEqual([0.5, 0.25]);
    expect(phy.topics).toEqual([{ name: 'C', weightage: 0.25 }]);
  });

  it('refuses a config the weights cannot be computed from', () => {
    const unit = { name: 'A', subtopics: [] };
    expect(() => checkSyllabus({ subjects: [] })).toThrow('no subjects');
    expect(() => checkSyllabus({ subjects: [{ key: 'b', code: 'B', name: 'Bio', mcqs: 0, units: [unit] }] })).toThrow('mcqs');
    expect(() => checkSyllabus({ subjects: [{ key: 'b', code: 'B', name: 'Bio', mcqs: 5, units: [unit, unit] }] })).toThrow('twice');
    expect(() => checkSyllabus({ subjects: [{ key: 'b', code: 'B', name: 'Bio', mcqs: 5, units: [{ ...unit, weight: -1 }] }] })).toThrow('positive');
  });
});
