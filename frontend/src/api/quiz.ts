import { mockQuizApi } from '../mocks/quiz';
import { AnswerResult, CatalogSubject, QuizApi, QuizResult, QuizSession, StartQuizRequest } from '../types/quiz';
import { api } from './client';
import { USE_MOCK } from './mockMode';

/** The real API: the NestJS backend's /quiz routes. */
export const realQuizApi: QuizApi = {
  catalog: () => api.get<CatalogSubject[]>('/quiz/catalog').then((r) => r.data),
  start: (request: StartQuizRequest) => api.post<QuizSession>('/quiz/sessions', request).then((r) => r.data),
  answer: (sessionId: string, questionId: string, selectedOption: number) =>
    api.post<AnswerResult>(`/quiz/sessions/${sessionId}/answers`, { questionId, selectedOption }).then((r) => r.data),
  finish: (sessionId: string) => api.post<QuizResult>(`/quiz/sessions/${sessionId}/finish`).then((r) => r.data),
};

export const quizApi: QuizApi = USE_MOCK ? mockQuizApi : realQuizApi;
