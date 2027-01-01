/**
 * npm run eval:diagnostics
 *
 * SRS REQ-EVL-6: simulated students through the diagnostic engine; reports the top-3 hit rate for their
 * known weak topics (target 0.80, REQ-EVL-7) for several alpha values and amounts of practice.
 * No database needed: it uses the real syllabus weights and the real mastery/ranking code.
 * Writes the table to data/evaluation/diagnostics_eval.md (git-ignored) and prints it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_SIM, simulate } from '../src/diagnostics/simulate';
import { computeWeights, loadSyllabus } from '../src/syllabus/syllabus';

const ALPHAS = [0.1, 0.15, 0.2, 0.3, 0.5];
const ANSWERS = [5, 10, 20, 30];

const topics = computeWeights(loadSyllabus()).flatMap((s) => s.topics.map((t) => ({ id: `${s.code}/${t.name}`, weightage: t.weightage })));
const s = DEFAULT_SIM;
const lines = [
  '# Diagnostic engine: simulated students (SRS REQ-EVL-6)',
  '',
  `${s.students} simulated students per cell. Each practises ${s.topicsPerStudent} random syllabus topics, ${s.weakTopics} of them weak ` +
    `(hidden chance of a right answer ${s.weakChance.join('-')}; other topics ${s.strongChance.join('-')}).`,
  'Top-3 hit rate = share of the true top 3 (P = w (1 - true chance)) that the engine ranks in its top 3. ' +
    'Picking 3 of the 10 topics at random would score 0.30. Target: 0.80 (REQ-EVL-7).',
  '',
  `| alpha | ${ANSWERS.map((n) => `${n} answers/topic`).join(' | ')} |`,
  `|---|${ANSWERS.map(() => '---').join('|')}|`,
];
for (const alpha of ALPHAS) {
  const cells = ANSWERS.map((n) => simulate(topics, { ...s, alpha, answersPerTopic: n }).hitRate.toFixed(2));
  lines.push(`| ${alpha}${alpha === s.alpha ? ' (default)' : ''} | ${cells.join(' | ')} |`);
}
lines.push(
  '',
  'Reading the table: a small alpha averages over more answers, so it needs more practice but ends up more accurate; ' +
    'alpha 0.3 reacts quickly to recent answers but stays noisy however long a student practises. ' +
    'MASTERY_ALPHA in .env changes it (SRS TBD-9); run npm run db:recompute-mastery afterwards.',
);
const report = lines.join('\n') + '\n';
const out = path.resolve(__dirname, '../../data/evaluation/diagnostics_eval.md');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, report);
console.log(report);
console.log(`Saved ${path.relative(process.cwd(), out)}`);
