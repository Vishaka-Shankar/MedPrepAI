/**
 * Admin access is limited to the project team (mid evaluation, 2026-12): the accounts whose email is in
 * ADMIN_EMAILS (root .env), i.e. Sonia and Vishaka. An account is an admin only when BOTH are true:
 *   1. its role in the database is "admin" (set by `npm run db:seed-admin`), and
 *   2. its email is in ADMIN_EMAILS (checked on every admin request by RolesGuard).
 * The app itself never makes anyone an admin, and never demotes or deletes a team admin.
 */
export const ADMIN_LOCKED = 'ADMIN_LOCKED';
export const ADMIN_LOCKED_MESSAGE = 'Admin access is limited to the project team (ADMIN_EMAILS in the .env file).';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "a@x.com, B@y.com" -> ["a@x.com", "b@y.com"]; badly formed entries are returned separately. */
export function parseAdminEmails(raw: string): { emails: string[]; invalid: string[] } {
  const items = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return { emails: [...new Set(items.filter((e) => EMAIL.test(e)))], invalid: items.filter((e) => !EMAIL.test(e)) };
}

export function isTeamAdminEmail(email: string, adminEmails: readonly string[]): boolean {
  return adminEmails.includes(email.trim().toLowerCase());
}
