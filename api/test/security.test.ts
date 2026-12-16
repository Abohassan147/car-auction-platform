/**
 * Protections that apply across routes: request forgery, maintenance mode, request
 * limits, roles, and bidding over HTTP.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { bidEvents, systemConfig } from '../src/db/schema.ts';
import { requireActiveUser, requireRole } from '../src/http/security.ts';
import { createHarness, makeAccount, ORIGIN, PASSWORD, signIn, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;

/** Routes that exist only to exercise the guards. */
function addProbeRoutes(app: FastifyInstance): void {
  app.get('/api/probe', async () => ({ ok: true }));
  app.get('/api/admin/probe', async (request) => ({ id: requireRole(request, 'admin').id }));
  app.get('/api/probe/dealer', async (request) => ({ id: requireRole(request, 'dealer', 'admin').id }));
  app.get('/api/probe/active', async (request) => ({ id: requireActiveUser(request).id }));
}

beforeAll(async () => {
  database = openTestDatabase(10);
  h = await createHarness(database.db);
  addProbeRoutes(h.app);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  h.clearMessages();
});

describe('cross-site request forgery', () => {
  test('a state-changing request from another site is refused, with or without a session', async () => {
    const user = await makeAccount(database.db);
    const victim = await signIn(h, user);

    // The browser would attach the victim's cookie; the attacker's page sets the Origin.
    victim.origin = 'https://evil.example';
    const forged = await victim.post('/api/auth/logout-all');
    expect(forged.statusCode).toBe(403);
    expect(forged.json().code).toBe('ORIGIN_NOT_ALLOWED');

    // Login forgery (signing the victim in to the attacker's account) is refused too.
    const loginForgery = await h
      .client('https://evil.example')
      .post('/api/auth/login', { email: user.email, password: PASSWORD });
    expect(loginForgery.statusCode).toBe(403);

    // The session was not touched.
    victim.origin = ORIGIN;
    expect((await victim.get('/api/auth/me')).json().user.id).toBe(user.id);
  });

  test('a cookie is never accepted on a state-changing request that names no origin', async () => {
    const user = await makeAccount(database.db);
    const client = await signIn(h, user);
    client.origin = undefined;
    const res = await client.post('/api/auth/logout-all');
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('ORIGIN_REQUIRED');
    // Reads are not affected.
    expect((await client.get('/api/auth/me')).json().user.id).toBe(user.id);
  });

  test('a sandboxed page (Origin: null) is refused', async () => {
    const res = await h.client('null').post('/api/auth/login', { email: 'a@mail.test', password: PASSWORD });
    expect(res.statusCode).toBe(403);
  });

  test('preflight allows the listed origin with credentials and the bidding headers', async () => {
    const res = await h.app.inject({
      method: 'OPTIONS',
      url: '/api/bids',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,idempotency-key',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-headers']).toContain('idempotency-key');
  });
});

describe('roles and account standing', () => {
  test('role-restricted routes answer 401 to anonymous, 403 to the wrong role', async () => {
    expect((await h.client().get('/api/admin/probe')).statusCode).toBe(401);

    const plain = await signIn(h, await makeAccount(database.db));
    expect((await plain.get('/api/admin/probe')).statusCode).toBe(403);
    expect((await plain.get('/api/probe/dealer')).statusCode).toBe(403);

    const dealer = await signIn(h, await makeAccount(database.db, { role: 'dealer' }));
    expect((await dealer.get('/api/probe/dealer')).statusCode).toBe(200);
    expect((await dealer.get('/api/admin/probe')).statusCode).toBe(403);

    const admin = await signIn(h, await makeAccount(database.db, { role: 'admin' }));
    expect((await admin.get('/api/admin/probe')).statusCode).toBe(200);
    expect((await admin.get('/api/probe/dealer')).statusCode).toBe(200);
  });

  test('suspended and held accounts can sign in but not use trading features', async () => {
    for (const status of ['SUSPENDED', 'LIMITED', 'UNDER_REVIEW'] as const) {
      const client = await signIn(h, await makeAccount(database.db, { status }));
      expect((await client.get('/api/auth/me')).json().user.status).toBe(status);
      const res = await client.get('/api/probe/active');
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('ACCOUNT_RESTRICTED');
    }
  });
});

describe('maintenance mode', () => {
  test('everything but sign-in and admin answers 503 to non-admins while it is on', async () => {
    const user = await signIn(h, await makeAccount(database.db));
    const admin = await signIn(h, await makeAccount(database.db, { role: 'admin' }));
    expect((await user.get('/api/probe')).statusCode).toBe(200);

    await database.db.update(systemConfig).set({ maintenanceMode: true });

    const blocked = await user.get('/api/probe');
    expect(blocked.statusCode).toBe(503);
    expect(blocked.json().code).toBe('MAINTENANCE_MODE');
    expect(blocked.headers['retry-after']).toBe('600');
    expect((await h.client().get('/api/probe')).statusCode).toBe(503);
    expect((await user.post('/api/bids', {})).statusCode).toBe(503);

    // An admin can still sign in and work; health checks keep passing.
    expect((await admin.get('/api/probe')).statusCode).toBe(200);
    expect((await h.client().get('/api/auth/me')).statusCode).toBe(200);
    expect((await h.client().get('/health')).statusCode).toBe(200);

    await database.db.update(systemConfig).set({ maintenanceMode: false });
    expect((await user.get('/api/probe')).statusCode).toBe(200);
  });
});

describe('request limits', () => {
  test('too many sign-in attempts from one address answer 429 with Retry-After', async () => {
    const limited = await createHarness(database.db, { rateLimit: true });
    try {
      // A different address each time: one address guessed repeatedly is stopped much
      // earlier, by the failed-login lock, and this test is about the route's own limit.
      let guesses = 0;
      const attempt = (ip: string) =>
        limited.app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { origin: ORIGIN },
          payload: { email: `nobody${(guesses += 1)}@mail.test`, password: PASSWORD },
          remoteAddress: ip,
        });
      for (let i = 0; i < 30; i += 1) expect((await attempt('203.0.113.50')).statusCode).toBe(401);
      const over = await attempt('203.0.113.50');
      expect(over.statusCode).toBe(429);
      expect(over.json().code).toBe('RATE_LIMITED');
      expect(over.headers['retry-after']).toBeDefined();
      // Another address has its own allowance, and another route its own counter.
      expect((await attempt('203.0.113.51')).statusCode).toBe(401);
      const otherRoute = await limited.app.inject({
        method: 'POST',
        url: '/api/auth/password/forgot',
        headers: { origin: ORIGIN },
        payload: { email: 'nobody@mail.test' },
        remoteAddress: '203.0.113.50',
      });
      expect(otherRoute.statusCode).toBe(200);
    } finally {
      await limited.app.close();
    }
  });

  test('a forged X-Forwarded-For does not open a fresh allowance', async () => {
    const limited = await createHarness(database.db, { rateLimit: true });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await limited.app.inject({
          method: 'POST',
          url: '/api/auth/phone/request',
          headers: { origin: ORIGIN, 'x-forwarded-for': `10.0.0.${i}` },
          payload: { phone: '+972529999999' },
          remoteAddress: '203.0.113.60',
        });
        statuses.push(res.statusCode);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    } finally {
      await limited.app.close();
    }
  });
});

describe('bidding over HTTP', () => {
  test('a signed-in bidder places a bid; the audit row records where it came from', async () => {
    const seller = await makeAccount(database.db);
    const bidder = await makeAccount(database.db);
    const auction = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 1000 });
    const client = await signIn(h, bidder);

    const res = await client.post(
      '/api/bids',
      { auctionId: auction.id, amount: 1500 },
      { 'user-agent': 'TestBrowser/1.0', 'x-device-id': 'device-1234567890' }
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      replayed: false,
      bid: { auctionId: auction.id, userId: bidder.id, amount: 1500 },
      auction: { id: auction.id, currentPrice: 1500, bidsCount: 1 },
    });
    expect(res.json().bid.amountAgorot).toBeUndefined();

    const [event] = await database.db.select().from(bidEvents);
    expect(event).toMatchObject({
      outcome: 'accepted',
      userId: bidder.id,
      ip: '127.0.0.1',
      userAgent: 'TestBrowser/1.0',
      deviceId: 'device-1234567890',
    });
  });

  test('anonymous bids are refused and nobody can bid as someone else', async () => {
    const seller = await makeAccount(database.db);
    const bidder = await makeAccount(database.db);
    const auction = await makeAuction(database.db, await makeCar(database.db, seller));

    const anonymous = await h.client().post('/api/bids', { auctionId: auction.id, amount: 1500 });
    expect(anonymous.statusCode).toBe(401);

    // A userId in the body is ignored; the session decides who is bidding.
    const client = await signIn(h, seller);
    const spoofed = await client.post('/api/bids', { auctionId: auction.id, amount: 1500, userId: bidder.id });
    expect(spoofed.statusCode).toBe(403);
    expect(spoofed.json().code).toBe('SELLER_CANNOT_BID');
    expect((await getAuction(database.db, auction.id)).bidsCount).toBe(0);
  });

  test('refusals carry their code and the smallest acceptable bid', async () => {
    const seller = await makeAccount(database.db);
    const auction = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 1000 });
    const client = await signIn(h, await makeAccount(database.db));

    const low = await client.post('/api/bids', { auctionId: auction.id, amount: 900 });
    expect(low.statusCode).toBe(400);
    expect(low.json()).toMatchObject({ code: 'BID_TOO_LOW', minimumBid: 1020 });

    const malformed = await client.post('/api/bids', { auctionId: 'not-an-id', amount: 'lots' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().code).toBe('VALIDATION_ERROR');

    const suspended = await signIn(h, await makeAccount(database.db, { status: 'SUSPENDED' }));
    const refused = await suspended.post('/api/bids', { auctionId: auction.id, amount: 1500 });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('ACCOUNT_RESTRICTED');
  });

  test('a retried request with the same Idempotency-Key places one bid', async () => {
    const seller = await makeAccount(database.db);
    const auction = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 1000 });
    const client = await signIn(h, await makeAccount(database.db));
    const send = () =>
      client.post('/api/bids', { auctionId: auction.id, amount: 1500 }, { 'idempotency-key': 'retry-key-0001' });

    const first = await send();
    const retry = await send();
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ replayed: true, bid: { id: first.json().bid.id } });
    expect((await getAuction(database.db, auction.id)).bidsCount).toBe(1);

    const bad = await client.post('/api/bids', { auctionId: auction.id, amount: 2000 }, { 'idempotency-key': 'x' });
    expect(bad.statusCode).toBe(400);
  });
});
