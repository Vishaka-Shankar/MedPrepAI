import { dashboardApi } from '../api/dashboard';
import { USE_MOCK } from '../api/mockMode';
import { DashboardData } from '../types/dashboard';
import { AsyncData, useAsyncData } from './useAsyncData';

/** The Dashboard's data: GET /dashboard (mock data in `npm run dev:mock`). */
export function useDashboardData(): AsyncData<DashboardData> {
  return useAsyncData(dashboardApi.load);
}

/** True while the page shows mock data (drives the "Sample data" label). */
export const DASHBOARD_IS_SAMPLE = USE_MOCK;
