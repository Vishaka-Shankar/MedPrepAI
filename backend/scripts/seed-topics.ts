/**
 * npm run db:seed-topics
 *
 * Writes the MDCAT syllabus (config/mdcat-syllabus-2025.json) into the subjects and topics collections,
 * with each topic's weightage w_t (all weights sum to 1). Safe to run again after editing the file.
 * Run it once before generating practice questions (rag-service: python -m questions.generate).
 */
import 'reflect-metadata';
import * as path from 'path';
import { config as loadDotenv } from 'dotenv';
import mongoose from 'mongoose';
import { validateEnv } from '../src/config/env';
import { describeMongoUri } from '../src/database/database-logging';
import { seedTopics } from '../src/syllabus/seed-topics';
import { computeWeights, loadSyllabus, SYLLABUS_FILE } from '../src/syllabus/syllabus';

loadDotenv({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  const env = validateEnv(process.env);
  const subjects = computeWeights(loadSyllabus()); // checked before connecting
  console.log(`Syllabus: ${path.relative(process.cwd(), SYLLABUS_FILE)}`);
  console.log(`Connecting to ${describeMongoUri(env.MONGODB_URI)} ...`);
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  if (!db) throw new Error('Connected, but no database handle is available');

  const report = await seedTopics(db, subjects);
  for (const s of subjects) {
    console.log(`  ${s.name.padEnd(10)} share ${(s.weightShare * 100).toFixed(1)}%  ${s.topics.length} topics, each ${(s.topics[0].weightage * 100).toFixed(2)}%`);
  }
  console.log(`Topics: ${report.topicsCreated} created, ${report.topicsUpdated} updated.`);
  if (report.topicsRetired.length) {
    console.log(`Not in the syllabus any more (weightage set to 0, kept for old questions): ${report.topicsRetired.join(', ')}`);
  }
}

main()
  .catch((err: Error) => {
    console.error(`Topic seed FAILED: ${err.message}`);
    if (/tlsv1 alert|ServerSelection|ENOTFOUND/i.test(err.message)) {
      console.error("Check your internet and that Atlas > Network Access allows this computer's IP address.");
    }
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
