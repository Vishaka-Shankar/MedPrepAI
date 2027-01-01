import * as bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { BCRYPT_ROUNDS } from '../auth/auth.service';
import { NAME_MAX, NAME_MIN, NAME_PATTERN, PASSWORD_MAX, PASSWORD_MIN, PASSWORD_PATTERN } from '../auth/dto/validators';
import { User } from '../schemas/user.schema';

export interface AdminInput {
  name: string;
  email: string;
  password: string;
}

export type SeedResult = 'created' | 'promoted' | 'already-admin';

/** Reads ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD and checks them with the same rules as registration. */
export function readAdminEnv(env: Record<string, string | undefined>): AdminInput {
  const name = env.ADMIN_NAME?.trim().replace(/\s+/g, ' ') ?? '';
  const email = env.ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  const password = env.ADMIN_PASSWORD ?? '';

  const errors: string[] = [];
  if (name.length < NAME_MIN || name.length > NAME_MAX) errors.push(`ADMIN_NAME must be ${NAME_MIN} to ${NAME_MAX} characters`);
  else if (!NAME_PATTERN.test(name)) errors.push('ADMIN_NAME can only contain letters, spaces, hyphens, apostrophes and dots');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('ADMIN_EMAIL must be a valid email address');
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX || !PASSWORD_PATTERN.test(password)) {
    errors.push(`ADMIN_PASSWORD must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters with a letter and a number`);
  }
  if (errors.length > 0) throw new Error(`Set these in the root .env:\n - ${errors.join('\n - ')}`);
  return { name, email, password };
}

/**
 * Creates the admin (email already verified), or makes an existing account with that email an admin.
 * An existing account keeps its own password: the seed never overwrites a password silently.
 * Safe to run more than once.
 */
export async function seedAdmin(userModel: Model<User>, input: AdminInput): Promise<SeedResult> {
  const existing = await userModel.findOne({ email: input.email }).exec();
  if (existing) {
    if (existing.role === 'admin' && existing.emailVerified) return 'already-admin';
    await userModel.updateOne({ _id: existing._id }, { $set: { role: 'admin', emailVerified: true } }).exec();
    return 'promoted';
  }
  await userModel.create({
    name: input.name,
    email: input.email,
    passwordHash: await bcrypt.hash(input.password, BCRYPT_ROUNDS),
    role: 'admin',
    emailVerified: true,
  });
  return 'created';
}

export interface SyncReport {
  created: string[]; // made from ADMIN_NAME / ADMIN_PASSWORD (only for ADMIN_EMAIL)
  promoted: string[]; // existing accounts that are now admins (passwords unchanged)
  alreadyAdmin: string[];
  missing: string[]; // listed, but no account yet: sign up in the app, then run the seed again
  demoted: string[]; // admins whose email is not on the list: now students
}

/**
 * npm run db:seed-admin: makes the database match ADMIN_EMAILS (the project team, src/users/admin-emails.ts).
 * - every listed email with an account becomes an admin (email marked verified, password unchanged);
 * - `create` (ADMIN_NAME / ADMIN_EMAIL / ADMIN_PASSWORD) can create one listed account that doesn't exist yet;
 * - every other admin becomes a student, so only the team keeps admin rights.
 * Safe to run more than once.
 */
export async function syncAdmins(userModel: Model<User>, adminEmails: string[], create?: AdminInput): Promise<SyncReport> {
  const report: SyncReport = { created: [], promoted: [], alreadyAdmin: [], missing: [], demoted: [] };
  for (const email of adminEmails) {
    const existing = await userModel.findOne({ email }).exec();
    if (!existing && create?.email === email) {
      await seedAdmin(userModel, create);
      report.created.push(email);
    } else if (!existing) {
      report.missing.push(email);
    } else if (existing.role === 'admin' && existing.emailVerified) {
      report.alreadyAdmin.push(email);
    } else {
      await userModel.updateOne({ _id: existing._id }, { $set: { role: 'admin', emailVerified: true } }).exec();
      report.promoted.push(email);
    }
  }
  const others = await userModel.find({ role: 'admin', email: { $nin: adminEmails } }, { email: 1 }).exec();
  if (others.length) {
    await userModel.updateMany({ _id: { $in: others.map((u) => u._id) } }, { $set: { role: 'student' } }).exec();
    report.demoted.push(...others.map((u) => u.email));
  }
  return report;
}
