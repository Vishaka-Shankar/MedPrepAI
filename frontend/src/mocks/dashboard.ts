import { DashboardData, TopicStat } from '../types/dashboard';

/**
 * MOCK dashboard data for `npm run dev:mock` (the page shows a "Sample data" label). The real data comes
 * from GET /dashboard. Study priorities are NOT stored here: the page computes them from `topics` with
 * P = weightage x (1 - mastery).
 */
const topic = (subject: TopicStat['subject'], name: string, weightage: number, mastery: number, attempts: number): TopicStat => ({
  topicId: `mock-${name.toLowerCase().replace(/\s+/g, '-')}`,
  subject,
  name,
  weightage,
  mastery,
  attempts,
});

export const MOCK_DASHBOARD: DashboardData = {
  summary: {
    correct: 82,
    attempts: 128, // 82 / 128 = 64% accuracy
    topicsPractised: 12,
    subjectsPractised: 3,
  },
  subjects: [
    { subject: 'Biology', attempts: 41, correct: 26 },
    { subject: 'Chemistry', attempts: 43, correct: 27 },
    { subject: 'Physics', attempts: 44, correct: 29 },
  ],
  topics: [
    topic('Biology', 'Cell biology', 0.03, 0.4, 18),
    topic('Biology', 'Genetics', 0.03, 0.5, 2),
    topic('Biology', 'Enzymes', 0.03, 0.72, 12),
    topic('Biology', 'Bioenergetics', 0.02, 0.55, 9),
    topic('Chemistry', 'Equilibrium', 0.025, 0.35, 14),
    topic('Chemistry', 'Organic basics', 0.025, 0.61, 11),
    topic('Chemistry', 'Thermochemistry', 0.015, 0.48, 8),
    topic('Chemistry', 'Atomic structure', 0.02, 0.8, 10),
    topic('Physics', 'Electrostatics', 0.02, 0.45, 13),
    topic('Physics', 'Waves', 0.015, 0.66, 9),
    topic('Physics', 'Kinematics', 0.025, 0.7, 12),
    topic('Physics', 'Optics', 0.015, 0.5, 3),
    topic('Physics', 'Nuclear Physics', 0.015, 0.5, 0),
  ],
};

/** Same shape as the real API call: a Promise of typed data. */
export function loadMockDashboard(): Promise<DashboardData> {
  return Promise.resolve(MOCK_DASHBOARD);
}
