// One-off (Phase 2 Stage C): farmer document hashes over the file's bytes instead of the base64 text.
//   npm run documents:rehash          (in the container: node dist/database/documents-rehash-cli.js)
// Rerunnable; prints what changed. Run once after deploying Stage C, before relying on duplicate detection.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { StorageService } from '../modules/storage/storage.service';
import { rehashFarmerDocuments } from './documents-rehash';

async function main() {
  process.env.SCHEDULER_ENABLED = 'false';
  process.env.OUTBOX_POLL_MS = '0';
  process.env.DB_SEED_ON_START = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const r = await rehashFarmerDocuments(app.get(DataSource), app.get(StorageService));
    console.log(`\nFarmer document hashes: ${r.updated.length} updated, ${r.unchanged.length} already correct, ${r.missing.length} file(s) missing`);
    for (const line of r.missing) console.log(`  missing: ${line}`);
    if (r.missing.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
