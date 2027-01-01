/** Data the Dashboard needs: GET /dashboard (SRS 4.6). Mock data in src/mocks/dashboard.ts for `npm run dev:mock`. */

export interface TopicStat {
  topicId: string;
  subject: 'Biology' | 'Chemistry' | 'Physics';
  name: string;
  weightage: number; // w_t: the topic's share of the MDCAT paper (0-1)
  mastery: number; // M_t (0-1); 0.5 until the first answer
  attempts: number;
}

export interface SubjectStat {
  subject: 'Biology' | 'Chemistry' | 'Physics';
  attempts: number;
  correct: number;
}

export interface DashboardSummary {
  correct: number;
  attempts: number;
  topicsPractised: number;
  subjectsPractised: number;
}

export interface DashboardData {
  summary: DashboardSummary;
  subjects: SubjectStat[];
  topics: TopicStat[];
}
