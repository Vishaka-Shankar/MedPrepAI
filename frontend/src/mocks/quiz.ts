import { AnswerResult, CatalogSubject, QuizApi, QuizQuestion, QuizResult, QuizSession, StartQuizRequest } from '../types/quiz';

/**
 * MOCK quiz API for `npm run dev:mock` (no backend). The questions are real Cell transport facts;
 * the page numbers are placeholders. The real questions come from the backend's question bank.
 */
interface MockQuestion {
  id: string;
  stem: string;
  options: string[];
  answerKey: number;
  explanation: string;
  source: string;
}

const QUESTIONS: MockQuestion[] = [
  {
    id: 'q1',
    stem: 'Which molecule forms the bilayer that makes up most of the plasma membrane?',
    options: ['Cellulose', 'Phospholipid', 'Glycogen', 'Keratin'],
    answerKey: 1,
    explanation:
      'The plasma membrane is a phospholipid bilayer: hydrophilic heads face the water on both sides and hydrophobic tails face inwards.',
    source: 'Biology XI · page 84',
  },
  {
    id: 'q2',
    stem: 'Which process uses energy from ATP to move substances against a concentration gradient?',
    options: ['Simple diffusion', 'Osmosis', 'Active transport', 'Facilitated diffusion'],
    answerKey: 2,
    explanation: 'Active transport needs carrier proteins and energy from ATP because it moves substances from low to high concentration.',
    source: 'Biology XI · page 86',
  },
  {
    id: 'q3',
    stem: 'Which process moves water across a semi-permeable membrane from higher to lower water potential?',
    options: ['Diffusion', 'Active transport', 'Osmosis', 'Facilitated diffusion'],
    answerKey: 2,
    explanation:
      'Osmosis is passive movement of water across a membrane. Active transport needs energy to move substances against a gradient.',
    source: 'Biology XI · page 87',
  },
  {
    id: 'q4',
    stem: 'For each ATP used, the sodium-potassium pump moves:',
    options: ['3 Na+ out and 2 K+ in', '2 Na+ out and 3 K+ in', '3 Na+ in and 2 K+ out', '1 Na+ out and 1 K+ in'],
    answerKey: 0,
    explanation: 'The pump moves three sodium ions out of the cell and two potassium ions in for every ATP it uses.',
    source: 'Biology XI · page 88',
  },
  {
    id: 'q5',
    stem: 'Facilitated diffusion differs from simple diffusion because it:',
    options: ['Uses ATP', 'Needs carrier or channel proteins', 'Moves against the gradient', 'Only moves water'],
    answerKey: 1,
    explanation:
      'Facilitated diffusion is still passive (no ATP, down the gradient), but molecules such as glucose need carrier or channel proteins to cross.',
    source: 'Biology XI · page 86',
  },
  {
    id: 'q6',
    stem: 'Ions such as K+ cross the plasma membrane mainly through:',
    options: ['Cholesterol molecules', 'Glycolipids', 'Channel proteins', 'The phospholipid tails'],
    answerKey: 2,
    explanation: 'Charged ions cannot pass through the hydrophobic core of the bilayer, so they use channel (or carrier) proteins.',
    source: 'Biology XI · page 85',
  },
  {
    id: 'q7',
    stem: 'A red blood cell placed in distilled water will:',
    options: ['Shrink', 'Stay the same', 'Swell and may burst', 'Lose all its solutes'],
    answerKey: 2,
    explanation:
      'Distilled water has a higher water potential than the cell, so water enters by osmosis; the cell swells and may burst (haemolysis).',
    source: 'Biology XI · page 87',
  },
  {
    id: 'q8',
    stem: 'A white blood cell engulfing a bacterium is an example of:',
    options: ['Pinocytosis', 'Phagocytosis', 'Exocytosis', 'Osmosis'],
    answerKey: 1,
    explanation: 'Phagocytosis ("cell eating") takes in large solid particles by wrapping the membrane around them.',
    source: 'Biology XI · page 89',
  },
  {
    id: 'q9',
    stem: 'The main role of cholesterol in the plasma membrane is to:',
    options: ['Carry glucose', 'Regulate membrane fluidity', 'Pump sodium ions', 'Store energy'],
    answerKey: 1,
    explanation: 'Cholesterol sits between phospholipids and keeps the membrane stable and fluid over a range of temperatures.',
    source: 'Biology XI · page 84',
  },
  {
    id: 'q10',
    stem: 'Compared with the cell, a hypertonic solution has:',
    options: [
      'A lower solute concentration',
      'The same solute concentration',
      'A higher solute concentration, so water leaves the cell',
      'No solutes at all',
    ],
    answerKey: 2,
    explanation: 'In a hypertonic solution the water potential is lower outside the cell, so water moves out and the cell shrinks.',
    source: 'Biology XI · page 87',
  },
];

const TOPIC_ID = 'mock-cell';

export const MOCK_CATALOG: CatalogSubject[] = [
  {
    key: 'biology',
    name: 'Biology',
    topics: [
      { id: TOPIC_ID, name: 'Cell Structure and Function', questionCount: QUESTIONS.length },
      { id: 'mock-enzymes', name: 'Enzymes', questionCount: 0 },
    ],
  },
  { key: 'chemistry', name: 'Chemistry', topics: [{ id: 'mock-gases', name: 'Gases', questionCount: 0 }] },
  { key: 'physics', name: 'Physics', topics: [{ id: 'mock-waves', name: 'Waves', questionCount: 0 }] },
];

const view = (q: MockQuestion): QuizQuestion => ({
  id: q.id,
  stem: q.stem,
  options: q.options,
  subject: 'Biology',
  topic: 'Cell Structure and Function',
  aiGenerated: true,
  year: null,
});

let mastery = 0.5;
let attempts = 0;
const given = new Map<string, Map<string, boolean>>();

export const mockQuizApi: QuizApi = {
  catalog: () => Promise.resolve(MOCK_CATALOG),
  start: (request: StartQuizRequest): Promise<QuizSession> => {
    const sessionId = `mock-session-${given.size + 1}`;
    given.set(sessionId, new Map());
    const questions = QUESTIONS.slice(0, request.count).map(view);
    const title = request.mode === 'topic' ? 'Biology · Cell Structure and Function' : 'Weakest topics first · All subjects';
    return Promise.resolve({ sessionId, mode: request.mode, title, timeLimit: questions.length * 60, questions });
  },
  answer: (sessionId: string, questionId: string, selectedOption: number): Promise<AnswerResult> => {
    const q = QUESTIONS.find((x) => x.id === questionId)!;
    const correct = selectedOption === q.answerKey;
    given.get(sessionId)?.set(questionId, correct);
    const masteryBefore = mastery;
    mastery = 0.7 * mastery + 0.3 * (correct ? 1 : 0);
    attempts += 1;
    const [book, page] = q.source.split(' · page ');
    return Promise.resolve({
      correct,
      answerKey: q.answerKey,
      explanation: q.explanation,
      source: { book, page: Number(page) },
      topic: { name: 'Cell Structure and Function', masteryBefore, mastery, attempts },
    });
  },
  finish: (sessionId: string): Promise<QuizResult> => {
    const answers = [...(given.get(sessionId)?.values() ?? [])];
    return Promise.resolve({ score: answers.filter(Boolean).length, answered: answers.length, total: 10 });
  },
};
