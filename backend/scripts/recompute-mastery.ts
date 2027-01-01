/**
 * npm run db:recompute-mastery            rebuild topic_mastery from the stored attempts (SRS REQ-DIA-7)
 * npm run db:recompute-mastery -- --check  only report how many stored scores differ; change nothing
 *
 * Uses MASTERY_ALPHA from the root .env (default 0.3), the same value the API uses.
 * Run it after changing MASTERY_ALPHA, or to prove the stored scores match the attempt history.
 */
import 'reflect-metadata';
import * as path from 'path';
import { config as loadDotenv } from 'dotenv';
import mongoose from 'mongoose';
import { validateEnv } from '../src/config/env';
import { describeMongoUri } from '../src/database/database-logging';
import { recomputeMastery } from '../src/diagnostics/recompute';

loadDotenv({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  const env = validateEnv(process.env);
  const check = process.argv.includes('--check');
  console.log(`Connecting to ${describeMongoUri(env.MONGODB_URI)} ...`);
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  if (!db) throw new Error('Connected, but no database handle is available');
  const report = await recomputeMastery(db, env.MASTERY_ALPHA, { write: !check });
  console.log(`alpha = ${env.MASTERY_ALPHA}: ${report.rows} (student, topic) scores from the attempt history.`);
  console.log(check ? `${report.changed} stored score(s) differ (nothing was changed).` : `${report.changed} stored score(s) updated.`);
}

main()
  .catch((err: Error) => {
    console.error(`Recompute FAILED: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
