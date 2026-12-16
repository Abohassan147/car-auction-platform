import { buildApp } from './app.ts';
import { createDocumentReader } from './services/documentReader.ts';
import { loadEnv } from './config/env.ts';
import { connectDatabase } from './db/client.ts';
import { defaultTasks, startScheduler } from './jobs/scheduler.ts';
import { loadMoneySettings } from './modules/money/settings.ts';

const env = loadEnv();
const database = connectDatabase(env.DATABASE_URL, { max: env.DATABASE_POOL_MAX });
// Identity documents are read here, on this machine; the engine starts with the first one.
const reader = createDocumentReader();
const app = await buildApp({ env, db: database.db, realtime: { sql: database.client }, reader });

const stopJobs = env.RUN_JOBS
  ? startScheduler(defaultTasks(database.db, app.payments, app.uploads, app.notifier), app.log)
  : async () => {};

if (env.NODE_ENV === 'production' && env.TRUST_PROXY === 0) {
  app.log.warn(
    'TRUST_PROXY is 0: behind a proxy every visitor would share one address, and five wrong passwords from anyone would lock an account for everyone. Set it to the number of proxies in front of the API.'
  );
}

const money = await loadMoneySettings(database.db);
if (money.enabled && !app.payments) {
  app.log.error('Deposits and fees are switched on but no payment provider is configured: nobody can bid or list.');
} else if (!money.enabled) {
  app.log.warn('Deposits and fees are switched off: bidding needs no deposit and nothing is charged.');
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  // Stop accepting requests and let the in-flight ones finish before closing the pool.
  await app.close();
  await reader.close();
  await stopJobs();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ host: env.HOST, port: env.PORT });
} catch (error) {
  app.log.error({ err: error }, 'failed to start');
  await stopJobs();
  await database.close();
  process.exit(1);
}
