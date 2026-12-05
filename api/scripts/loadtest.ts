/**
 * A load test that runs on one machine:  npm run loadtest
 *
 * Starts a private PostgreSQL and the built server (`npm run build` first) as its own
 * process, opens SOCKETS websocket connections that all watch one auction, and has
 * BIDDERS accounts send RATE bids a second at that auction for SECONDS seconds. It then
 * reports how long a bid took to be answered, how long it took to reach the watchers,
 * and checks that what the database holds is exactly what was accepted.
 *
 *   SOCKETS=2000 RATE=50 SECONDS=30 BIDDERS=200 npm run loadtest
 *
 * The generator and the server share this machine's processor, so the figures are a
 * floor for what a real deployment does, not a prediction of it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { io, type Socket } from 'socket.io-client';
import { MAX_BID_AMOUNT, agorotToShekels, minimumNextBid, shekelsToAgorot } from '@shared';
import { loadEnv } from '../src/config/env.ts';
import { connectDatabase } from '../src/db/client.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { auctions, bids, cars, categories, users } from '../src/db/schema.ts';
import { createSession, sessionCookieName } from '../src/modules/auth/sessions.ts';
import { freePort, startEmbeddedPostgres } from './embeddedPostgres.ts';

const number = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const SOCKETS = number('SOCKETS', 2000);
const RATE = number('RATE', 50);
const SECONDS = number('SECONDS', 30);
const BIDDERS = number('BIDDERS', 200);
/** Every this-many-th socket times the arrival of each bid. */
const SAMPLE_EVERY = 20;
const ORIGIN = 'http://localhost:3000';

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFile = path.join(apiDir, 'dist', 'server.js');
if (!existsSync(serverFile)) {
  console.error('dist/server.js is missing: run "npm run build" first.');
  process.exit(1);
}

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!);
};
const summary = (values: number[]) => ({
  count: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  p99: percentile(values, 99),
  max: Math.round(Math.max(0, ...values)),
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const dataDir = path.join(tmpdir(), `market-auction-load-pg-${process.pid}`);
const pgPort = await freePort();
const apiPort = await freePort();
const pg = await startEmbeddedPostgres({ dataDir, port: pgPort });
let server: ChildProcess | undefined;
const sockets: Socket[] = [];
let exitCode = 0;

try {
  const admin = postgres(pg.url('postgres'), { max: 1, onnotice: () => {} });
  await admin.unsafe('create database auction_load');
  await admin.end();
  const databaseUrl = pg.url('auction_load');
  await runMigrations(databaseUrl);

  const serverEnv = {
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(apiPort),
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: '20',
    CLIENT_URL: ORIGIN,
    AUTH_SECRET: randomBytes(32).toString('hex'),
    LOG_LEVEL: 'warn',
    SOCKET_MAX_PER_ADDRESS: String(SOCKETS + 100),
  };
  const env = loadEnv(serverEnv);
  const cookieName = sessionCookieName(env);

  /* ---------- what the test needs to exist ---------- */
  const database = connectDatabase(databaseUrl, { max: 4 });
  const { db } = database;
  const person = (i: number, role: 'user' | 'dealer' = 'user') => ({
    name: `Load ${i}`,
    email: `load-${i}@example.test`,
    phone: `+9725${String(10_000_000 + i)}`,
    isEmailVerified: true,
    isPhoneVerified: true,
    role,
  });
  const [seller] = await db.insert(users).values(person(0, 'dealer')).returning();
  const bidders = await db
    .insert(users)
    .values(Array.from({ length: BIDDERS }, (_, i) => person(i + 1)))
    .returning();
  const [category] = await db.insert(categories).values({ name: 'Load', slug: 'load' }).returning();
  const [car] = await db
    .insert(cars)
    .values({
      plateNumber: '99999999',
      make: 'Load',
      model: 'Test',
      year: 2020,
      categoryId: category!.id,
      createdBy: seller!.id,
      governmentVerified: true,
    })
    .returning();
  const [auction] = await db
    .insert(auctions)
    .values({
      carId: car!.id,
      sellerUserId: seller!.id,
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 6 * 60 * 60_000),
      startPriceAgorot: shekelsToAgorot(1000),
      status: 'live',
    })
    .returning();
  const cookies: string[] = [];
  for (const bidder of bidders) {
    cookies.push(`${cookieName}=${(await createSession(db, bidder)).token}`);
  }

  /* ---------- the server, as its own process ---------- */
  server = spawn(process.execPath, [serverFile], {
    env: { ...process.env, ...serverEnv },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const base = `http://127.0.0.1:${apiPort}`;
  for (let i = 0; ; i += 1) {
    const up = await fetch(`${base}/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (up) break;
    if (i > 100) throw new Error('The server did not start');
    await sleep(100);
  }

  /* ---------- the watchers ---------- */
  const sentAt = new Map<number, number>();
  const reach: number[] = [];
  let lastPrice = 1000;
  let received = 0;
  const connectStarted = Date.now();
  await new Promise<void>((resolve, reject) => {
    let ready = 0;
    const timer = setTimeout(() => reject(new Error(`Only ${ready} of ${SOCKETS} sockets connected`)), 120_000);
    for (let i = 0; i < SOCKETS; i += 1) {
      const socket = io(base, { transports: ['websocket'], reconnection: false, extraHeaders: { origin: ORIGIN } });
      sockets.push(socket);
      const sampled = i % SAMPLE_EVERY === 0;
      socket.on('auction:bid', (data: { currentPrice: number }) => {
        received += 1;
        if (data.currentPrice > lastPrice) lastPrice = data.currentPrice;
        const started = sampled ? sentAt.get(data.currentPrice) : undefined;
        if (started !== undefined) reach.push(performance.now() - started);
      });
      socket.on('connect', () => {
        socket.emit('watch', { auctionId: auction!.id }, (answer: { ok?: boolean }) => {
          if (!answer?.ok) return reject(new Error(`watch refused: ${JSON.stringify(answer)}`));
          ready += 1;
          if (ready === SOCKETS) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      socket.on('connect_error', (error) => reject(new Error(`socket ${i}: ${error.message}`)));
    }
  });
  const connectMs = Date.now() - connectStarted;
  console.log(
    `${SOCKETS} sockets are watching (connected in ${connectMs} ms). Bidding for ${SECONDS} s at ${RATE}/s ...`
  );

  /* ---------- the bidding ---------- */
  const latency: number[] = [];
  const outcomes = new Map<string, number>();
  const accepted: number[] = [];
  let lastWinner = -1;
  let turn = 0;
  const inFlight: Promise<void>[] = [];
  const total = RATE * SECONDS;
  const started = performance.now();
  for (let n = 0; n < total; n += 1) {
    const due = started + (n * 1000) / RATE;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
    // The leader cannot bid again, so the last winner sits this one out.
    let who = turn % BIDDERS;
    if (who === lastWinner) who = (who + 1) % BIDDERS;
    turn = who + 1;
    const amount = Math.min(MAX_BID_AMOUNT, minimumNextBid(lastPrice));
    const begun = performance.now();
    if (!sentAt.has(amount)) sentAt.set(amount, begun);
    inFlight.push(
      fetch(`${base}/api/bids`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: cookies[who]!,
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({ auctionId: auction!.id, amount, confirmLarge: true }),
      })
        .then(async (res) => {
          latency.push(performance.now() - begun);
          const body = (await res.json().catch(() => ({}))) as { code?: string };
          const outcome = res.status === 201 ? 'accepted' : `${res.status} ${body.code ?? ''}`.trim();
          outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
          if (res.status === 201) {
            accepted.push(amount);
            lastWinner = who;
            if (amount > lastPrice) lastPrice = amount;
          }
        })
        .catch((error: unknown) => {
          const outcome = `network ${error instanceof Error ? error.message : 'error'}`;
          outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
        })
    );
  }
  await Promise.all(inFlight);
  const biddingMs = performance.now() - started;
  await sleep(2000);

  /* ---------- what the database says afterwards ---------- */
  const [stored] = await db.select().from(auctions).where(eq(auctions.id, auction!.id));
  const [counted] = await db
    .select({ n: sql<number>`count(*)::int`, top: sql<number>`coalesce(max(${bids.amountAgorot}), 0)::float8` })
    .from(bids)
    .where(eq(bids.auctionId, auction!.id));
  const topAccepted = Math.max(0, ...accepted);
  const checks = {
    'one row per accepted bid': counted!.n === accepted.length,
    'the counter on the auction matches': stored!.bidsCount === accepted.length,
    'the price is the highest accepted bid': agorotToShekels(stored!.currentPriceAgorot ?? 0) === topAccepted,
    'the highest stored bid is the price': agorotToShekels(counted!.top) === topAccepted,
    'no accepted amount twice': new Set(accepted).size === accepted.length,
    'every watcher heard every accepted bid': received === accepted.length * SOCKETS,
    'no server errors': ![...outcomes.keys()].some((key) => key.startsWith('5') || key.startsWith('network')),
  };
  await database.close();

  const report = {
    settings: { sockets: SOCKETS, bidsPerSecond: RATE, seconds: SECONDS, bidders: BIDDERS },
    sent: total,
    achievedPerSecond: Math.round((total / biddingMs) * 1000 * 10) / 10,
    outcomes: Object.fromEntries([...outcomes].sort((a, b) => b[1] - a[1])),
    bidAnsweredMs: summary(latency),
    bidReachedWatchersMs: summary(reach),
    socketMessagesDelivered: received,
    finalPrice: topAccepted,
    checks,
  };
  console.log(JSON.stringify(report, null, 2));
  if (Object.values(checks).some((ok) => !ok)) {
    console.error('FAILED: a consistency check did not hold.');
    exitCode = 1;
  }
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  for (const socket of sockets) socket.close();
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server!.once('exit', resolve));
  }
  await pg.stop().catch(() => {});
  await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
process.exit(exitCode);
