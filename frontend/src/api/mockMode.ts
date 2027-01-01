/**
 * Dev-only mock mode (`npm run dev:mock`): pages use fake data instead of the backend.
 * import.meta.env.DEV is false in `npm run build`, so a production build can never use the mocks.
 */
export const USE_MOCK =
  import.meta.env.DEV && (import.meta.env.VITE_USE_MOCK === 'true' || import.meta.env.MODE === 'mock');
