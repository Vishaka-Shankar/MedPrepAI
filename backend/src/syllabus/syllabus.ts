import * as fs from 'fs';
import * as path from 'path';

/**
 * The MDCAT syllabus topics (config/mdcat-syllabus-2025.json at the repo root) and the weightage w_t
 * of each topic, used by `npm run db:seed-topics`.
 *
 * PMDC publishes the number of MCQs per subject (2025: Biology 81, Chemistry 45, Physics 36), not per
 * unit. So a subject's share of the science MCQs is split over its units in proportion to each unit's
 * `weight` (1 when not set, i.e. equally). Every topic weight is then share x unit part, and all topic
 * weights together sum to 1 (SRS REQ-DIA-3).
 */
export const SYLLABUS_FILE = path.resolve(__dirname, '../../../config/mdcat-syllabus-2025.json');

export interface SyllabusUnit {
  name: string;
  subtopics: string[];
  // Relative weight inside the subject (default 1). Lets the team use past-paper topic frequency later.
  weight?: number;
}

export interface SyllabusSubject {
  key: string; // biology | chemistry | physics
  code: string; // BIO | CHEM | PHY, the subjects.code the rag-service uses
  name: string;
  mcqs: number; // MCQs in the MDCAT paper
  units: SyllabusUnit[];
}

export interface Syllabus {
  subjects: SyllabusSubject[];
}

export interface WeightedTopic {
  name: string;
  weightage: number;
}

export interface WeightedSubject {
  key: string;
  code: string;
  name: string;
  weightShare: number; // share of the science MCQs (0..1); the shares sum to 1
  topics: WeightedTopic[];
}

export function loadSyllabus(file: string = SYLLABUS_FILE): Syllabus {
  const syllabus = JSON.parse(fs.readFileSync(file, 'utf8')) as Syllabus;
  checkSyllabus(syllabus);
  return syllabus;
}

/** Throws a clear message for a config the weights can't be computed from. */
export function checkSyllabus(syllabus: Syllabus): void {
  if (!Array.isArray(syllabus.subjects) || syllabus.subjects.length === 0) throw new Error('The syllabus has no subjects');
  for (const subject of syllabus.subjects) {
    if (!(subject.mcqs > 0)) throw new Error(`${subject.name}: mcqs must be a positive number`);
    if (!subject.units?.length) throw new Error(`${subject.name}: no units`);
    const names = new Set<string>();
    for (const unit of subject.units) {
      if (!unit.name?.trim()) throw new Error(`${subject.name}: a unit has no name`);
      if (names.has(unit.name)) throw new Error(`${subject.name}: unit "${unit.name}" appears twice`);
      names.add(unit.name);
      if (unit.weight !== undefined && !(unit.weight > 0)) throw new Error(`${subject.name} / ${unit.name}: weight must be positive`);
    }
  }
}

export function computeWeights(syllabus: Syllabus): WeightedSubject[] {
  const totalMcqs = syllabus.subjects.reduce((sum, s) => sum + s.mcqs, 0);
  return syllabus.subjects.map((subject) => {
    const weightShare = subject.mcqs / totalMcqs;
    const unitTotal = subject.units.reduce((sum, u) => sum + (u.weight ?? 1), 0);
    return {
      key: subject.key,
      code: subject.code,
      name: subject.name,
      weightShare,
      topics: subject.units.map((unit) => ({ name: unit.name, weightage: (weightShare * (unit.weight ?? 1)) / unitTotal })),
    };
  });
}
