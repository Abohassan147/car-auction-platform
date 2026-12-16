/**
 * The administrators' dashboard: who may use it, what changing an account does, and
 * that stopping an auction or the whole marketplace never costs bidders time.
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import {
  adminAuditLog,
  apiLogs,
  auctions,
  fees,
  outbox,
  paymentMethods,
  sessions,
  systemConfig,
  users,
  watchlistItems,
} from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { setMarketplacePaused } from '../src/modules/admin/routes.ts';
import { loadMoneySettings } from '../src/modules/money/settings.ts';
import { API_LOG_RETENTION_MS, deleteOldApiLogs, recordApiCall } from '../src/services/apiLog.ts';
import { toMessages } from '../src/realtime/events.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import {
  getAuction,
  makeAuction,
  makeCar,
  makeCategory,
  openTestDatabase,
  recordBid,
  resetDatabase,
} from './support/db.ts';

let database: Database;
let h: Harness;
let admin: User;
let otherAdmin: User;
let seller: User;
let buyer: User;
let car: Car;
let auction: Auction;
let asAdmin: Client;

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  h.registry.clear();
  h.registryDown = false;
  [admin, otherAdmin, seller, buyer] = await Promise.all([
    makeAccount(db, { role: 'admin' }),
    makeAccount(db, { role: 'admin' }),
    makeAccount(db),
    makeAccount(db, { phone: '+972501234567' }),
  ]);
  car = await makeCar(db, seller);
  auction = await makeAuction(db, car);
  asAdmin = await signIn(h, admin);
});

const userNow = async (user: User) => (await database.db.select().from(users).where(eq(users.id, user.id)))[0]!;
const lastAudit = async () => (await database.db.select().from(adminAuditLog).orderBy(adminAuditLog.id)).at(-1);

describe('who may use it', () => {
  test('every route refuses a visitor and an ordinary user', async () => {
    const routes: ['get' | 'post' | 'put' | 'delete', string][] = [
      ['get', '/api/admin/stats'],
      ['get', '/api/admin/server-status'],
      ['get', '/api/admin/users'],
      ['put', `/api/admin/users/${buyer.id}`],
      ['delete', `/api/admin/users/${buyer.id}`],
      ['get', '/api/admin/auctions'],
      ['post', `/api/admin/auctions/${auction.id}/suspend`],
      ['post', '/api/admin/auctions/pause-all'],
      ['post', '/api/admin/auctions/resume-all'],
      ['get', '/api/admin/logs/audit'],
      ['get', '/api/admin/logs/api'],
      ['get', '/api/admin/config'],
      ['put', '/api/admin/config'],
    ];
    const asSeller = await signIn(h, seller);
    for (const [method, url] of routes) {
      const body =
        method === 'get' || method === 'delete'
          ? undefined
          : { status: 'BANNED', isSuspended: true, maintenanceMode: true };
      const anonymous =
        method === 'get' || method === 'delete' ? await h.client()[method](url) : await h.client()[method](url, body);
      expect(anonymous.statusCode, `${method} ${url} (visitor)`).toBe(401);
      const user =
        method === 'get' || method === 'delete' ? await asSeller[method](url) : await asSeller[method](url, body);
      expect(user.statusCode, `${method} ${url} (user)`).toBe(403);
    }
    expect((await userNow(buyer)).status).toBe('ACTIVE');
    expect((await getAuction(database.db, auction.id)).isSuspended).toBe(false);
    const [config] = await database.db.select().from(systemConfig);
    expect(config).toMatchObject({ auctionsPaused: false, maintenanceMode: false });
  });
});

describe('the record of what administrators did', () => {
  test('cannot be edited or deleted, even by the database user the server runs as', async () => {
    const { db } = database;
    const [row] = await db.insert(adminAuditLog).values({ action: 'test.action', targetType: 'user' }).returning();
    await expect(
      db.update(adminAuditLog).set({ action: 'rewritten' }).where(eq(adminAuditLog.id, row!.id))
    ).rejects.toThrow();
    await expect(db.delete(adminAuditLog).where(eq(adminAuditLog.id, row!.id))).rejects.toThrow();
    expect(await lastAudit()).toMatchObject({ action: 'test.action' });
  });
});

describe('figures and lists', () => {
  test('the overview counts what is there', async () => {
    await makeCategory(database.db);
    await recordBid(database.db, auction, buyer, 1500);
    await makeAuction(database.db, await makeCar(database.db, seller), { status: 'ended' });
    await database.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, otherAdmin.id));
    const res = await asAdmin.get('/api/admin/stats');
    expect(res.json()).toEqual({
      totals: { cars: 2, auctions: 2, users: 3, bids: 1, categories: 3 },
      liveAuctions: 1,
      newUsersToday: 3,
      auctionsPaused: false,
    });
  });

  test('the status page reports each service from what is configured', async () => {
    const services = (await asAdmin.get('/api/admin/server-status')).json().services as {
      key: string;
      status: string;
    }[];
    const status = Object.fromEntries(services.map((service) => [service.key, service.status]));
    expect(status).toEqual({
      database: 'healthy',
      auctionEngine: 'running',
      chat: 'online',
      email: 'offline',
      sms: 'offline',
      payments: 'offline',
      media: 'online',
    });
    await asAdmin.post('/api/admin/auctions/pause-all');
    const paused = (await asAdmin.get('/api/admin/server-status')).json();
    expect(paused.auctionsPaused).toBe(true);
    expect(paused.services.find((s: { key: string }) => s.key === 'auctionEngine').status).toBe('paused');
  });

  test('accounts and auctions are listed newest first with what the tables show', async () => {
    const usersRes = (await asAdmin.get('/api/admin/users')).json();
    expect(usersRes.total).toBe(4);
    const listed = usersRes.items.find((u: { id: string }) => u.id === buyer.id);
    expect(listed).toMatchObject({
      _id: buyer.id,
      name: buyer.name,
      email: buyer.email,
      role: 'user',
      status: 'ACTIVE',
    });
    // Nothing that lets someone sign in is ever listed.
    expect(JSON.stringify(usersRes)).not.toMatch(/passwordHash|tokenVersion|\$argon2/);

    await recordBid(database.db, auction, buyer, 1500);
    const auctionsRes = (await asAdmin.get('/api/admin/auctions')).json();
    expect(auctionsRes).toMatchObject({ total: 1 });
    expect(auctionsRes.items[0]).toMatchObject({
      _id: auction.id,
      status: 'live',
      isSuspended: false,
      startPrice: 1000,
      currentPrice: 1500,
      bidsCount: 1,
      carId: { make: 'Toyota', model: 'Corolla', plateNumber: car.plateNumber },
    });
  });
});

describe('changing an account', () => {
  const update = (target: User, body: Record<string, unknown>) => asAdmin.put(`/api/admin/users/${target.id}`, body);

  test('a ban signs the account out everywhere and says why; lifting it clears the reason', async () => {
    const asBuyer = await signIn(h, buyer);
    const res = await update(buyer, { status: 'BANNED', statusReason: 'Fake listings <script>' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'BANNED', statusReason: 'Fake listings script' });
    expect(await database.db.select().from(sessions).where(eq(sessions.userId, buyer.id))).toHaveLength(0);
    expect((await asBuyer.get('/api/auth/me')).json().user).toBeNull();
    expect(await lastAudit()).toMatchObject({
      action: 'update_user',
      actorId: admin.id,
      targetId: buyer.id,
      metadata: { status: 'BANNED', statusBefore: 'ACTIVE' },
    });

    expect((await update(buyer, { status: 'ACTIVE' })).json()).toMatchObject({ status: 'ACTIVE', statusReason: null });
    // A restriction without a stated reason still records one.
    expect((await update(buyer, { status: 'SUSPENDED' })).json().statusReason).toBe('Set by an administrator');
  });

  test('an administrator cannot restrict themselves or another administrator, in any combination', async () => {
    for (const [target, body, status, code] of [
      [admin, { status: 'BANNED' }, 400, 'CANNOT_CHANGE_SELF'],
      [admin, { role: 'user' }, 400, 'CANNOT_CHANGE_SELF'],
      [otherAdmin, { status: 'SUSPENDED' }, 403, 'FORBIDDEN'],
      [otherAdmin, { role: 'user' }, 403, 'FORBIDDEN'],
      // Lowering the role and banning in one request must not slip past the check.
      [otherAdmin, { role: 'user', status: 'BANNED' }, 403, 'FORBIDDEN'],
    ] as const) {
      const res = await update(target, body);
      expect([res.statusCode, res.json().code], JSON.stringify(body)).toEqual([status, code]);
    }
    expect(await userNow(otherAdmin)).toMatchObject({ role: 'admin', status: 'ACTIVE' });
    expect((await asAdmin.delete(`/api/admin/users/${otherAdmin.id}`)).statusCode).toBe(403);
    expect((await asAdmin.delete(`/api/admin/users/${admin.id}`)).statusCode).toBe(400);
    // Their own name is theirs to change.
    expect((await update(admin, { name: 'New Name' })).json().name).toBe('New Name');
  });

  test('a role can be given, and a phone typed by an administrator is not a confirmed one', async () => {
    expect((await update(seller, { role: 'dealer' })).json().role).toBe('dealer');
    const res = await update(buyer, { phone: '050-999-8877' });
    expect(res.json()).toMatchObject({ phone: '+972509998877', isPhoneVerified: false });
    // The same number again changes nothing, so it does not un-confirm anything either.
    await database.db.update(users).set({ isPhoneVerified: true }).where(eq(users.id, buyer.id));
    expect((await update(buyer, { phone: '+972509998877' })).json().isPhoneVerified).toBe(true);
    expect((await update(seller, { phone: '+972509998877' })).json().code).toBe('PHONE_IN_USE');
    // A number can be corrected, not removed: without one the account could not sign in.
    for (const bad of [{ role: 'owner' }, { status: 'GONE' }, { phone: 'abc' }, { phone: '' }, { name: '   ' }]) {
      expect((await update(buyer, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(
      (await update({ ...buyer, id: '3f0e7c1a-1111-4222-8333-444455556666' }, { role: 'dealer' })).statusCode
    ).toBe(404);
  });
});

describe('removing an account', () => {
  const remove = (target: User) => asAdmin.delete(`/api/admin/users/${target.id}`);

  test('keeps the records, wipes the person, and closes every way in', async () => {
    const asBuyer = await signIn(h, buyer);
    const past = await makeAuction(database.db, await makeCar(database.db, seller), { status: 'ended' });
    await recordBid(database.db, past, buyer, 1500);
    await database.db.insert(watchlistItems).values({ userId: buyer.id, auctionId: auction.id });
    await database.db.insert(paymentMethods).values({
      userId: buyer.id,
      provider: 'sandbox',
      token: 'tok',
      brand: 'Visa',
      last4: '4242',
      expMonth: 1,
      expYear: 2030,
      isDefault: true,
    });

    expect((await remove(buyer)).json()).toEqual({ ok: true });
    const gone = await userNow(buyer);
    expect(gone).toMatchObject({
      name: 'Deleted user',
      email: `deleted-${buyer.id}@deleted.invalid`,
      phone: null,
      passwordHash: null,
      isEmailVerified: false,
    });
    expect(gone.deletedAt).not.toBeNull();
    expect((await asBuyer.get('/api/auth/me')).json().user).toBeNull();
    expect(
      (await h.client().post('/api/auth/login', { email: buyer.email, password: 'Str0ng!Passw0rd' })).statusCode
    ).toBe(401);
    expect(await database.db.select().from(watchlistItems)).toHaveLength(0);
    expect((await database.db.select().from(paymentMethods))[0]!.removedAt).not.toBeNull();
    // The bid on the finished auction is still on record.
    expect((await getAuction(database.db, past.id)).bidsCount).toBe(1);
    // The address is free for a new registration, and the account is off the list.
    expect((await asAdmin.get('/api/admin/users')).json().items.map((u: { id: string }) => u.id)).not.toContain(
      buyer.id
    );
    expect((await remove(buyer)).statusCode).toBe(404);
    expect(await lastAudit()).toMatchObject({ action: 'delete_user', targetId: buyer.id });
  });

  test('is refused while the account still has business in progress', async () => {
    // A seller with an open auction.
    let res = await remove(seller);
    expect([res.statusCode, res.json().code]).toEqual([409, 'USER_HAS_OPEN_BUSINESS']);
    // A bidder on an open auction.
    await recordBid(database.db, auction, buyer, 1500);
    res = await remove(buyer);
    expect(res.json()).toMatchObject({
      code: 'USER_HAS_OPEN_BUSINESS',
      open: ['bids on auctions that are still open'],
    });
    // A sale in progress.
    await database.db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(database.db);
    expect((await remove(buyer)).json().open).toEqual(['a sale in progress']);
    expect((await remove(seller)).json().open).toEqual(['a sale in progress']);
    // A fee that is not settled.
    const debtor = await makeAccount(database.db);
    await database.db
      .insert(fees)
      .values({ userId: debtor.id, kind: 'featured_listing', amountAgorot: 9900, status: 'failed' });
    expect((await remove(debtor)).json().open).toEqual(['fees that are not settled']);
    expect((await userNow(seller)).deletedAt).toBeNull();
  });
});

describe('suspending one auction', () => {
  const suspend = (isSuspended: boolean, reason?: string) =>
    asAdmin.post(`/api/admin/auctions/${auction.id}/suspend`, { isSuspended, reason });

  test('stops the bidding, and resuming gives back the time it was stopped', async () => {
    const before = await getAuction(database.db, auction.id);
    await database.db.delete(outbox);
    const res = await suspend(true, 'Checking the documents');
    expect(res.json()).toMatchObject({ status: 'paused', isSuspended: true });
    const bid = await placeBid(database.db, { auctionId: auction.id, userId: buyer.id, amount: 1500 });
    expect(bid).toMatchObject({ ok: false, code: 'AUCTION_SUSPENDED' });
    expect(await getAuction(database.db, auction.id)).toMatchObject({ suspensionReason: 'Checking the documents' });

    // Twenty minutes pass, during which nobody could bid.
    const stoppedAt = new Date(Date.now() - 20 * 60_000);
    await database.db.execute(
      // Written as SQL so that the "last written" time is the one set here.
      sql`update auctions set updated_at = ${stoppedAt.toISOString()}::timestamptz where id = ${auction.id}`
    );
    const resumed = await suspend(false);
    expect(resumed.json()).toMatchObject({ status: 'live', isSuspended: false });
    const after = await getAuction(database.db, auction.id);
    const gained = after.endsAt.getTime() - before.endsAt.getTime();
    expect(Math.abs(gained - 20 * 60_000)).toBeLessThan(5_000);
    expect(after.suspensionReason).toBeNull();
    expect((await placeBid(database.db, { auctionId: auction.id, userId: buyer.id, amount: 1500 })).ok).toBe(true);

    const topics = (await database.db.select().from(outbox)).map((row) => row.topic);
    expect(topics.slice(0, 2)).toEqual(['auction.paused', 'auction.live']);
    expect(toMessages('auction.paused', { auctionId: auction.id }, 's').map((m) => [m.event, m.data.status])).toEqual([
      ['auction:state', 'paused'],
      ['list:update', 'paused'],
    ]);
    const audits = (await database.db.select().from(adminAuditLog).orderBy(adminAuditLog.id)).map((row) => row.action);
    expect(audits).toEqual(['suspend_auction', 'resume_auction']);
  });

  test('a suspended auction does not close while it is stopped, even past its end time', async () => {
    await suspend(true);
    await database.db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 60_000) })
      .where(eq(auctions.id, auction.id));
    expect(await closeDueAuctions(database.db)).toEqual([]);
    expect((await getAuction(database.db, auction.id)).status).toBe('paused');
  });

  test('saying the same thing twice changes nothing, and a finished auction cannot be suspended', async () => {
    await suspend(true);
    const again = await suspend(true);
    expect(again.statusCode).toBe(200);
    expect(await database.db.select().from(adminAuditLog)).toHaveLength(1);
    await suspend(false);
    await database.db.update(auctions).set({ status: 'sold' }).where(eq(auctions.id, auction.id));
    const res = await suspend(true);
    expect([res.statusCode, res.json().code]).toEqual([400, 'AUCTION_NOT_AVAILABLE']);
    expect(
      (await asAdmin.post('/api/admin/auctions/3f0e7c1a-1111-4222-8333-444455556666/suspend', { isSuspended: true }))
        .statusCode
    ).toBe(404);
    expect((await asAdmin.post(`/api/admin/auctions/${auction.id}/suspend`, {})).statusCode).toBe(400);
  });
});

describe('stopping the whole marketplace', () => {
  test('no bids and no closings while it is stopped; running auctions get the time back', async () => {
    const endingSoon = await makeAuction(database.db, await makeCar(database.db, seller), {
      endsAt: new Date(Date.now() + 5 * 60_000),
    });
    const alreadyOver = await makeAuction(database.db, await makeCar(database.db, seller), { status: 'ended' });
    const before = await getAuction(database.db, endingSoon.id);

    expect((await asAdmin.post('/api/admin/auctions/pause-all')).json()).toMatchObject({
      ok: true,
      auctionsPaused: true,
    });
    expect(await placeBid(database.db, { auctionId: auction.id, userId: buyer.id, amount: 1500 })).toMatchObject({
      ok: false,
      code: 'MARKETPLACE_PAUSED',
    });
    // Half an hour passes: the auction's end time comes and goes.
    const pausedAt = new Date(Date.now() - 30 * 60_000);
    await database.db.transaction(async (tx) => {
      const [config] = await tx.select().from(systemConfig);
      await tx
        .update(systemConfig)
        .set({ settings: { ...config!.settings, auctionsPausedAt: pausedAt.toISOString() } })
        .where(eq(systemConfig.id, 1));
    });
    expect(await closeDueAuctions(database.db, new Date(Date.now() + 10 * 60_000))).toEqual([]);

    const resumed = await asAdmin.post('/api/admin/auctions/resume-all');
    expect(resumed.json()).toMatchObject({ ok: true, auctionsPaused: false, extended: 2 });
    const after = await getAuction(database.db, endingSoon.id);
    const gained = after.endsAt.getTime() - before.endsAt.getTime();
    expect(Math.abs(gained - 30 * 60_000)).toBeLessThan(5_000);
    expect((await getAuction(database.db, alreadyOver.id)).endsAt.getTime()).toBe(alreadyOver.endsAt.getTime());
    const [config] = await database.db.select().from(systemConfig);
    expect(config!.settings).not.toHaveProperty('auctionsPausedAt');
    expect((await placeBid(database.db, { auctionId: auction.id, userId: buyer.id, amount: 1500 })).ok).toBe(true);
    expect((await database.db.select().from(adminAuditLog).orderBy(adminAuditLog.id)).map((row) => row.action)).toEqual(
      ['pause_all_auctions', 'resume_all_auctions']
    );
  });

  test('pausing twice does not move the moment it stopped', async () => {
    const first = new Date('2026-01-01T10:00:00Z');
    await database.db.transaction((tx) => setMarketplacePaused(tx, true, admin.id, first));
    const again = await database.db.transaction((tx) =>
      setMarketplacePaused(tx, true, admin.id, new Date('2026-01-01T11:00:00Z'))
    );
    expect(again).toEqual({ changed: false, extended: 0 });
    const [config] = await database.db.select().from(systemConfig);
    expect(config!.settings.auctionsPausedAt).toBe(first.toISOString());
    // Resuming when nothing is paused extends nothing.
    await database.db.transaction((tx) => setMarketplacePaused(tx, false, admin.id, new Date('2026-01-01T12:00:00Z')));
    expect(await database.db.transaction((tx) => setMarketplacePaused(tx, false, admin.id))).toEqual({
      changed: false,
      extended: 0,
    });
  });
});

describe('settings', () => {
  test('the switches are saved, and the fee schedule cannot be overwritten from here', async () => {
    const got = (await asAdmin.get('/api/admin/config')).json();
    expect(got).toMatchObject({ auctionsPaused: false, maintenanceMode: false, settings: {} });
    const res = await asAdmin.put('/api/admin/config', {
      auctionsPaused: false,
      maintenanceMode: true,
      settings: {
        banner: 'Back soon',
        money: { enabled: true, buyerCommission: { rateBps: 0, min: 0, max: 0 } },
        verification: { sellerIdentityRequired: true },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ maintenanceMode: true, settings: { banner: 'Back soon' } });
    expect(res.json().settings).not.toHaveProperty('money');
    expect(res.json().settings).not.toHaveProperty('verification');
    expect((await loadMoneySettings(database.db)).enabled).toBe(false);
    expect(await lastAudit()).toMatchObject({
      action: 'update_system_config',
      metadata: { maintenanceMode: true, settingsKeys: ['banner'] },
    });

    // Maintenance shuts ordinary visitors out and leaves the administrator in.
    expect((await h.client().get('/api/auctions')).statusCode).toBe(503);
    expect((await asAdmin.get('/api/auctions')).statusCode).toBe(200);
    await asAdmin.put('/api/admin/config', { maintenanceMode: false });
    expect((await h.client().get('/api/auctions')).statusCode).toBe(200);

    // The pause switch on this page behaves like the button.
    await asAdmin.put('/api/admin/config', { auctionsPaused: true });
    const [config] = await database.db.select().from(systemConfig);
    expect(config!.auctionsPaused).toBe(true);
    expect(config!.settings).toHaveProperty('auctionsPausedAt');
    expect(config!.settings).toHaveProperty('banner', 'Back soon');
    expect((await asAdmin.put('/api/admin/config', { maintenanceMode: 'yes' })).statusCode).toBe(400);
  });
});

describe('logs', () => {
  test('the audit log names who did what', async () => {
    await asAdmin.put(`/api/admin/users/${buyer.id}`, { status: 'SUSPENDED' });
    const res = (await asAdmin.get('/api/admin/logs/audit')).json();
    expect(res.total).toBe(1);
    expect(res.items[0]).toMatchObject({
      action: 'update_user',
      targetType: 'User',
      targetId: buyer.id,
      actorId: { _id: admin.id, email: admin.email, name: admin.name },
    });
  });

  test('calls to the vehicle registry are logged without the plate', async () => {
    h.registerPlate('1234567');
    const client = h.client();
    await client.post('/api/integration/plate/verify', { plateNumber: '12-345-67' });
    await client.post('/api/integration/plate/verify', { plateNumber: '7654321' });
    await client.post('/api/integration/plate/verify', { plateNumber: 'abc' });
    h.registryDown = true;
    await client.post('/api/integration/plate/verify', { plateNumber: '1234567' });

    const res = (await asAdmin.get('/api/admin/logs/api')).json();
    expect(res.total).toBe(3);
    expect(
      res.items.map((row: { status: string; responseCode: number; metadata: unknown }) => [
        row.status,
        row.responseCode,
        row.metadata,
      ])
    ).toEqual([
      ['error', 503, { found: false }],
      ['success', 200, { found: false }],
      ['success', 200, { found: true }],
    ]);
    expect(res.items[0]).toMatchObject({ service: 'vehicle-registry', errorMessage: expect.any(String) });
    expect(JSON.stringify(res)).not.toMatch(/1234567|7654321/);
  });

  test('old entries are deleted after thirty days', async () => {
    await recordApiCall(database.db, { service: 'email', ok: true });
    await recordApiCall(database.db, { service: 'sms', ok: false, errorMessage: 'x'.repeat(2000) });
    await deleteOldApiLogs(database.db, new Date(Date.now() + API_LOG_RETENTION_MS - 60_000));
    const rows = await database.db.select().from(apiLogs);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.errorMessage).toHaveLength(500);
    await deleteOldApiLogs(database.db, new Date(Date.now() + API_LOG_RETENTION_MS + 60_000));
    expect(await database.db.select().from(apiLogs)).toHaveLength(0);
  });
});

describe('administrators with the daily tools only', () => {
  let staff: User;
  let asStaff: Client;
  beforeEach(async () => {
    staff = await makeAccount(database.db, { role: 'admin', adminLevel: 'staff' });
    asStaff = await signIn(h, staff);
  });

  test('do the daily work: see accounts and auctions, restrict an account, hold an auction', async () => {
    expect((await asStaff.get('/api/admin/users')).statusCode).toBe(200);
    expect((await asStaff.get('/api/admin/auctions')).statusCode).toBe(200);
    const restricted = await asStaff.put(`/api/admin/users/${buyer.id}`, {
      status: 'SUSPENDED',
      statusReason: 'Check',
    });
    expect(restricted.statusCode).toBe(200);
    expect((await userNow(buyer)).status).toBe('SUSPENDED');
    const held = await asStaff.post(`/api/admin/auctions/${auction.id}/suspend`, { isSuspended: true });
    expect(held.json()).toMatchObject({ isSuspended: true });
    // Who they are says so, for the pages to hide what they cannot use.
    expect((await asStaff.get('/api/auth/me')).json().user.adminLevel).toBe('staff');
  });

  test('cannot change who can do what, remove accounts, or change how the site behaves', async () => {
    const refused: [string, () => ReturnType<Client['get']>][] = [
      ['make a dealer', () => asStaff.put(`/api/admin/users/${buyer.id}`, { role: 'dealer' })],
      ['remove an account', () => asStaff.delete(`/api/admin/users/${buyer.id}`)],
      ['change a level', () => asStaff.put(`/api/admin/users/${otherAdmin.id}/level`, { adminLevel: 'staff' })],
      ['change the settings', () => asStaff.put('/api/admin/config', { maintenanceMode: true })],
      ['stop the marketplace', () => asStaff.post('/api/admin/auctions/pause-all')],
      ['read the audit log', () => asStaff.get('/api/admin/logs/audit')],
      ['change the fees', () => asStaff.put('/api/admin/money/settings', {})],
      ['change verification', () => asStaff.put('/api/admin/verification/settings', { sellerIdentityRequired: true })],
      ['add a category', () => asStaff.post('/api/categories', { name: 'Vans', slug: 'vans' })],
      ['remove an auction for good', () => asStaff.delete(`/api/auctions/${auction.id}`)],
    ];
    for (const [what, attempt] of refused) {
      const res = await attempt();
      expect([what, res.statusCode, res.json().code]).toEqual([what, 403, 'OWNER_ONLY']);
    }
    expect((await userNow(buyer)).role).toBe('user');
    expect((await userNow(buyer)).deletedAt).toBeNull();
  });

  test('an owner sets the level, not their own, and a new administrator starts as staff', async () => {
    const raised = await asAdmin.put(`/api/admin/users/${staff.id}/level`, { adminLevel: 'owner' });
    expect(raised.json()).toMatchObject({ role: 'admin', adminLevel: 'owner' });
    expect(await lastAudit()).toMatchObject({ action: 'update_admin_level', targetId: staff.id });

    const own = await asAdmin.put(`/api/admin/users/${admin.id}/level`, { adminLevel: 'staff' });
    expect([own.statusCode, own.json().code]).toEqual([400, 'CANNOT_CHANGE_SELF']);
    expect((await asAdmin.put(`/api/admin/users/${buyer.id}/level`, { adminLevel: 'owner' })).statusCode).toBe(400);

    const promoted = await asAdmin.put(`/api/admin/users/${buyer.id}`, { role: 'admin' });
    if (promoted.statusCode === 200) expect((await userNow(buyer)).adminLevel).toBe('staff');
  });
});
