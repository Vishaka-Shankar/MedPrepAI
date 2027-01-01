import { loadMockDashboard } from '../mocks/dashboard';
import { DashboardData } from '../types/dashboard';
import { api } from './client';
import { USE_MOCK } from './mockMode';

/** GET /dashboard: the logged-in student's own progress. */
export function loadDashboard(): Promise<DashboardData> {
  return api.get<DashboardData>('/dashboard').then((r) => r.data);
}

export const dashboardApi = { load: USE_MOCK ? loadMockDashboard : loadDashboard };
