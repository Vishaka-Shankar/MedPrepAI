/** Practice quizzes (SRS 4.4): the shapes the backend's /quiz routes send and receive. */

export type SubjectKey = 'biology' | 'chemistry' | 'physics';

export interface CatalogTopic {
  id: string;
  name: string;
  questionCount: number;
}

export interface CatalogSubject {
  key: SubjectKey;
  name: string;
  topics: CatalogTopic[];
}

/** A question before it is answered: the backend never sends the answer key with it. */
export interface QuizQuestion {
  id: string;
  stem: string;
  options: string[]; // A, B, C, D
  subject: string;
  topic: string;
  aiGenerated: boolean; // shown as an "AI-generated" label (REQ-PRQ-5)
  year: number | null; // past-paper year
}

export interface QuizSession {
  sessionId: string;
  mode: 'topic' | 'adaptive';
  title: string; // e.g. "Biology · Enzymes" or "Weakest topics first · All subjects"
  timeLimit: number; // seconds
  questions: QuizQuestion[];
}

export interface StartQuizRequest {
  mode: 'topic' | 'adaptive';
  topicId?: string;
  subject?: SubjectKey | null;
  count: number;
}

/** What the backend says after an answer: the key, why, where it comes from, and the new mastery. */
export interface AnswerResult {
  correct: boolean;
  answerKey: number;
  explanation: string;
  source: { book: string; page: number | null } | null;
  topic: { name: string; masteryBefore: number; mastery: number; attempts: number };
}

export interface QuizResult {
  score: number;
  answered: number;
  total: number;
}

export interface QuizApi {
  catalog(): Promise<CatalogSubject[]>;
  start(request: StartQuizRequest): Promise<QuizSession>;
  answer(sessionId: string, questionId: string, selectedOption: number): Promise<AnswerResult>;
  finish(sessionId: string): Promise<QuizResult>;
}
