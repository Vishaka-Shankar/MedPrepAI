/**
 * npm run db:seed-admin
 *
 * Admin access is only for the project team: the emails in ADMIN_EMAILS (root .env, comma-separated).
 * This script makes the database match that list:
 * - each listed email that has an account becomes an admin (its password is NOT changed);
 * - a listed email without an account is reported: sign up in the app with it, then run this again
 *   (or set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD to create that one account directly);
 * - any other admin account becomes a student.
 * Safe to run more than once. Prints masked emails only, never a password.
 */
import 'reflect-metadata';
import * as path from 'path';
import { config as loadDotenv } from 'dotenv';
import mongoose from 'mongoose';
import { maskEmail } from '../src/auth/mask-email';
import { validateEnv } from '../src/config/env';
import { describeMongoUri } from '../src/database/database-logging';
import { User, UserSchema } from '../src/schemas/user.schema';
import { AdminInput, readAdminEnv, syncAdmins } from '../src/users/seed-admin';

loadDotenv({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  const env = validateEnv(process.env);
  if (env.ADMIN_EMAILS.length === 0) {
    throw new Error('Set ADMIN_EMAILS in the root .env to the team\'s emails, e.g. ADMIN_EMAILS=sonia@example.com,vishaka@example.com');
  }
  // Optional: create one listed account directly (needs all three ADMIN_NAME / ADMIN_EMAIL / ADMIN_PASSWORD)
  let create: AdminInput | undefined;
  if (process.env.ADMIN_NAME && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    create = readAdminEnv(process.env);
    if (!env.ADMIN_EMAILS.includes(create.email)) create = undefined;
  }
  console.log(`Connecting to ${describeMongoUri(env.MONGODB_URI)} ...`);
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });

  const r = await syncAdmins(mongoose.model(User.name, UserSchema), env.ADMIN_EMAILS, create);
  const list = (emails: string[]) => emails.map(maskEmail).join(', ');
  console.log(`Team admins (ADMIN_EMAILS): ${list(env.ADMIN_EMAILS)}`);
  if (r.created.length) console.log(`  created (email already verified, password = ADMIN_PASSWORD): ${list(r.created)}`);
  if (r.promoted.length) console.log(`  now admin (their own password is unchanged): ${list(r.promoted)}`);
  if (r.alreadyAdmin.length) console.log(`  already admin: ${list(r.alreadyAdmin)}`);
  if (r.missing.length) console.log(`  NO ACCOUNT YET: ${list(r.missing)} - sign up in the app with this email, then run this again`);
  if (r.demoted.length) console.log(`  not on the list, changed to student: ${list(r.demoted)}`);
}

main()
  .catch((err: Error) => {
    console.error(`Admin seed FAILED: ${err.message}`);
    if (/tlsv1 alert|ServerSelection|ENOTFOUND/i.test(err.message)) {
      console.error("Check your internet and that Atlas > Network Access allows this computer's IP address.");
    }
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
