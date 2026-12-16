/**
 * Local development without Docker:  npm run dev:local
 *
 * Starts the bundled PostgreSQL with its data in the OS temp directory (kept between
 * runs), applies the migrations, inserts demo data into an empty database, and then
 * starts the API. Email and SMS codes are written to this console.
 *
 *   npm run dev:local -- --stop     stop the database server
 *   npm run dev:local -- --reset    wipe the local database first
 *
 * LOCAL_DB_NAME and LOCAL_DB_PORT give a second, separate database, which is how the
 * browser tests get a freshly seeded one without touching a developer's own.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { connectDatabase } from '../src/db/client.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { startEmbeddedPostgres } from './embeddedPostgres.ts';
import { seedDemo } from './seed.ts';

const NAME = (process.env.LOCAL_DB_NAME ?? 'dev').replace(/[^a-z0-9-]/gi, '');
const DATA_DIR = path.join(tmpdir(), `market-auction-${NAME}-pg`);
const PORT = Number(process.env.LOCAL_DB_PORT ?? 54329);
const DATABASE = 'auction_dev';
const flags = new Set(process.argv.slice(2));

if (flags.has('--reset')) {
  const existing = await startEmbeddedPostgres({ dataDir: DATA_DIR, port: PORT }).catch(() => null);
  await existing?.stop();
  await rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
await mkdir(DATA_DIR, { recursive: true });
const server = await startEmbeddedPostgres({ dataDir: DATA_DIR, port: PORT });
if (flags.has('--stop')) {
  await server.stop();
  console.log('Local PostgreSQL stopped.');
  process.exit(0);
}

const admin = postgres(server.url('postgres'), { max: 1, onnotice: () => {} });
const [existing] = await admin`select 1 from pg_database where datname = ${DATABASE}`;
if (!existing) await admin.unsafe(`create database ${DATABASE}`);
await admin.end();

// The stand-in payment provider: test card numbers only, no money moves.
process.env.PAYMENT_PROVIDER ??= 'sandbox';
// Uploaded files go to a folder beside the database.
process.env.MEDIA_STORAGE ??= 'disk';
process.env.MEDIA_DIR ??= path.join(tmpdir(), `market-auction-${NAME}-media`);

const url = server.url(DATABASE);
await runMigrations(url);
const database = connectDatabase(url, { max: 2 });
const seeded = await seedDemo(database.db);
await database.close();

process.env.NODE_ENV ??= 'development';
process.env.DATABASE_URL = url;
process.env.CLIENT_URL ??= 'http://localhost:3000';
// Reachable from this machine only.
process.env.HOST ??= '127.0.0.1';
// A development-only secret, generated once and kept next to the local database, so
// that restarts do not invalidate pending codes.
const secretFile = path.join(DATA_DIR, 'dev-auth-secret');
process.env.AUTH_SECRET ??= await readFile(secretFile, 'utf8').catch(async () => {
  const secret = randomBytes(32).toString('hex');
  await writeFile(secretFile, secret, { mode: 0o600 });
  return secret;
});

console.log(`PostgreSQL ${server.reused ? 'already running' : 'started'} on 127.0.0.1:${PORT} (data: ${DATA_DIR})`);
if (seeded) console.log('Demo data inserted. Sign-in details are in api/scripts/seed.ts.');

// The API handles Ctrl-C itself and then exits; take the database down with it.
process.on('exit', () => server.stopSync());
await import('../src/server.ts');
