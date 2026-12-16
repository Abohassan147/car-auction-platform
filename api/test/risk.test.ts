/**
 * The risk engine against a real database: the manipulation scenarios it has to catch,
 * the honest behaviour it has to leave alone, and what administrators can do with
 * what it finds.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import {
  accountTraces,
  adminAuditLog,
  auctions,
  bidEvents,
  dealerProfiles,
  fraudSignalUsers,
  fraudSignals,
  sessions,
  uploads,
  users,
  verificationRequests,
} from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { analyzeAuction, dueAuctions, runRiskScan } from '../src/modules/risk/engine.ts';
import { ENGINE_REASON } from '../src/modules/risk/score.ts';
import {
  SHARED_ADDRESS_LIMIT,
  TRACE_RETENTION_MS,
  deleteOldTraces,
  linksAmong,
  recordIdentityTraces,
  recordTraces,
} from '../src/modules/risk/traces.ts';
import { saveUpload } from '../src/modules/media/uploads.ts';
import { createMemoryStorage } from '../src/services/storage.ts';
import { PASSWORD, createHarness, makeAccount, signIn, testEnv, type Client, type Harness } from './support/app.ts';
import { makeAuction, makeCar, makeUser, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let admin: User;
let car: Car;
let auction: Auction;

/** Public addresses reserved for documentation, so they count as real ones. */
const HOME = '203.0.113.10';
const OFFICE = '198.51.100.20';
const ELSEWHERE = '192.0.2.30';
const SELLER_PC = 'device-seller-pc-01';
const ALICE_PHONE = 'device-alice-phone-01';
const BOB_PHONE = 'device-bob-phone-01';

beforeAll(async () => {
  database = openTestDatabase(30);
  // One trusted proxy, so a test can say which address a request came from.
  h = await createHarness(database.db, { env: testEnv({ TRUST_PROXY: '1' }) });
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob, admin] = await Promise.all([
    makeAccount(db),
    makeAccount(db),
    makeAccount(db),
    makeAccount(db, { role: 'admin' }),
  ]);
  car = await makeCar(db, seller);
  auction = await makeAuction(db, car, { startPrice: 1000 });
});

const from = (ip: string, deviceId?: string): Record<string, string> => ({
  'x-forwarded-for': ip,
  ...(deviceId ? { 'x-device-id': deviceId } : {}),
});

/** Signs in the way a browser at that address, on that device, would. */
async function signInFrom(user: User, ip: string, deviceId?: string): Promise<Client> {
  const client = h.client();
  const res = await client.post('/api/auth/login', { email: user.email, password: PASSWORD }, from(ip, deviceId));
  expect(res.statusCode).toBe(200);
  return client;
}

const bid = (user: User, amount: number, origin: { ip?: string; deviceId?: string } = {}, on: Auction = auction) =>
  placeBid(database.db, { auctionId: on.id, userId: user.id, amount, ...origin });

/** Two bidders taking turns, `count` bids in all, starting just above the price given. */
async function duel(first: User, second: User, count: number, on: Auction = auction, startAt = 1100) {
  let amount = startAt;
  for (let i = 0; i < count; i += 1) {
    const result = await bid(i % 2 === 0 ? first : second, amount, {}, on);
    expect(result.ok).toBe(true);
    amount = Math.ceil(amount * 1.02) + 5;
  }
}

async function signals() {
  const rows = await database.db.select().from(fraudSignals).orderBy(fraudSignals.createdAt);
  const people = await database.db.select().from(fraudSignalUsers);
  return rows.map((row) => ({
    ...row,
    userIds: people
      .filter((person) => person.signalId === row.id)
      .map((person) => person.userId)
      .sort(),
  }));
}

const account = async (user: User) => {
  const [row] = await database.db.select().from(users).where(eq(users.id, user.id));
  return row!;
};
const standing = async (user: User) => {
  const row = await account(user);
  return { status: row.status, score: row.riskScore, reason: row.statusReason };
};

describe('a seller bidding on their own car with a second account', () => {
  test('caught by the shared device: both accounts are held for review and can no longer bid or list', async () => {
    const { db } = database;
    // The seller signs in on their computer; so does their other account, "Alice".
    const asSeller = await signInFrom(seller, HOME, SELLER_PC);
    const asShill = await signInFrom(alice, ELSEWHERE, SELLER_PC);
    const asBob = await signInFrom(bob, OFFICE, BOB_PHONE);

    expect(
      (await asShill.post('/api/bids', { auctionId: auction.id, amount: 1100 }, from(ELSEWHERE, SELLER_PC))).statusCode
    ).toBe(201);
    expect(
      (await asBob.post('/api/bids', { auctionId: auction.id, amount: 1200 }, from(OFFICE, BOB_PHONE))).statusCode
    ).toBe(201);
    // The engine has not run yet: nothing is held back by it.
    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 0, reason: null });

    const result = await runRiskScan(db);

    expect(await signals()).toMatchObject([
      {
        type: 'SELLER_BIDDER_LINK',
        severity: 'CRITICAL',
        status: 'OPEN',
        auctionId: auction.id,
        details: { shared: ['device'] },
        userIds: [seller.id, alice.id].sort(),
      },
    ]);
    expect(result.changes.map((change) => [change.userId, change.to]).sort()).toEqual(
      [
        [seller.id, 'UNDER_REVIEW'],
        [alice.id, 'UNDER_REVIEW'],
      ].sort()
    );
    expect(await standing(alice)).toEqual({ status: 'UNDER_REVIEW', score: 80, reason: ENGINE_REASON });
    expect(await standing(seller)).toEqual({ status: 'UNDER_REVIEW', score: 80, reason: ENGINE_REASON });
    // The honest bidder is not touched.
    expect(await standing(bob)).toEqual({ status: 'ACTIVE', score: 0, reason: null });

    const refused = await asShill.post(
      '/api/bids',
      { auctionId: auction.id, amount: 1500 },
      from(ELSEWHERE, SELLER_PC)
    );
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('ACCOUNT_RESTRICTED');
    const second = await makeCar(db, seller);
    expect(
      (await asSeller.post('/api/auctions', { carId: second.id, startPrice: 1000 }, from(HOME, SELLER_PC))).statusCode
    ).toBe(403);
    // The auction itself is held until an administrator has looked, so Bob waits too.
    const waiting = await asBob.post('/api/bids', { auctionId: auction.id, amount: 1300 }, from(OFFICE, BOB_PHONE));
    expect([waiting.statusCode, waiting.json().code]).toEqual([403, 'AUCTION_SUSPENDED']);

    // The engine has no user to act as, but its decision is on record.
    const log = await db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'risk_status_changed'));
    expect(log.map((row) => [row.actorId, row.targetId, row.metadata]).sort()).toEqual(
      [
        [null, seller.id, { from: 'ACTIVE', to: 'UNDER_REVIEW', score: 80 }],
        [null, alice.id, { from: 'ACTIVE', to: 'UNDER_REVIEW', score: 80 }],
      ].sort()
    );
  });

  test('the auction is stopped until an administrator has looked, and is not stopped twice', async () => {
    const { db } = database;
    await signInFrom(seller, HOME, SELLER_PC);
    const asShill = await signInFrom(alice, ELSEWHERE, SELLER_PC);
    const asBob = await signInFrom(bob, OFFICE, BOB_PHONE);
    await asShill.post('/api/bids', { auctionId: auction.id, amount: 1100 }, from(ELSEWHERE, SELLER_PC));
    const row = async () => (await db.select().from(auctions).where(eq(auctions.id, auction.id)))[0]!;
    expect(await row()).toMatchObject({ isSuspended: false, status: 'live' });

    await runRiskScan(db);
    expect(await row()).toMatchObject({ isSuspended: true, status: 'paused', suspensionReason: 'RISK_HOLD' });
    // Nobody can bid while it is held, the honest bidder included.
    const held = await asBob.post('/api/bids', { auctionId: auction.id, amount: 1200 }, from(OFFICE, BOB_PHONE));
    expect([held.statusCode, held.json().code]).toEqual([403, 'AUCTION_SUSPENDED']);

    // An administrator looks and lets it run again. More bids, another scan: the
    // finding is not new any more, so the engine leaves their decision alone.
    await db
      .update(auctions)
      .set({ isSuspended: false, status: 'live', suspensionReason: null })
      .where(eq(auctions.id, auction.id));
    expect(
      (await asBob.post('/api/bids', { auctionId: auction.id, amount: 1200 }, from(OFFICE, BOB_PHONE))).statusCode
    ).toBe(201);
    await runRiskScan(db);
    expect(await row()).toMatchObject({ isSuspended: false, status: 'live' });
  });

  test('the held account’s automatic maximum stops bidding for it', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { deviceId: SELLER_PC });
    expect(
      (
        await placeBid(db, {
          auctionId: auction.id,
          userId: alice.id,
          amount: 1100,
          maxAmount: 3000,
          deviceId: SELLER_PC,
        })
      ).ok
    ).toBe(true);
    await runRiskScan(db);
    expect((await standing(alice)).status).toBe('UNDER_REVIEW');
    // An administrator looked and let the auction run again; Alice stays held.
    await db
      .update(auctions)
      .set({ isSuspended: false, status: 'live', suspensionReason: null })
      .where(eq(auctions.id, auction.id));

    // Before, Alice's maximum would have answered this bid. Now Bob simply leads.
    const result = await bid(bob, 1200);
    expect(result).toMatchObject({ ok: true, leading: true, auction: { currentPrice: 1200, bidsCount: 2 } });
  });

  test('the device is known from the bid itself, even if the account signed in elsewhere', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { deviceId: SELLER_PC });
    // Alice never signed in with this device id; her bid carries it.
    await bid(alice, 1100, { ip: ELSEWHERE, deviceId: SELLER_PC });
    await runRiskScan(db);
    expect((await signals()).map((signal) => signal.type)).toEqual(['SELLER_BIDDER_LINK']);
    const traces = await db.select().from(accountTraces).where(eq(accountTraces.userId, alice.id));
    expect(traces.map((trace) => [trace.kind, trace.value]).sort()).toEqual([
      ['device', SELLER_PC],
      ['ip', ELSEWHERE],
    ]);
  });

  test('a refused attempt gives the device away too', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { deviceId: SELLER_PC });
    await bid(bob, 1200);
    // Too low to be accepted, but it came from the seller's computer.
    expect((await bid(alice, 1100, { deviceId: SELLER_PC })).ok).toBe(false);
    // Alice then bids properly from a clean device.
    await bid(alice, 1300, { deviceId: ALICE_PHONE });
    await runRiskScan(db);
    expect(await signals()).toMatchObject([{ type: 'SELLER_BIDDER_LINK', severity: 'CRITICAL' }]);
  });
});

describe('sharing an address', () => {
  test('a bidder at the seller’s address is flagged for a look, and nobody is restricted', async () => {
    const { db } = database;
    await signInFrom(seller, HOME, SELLER_PC);
    await signInFrom(alice, HOME, ALICE_PHONE);
    await bid(alice, 1100, { ip: HOME, deviceId: ALICE_PHONE });
    await runRiskScan(db);

    expect(await signals()).toMatchObject([
      { type: 'SELLER_BIDDER_LINK', severity: 'MEDIUM', details: { shared: ['ip'] } },
    ]);
    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 20, reason: null });
    expect(await standing(seller)).toEqual({ status: 'ACTIVE', score: 20, reason: null });
    expect((await bid(alice, 1500, { ip: HOME, deviceId: ALICE_PHONE })).ok).toBe(false); // already leading
    expect((await bid(bob, 1500)).ok).toBe(true);
  });

  test('two bidders at one address (a family, an office) are not reported', async () => {
    const { db } = database;
    await bid(alice, 1100, { ip: OFFICE, deviceId: ALICE_PHONE });
    await bid(bob, 1200, { ip: OFFICE, deviceId: BOB_PHONE });
    await runRiskScan(db);
    expect(await signals()).toEqual([]);
  });

  test('an address many accounts share (a mobile network) links nobody', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { ip: HOME });
    await recordTraces(db, alice.id, { ip: HOME });
    await bid(alice, 1100, { ip: HOME });
    expect(await linksAmong(db, [seller.id, alice.id])).toEqual([
      { a: expect.any(String), b: expect.any(String), kind: 'ip' },
    ]);

    // More accounts turn up at the same address than a household would have.
    const crowd = await Promise.all(Array.from({ length: SHARED_ADDRESS_LIMIT - 1 }, () => makeUser(db)));
    for (const person of crowd) await recordTraces(db, person.id, { ip: HOME });
    expect(await linksAmong(db, [seller.id, alice.id])).toEqual([]);
    await runRiskScan(db);
    expect(await signals()).toEqual([]);
  });

  test('the server’s own network and private addresses link nobody', async () => {
    const { db } = database;
    for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.7']) {
      await recordTraces(db, seller.id, { ip });
      await recordTraces(db, alice.id, { ip });
    }
    await bid(alice, 1100, { ip: '127.0.0.1' });
    await runRiskScan(db);
    expect(await db.select().from(accountTraces)).toEqual([]);
    expect(await signals()).toEqual([]);
  });
});

describe('bidders working together', () => {
  test('two accounts on one device bidding on the same auction are both limited', async () => {
    const { db } = database;
    await bid(alice, 1100, { deviceId: ALICE_PHONE });
    await bid(bob, 1200, { deviceId: ALICE_PHONE });
    await runRiskScan(db);

    expect(await signals()).toMatchObject([
      { type: 'LINKED_BIDDERS', severity: 'HIGH', userIds: [alice.id, bob.id].sort() },
    ]);
    expect(await standing(alice)).toEqual({ status: 'LIMITED', score: 40, reason: ENGINE_REASON });
    expect(await standing(bob)).toEqual({ status: 'LIMITED', score: 40, reason: ENGINE_REASON });
    expect((await bid(alice, 1500, { deviceId: ALICE_PHONE })).ok).toBe(false);
  });

  test('two honest bidders trading bids are noted but left alone, however often it happens', async () => {
    const { db } = database;
    await duel(alice, bob, 12);
    await runRiskScan(db);

    expect(await signals()).toMatchObject([
      {
        type: 'SUSPICIOUS_BIDDING_PATTERN',
        severity: 'LOW',
        details: { bids: 12, pairBids: 12, share: 1, turns: 11 },
        userIds: [alice.id, bob.id].sort(),
      },
    ]);
    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 10, reason: null });

    // The same two meet again on three more auctions.
    for (let i = 0; i < 3; i += 1) {
      const other = await makeAuction(db, await makeCar(db, await makeUser(db)), { startPrice: 1000 });
      await duel(alice, bob, 10, other);
    }
    await runRiskScan(db);
    expect(await signals()).toHaveLength(4);
    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 10, reason: null });
    expect((await bid(alice, 5000)).ok).toBe(true);
  });

  test('a short exchange is not a pattern', async () => {
    await duel(alice, bob, 9);
    await runRiskScan(database.db);
    expect(await signals()).toEqual([]);
  });
});

describe('a bidder who only ever bids on one seller’s cars', () => {
  async function auctionsOf(owner: User, count: number): Promise<Auction[]> {
    const made: Auction[] = [];
    for (let i = 0; i < count; i += 1) {
      made.push(await makeAuction(database.db, await makeCar(database.db, owner), { startPrice: 1000 }));
    }
    return made;
  }

  test('five auctions, none won: reported once for the pair, not once per auction', async () => {
    const { db } = database;
    for (const lot of [auction, ...(await auctionsOf(seller, 4))]) {
      await bid(alice, 1100, {}, lot);
      await bid(bob, 1200, {}, lot);
    }
    await bid(bob, 1100, {}, (await auctionsOf(await makeUser(db), 1))[0]);
    await runRiskScan(db);

    const found = await signals();
    // Alice bid on nothing else. Bob bid on another seller's car as well: 5 of 6 is still over the line.
    expect(found.map((signal) => [signal.type, signal.severity, signal.userIds])).toEqual(
      expect.arrayContaining([
        ['SHILL_BIDDING_RISK', 'MEDIUM', [seller.id, alice.id].sort()],
        ['SHILL_BIDDING_RISK', 'MEDIUM', [seller.id, bob.id].sort()],
      ])
    );
    expect(found).toHaveLength(2);
    expect(found[0]!.details).toMatchObject({ auctionsWithSeller: 5, winsWithSeller: 0 });
    // On its own this restricts nobody.
    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 20, reason: null });
  });

  test('a customer who bought from that seller before is not a shill', async () => {
    const { db } = database;
    const lots = [auction, ...(await auctionsOf(seller, 5))];
    for (const lot of lots) await bid(alice, 1100, {}, lot);
    // Alice won the first one.
    await db
      .update(auctions)
      .set({ startsAt: new Date(Date.now() - 20_000), endsAt: new Date(Date.now() - 10) })
      .where(eq(auctions.id, auction.id));
    expect(await closeDueAuctions(db)).toEqual([auction.id]);
    await runRiskScan(db);
    expect(await signals()).toEqual([]);
  });

  test('with the seller’s address as well, the two kinds of evidence together limit the account', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { ip: HOME });
    for (const lot of [auction, ...(await auctionsOf(seller, 4))]) await bid(alice, 1100, { ip: HOME }, lot);
    await runRiskScan(db);

    const kinds = (await signals()).map((signal) => `${signal.type}:${signal.severity}`);
    expect(new Set(kinds)).toEqual(new Set(['SHILL_BIDDING_RISK:MEDIUM', 'SELLER_BIDDER_LINK:MEDIUM']));
    // 20 for the profile + 20 for the address (counted once, although it shows on five auctions).
    expect(await standing(alice)).toEqual({ status: 'LIMITED', score: 40, reason: ENGINE_REASON });
    expect(await standing(seller)).toEqual({ status: 'LIMITED', score: 40, reason: ENGINE_REASON });
  });
});

describe('several accounts on one device', () => {
  test('reported at three; a fourth joins the same signal; once dismissed it stays dismissed', async () => {
    const { db } = database;
    await signInFrom(alice, HOME, ALICE_PHONE);
    await signInFrom(bob, OFFICE, ALICE_PHONE);
    await runRiskScan(db);
    expect(await signals()).toEqual([]);

    await signInFrom(seller, ELSEWHERE, ALICE_PHONE);
    await runRiskScan(db);
    let found = await signals();
    expect(found).toMatchObject([
      {
        type: 'MANY_ACCOUNTS_ONE_DEVICE',
        severity: 'MEDIUM',
        auctionId: null,
        details: { deviceId: ALICE_PHONE, accounts: 3 },
        userIds: [alice.id, bob.id, seller.id].sort(),
      },
    ]);
    expect((await standing(alice)).score).toBe(20);

    const fourth = await makeAccount(db);
    await signInFrom(fourth, HOME, ALICE_PHONE);
    await runRiskScan(db);
    found = await signals();
    expect(found).toHaveLength(1);
    expect(found[0]!.userIds).toContain(fourth.id);
    expect((await account(fourth)).riskScore).toBe(20);

    await db.update(fraudSignals).set({ status: 'DISMISSED' }).where(eq(fraudSignals.id, found[0]!.id));
    const fifth = await makeAccount(db);
    await signInFrom(fifth, HOME, ALICE_PHONE);
    await runRiskScan(db);
    found = await signals();
    expect(found).toHaveLength(1);
    expect(found[0]!.userIds).not.toContain(fifth.id);
  });
});

describe('two accounts that say they are the same firm or the same person', () => {
  const dealer = (user: User, businessNumber: string, licenceNumber: string) =>
    database.db
      .insert(dealerProfiles)
      .values({ userId: user.id, businessName: 'Motors', businessNumber, licenceNumber });
  const document = (user: User, contentHash: string | null, attached = true) =>
    database.db.insert(uploads).values({
      ownerUserId: user.id,
      purpose: 'verification_document',
      key: `private/verification/${user.id}-${contentHash ?? 'none'}-${attached}.pdf`,
      contentType: 'application/pdf',
      sizeBytes: 1,
      contentHash,
      attachedAt: attached ? new Date() : null,
    });

  test('a bidder who gave the seller’s business number is caught, however the number was typed', async () => {
    const { db } = database;
    await dealer(seller, '51-234567/8', 'L-99001');
    // Alice only asked to be a dealer; nobody approved it. The number is on file all the same.
    await db.insert(verificationRequests).values({
      userId: alice.id,
      kind: 'dealer',
      details: { businessName: 'Other Name', businessNumber: '512345678', licenceNumber: 'zz-777' },
      documents: [],
    });
    expect((await bid(alice, 1100)).ok).toBe(true);
    expect((await bid(bob, 1200)).ok).toBe(true);

    await runRiskScan(db);

    const found = await signals();
    expect(found.filter((signal) => signal.type === 'SELLER_BIDDER_LINK')).toMatchObject([
      {
        severity: 'CRITICAL',
        auctionId: auction.id,
        details: { shared: ['business'] },
        userIds: [seller.id, alice.id].sort(),
      },
    ]);
    expect(found.filter((signal) => signal.type === 'SHARED_IDENTITY')).toMatchObject([
      { severity: 'MEDIUM', auctionId: null, details: { shared: 'business', accounts: 2 } },
    ]);
    // As with a shared device: the auction waits for an administrator, and Bob is left alone.
    const [held] = await db.select().from(auctions).where(eq(auctions.id, auction.id));
    expect(held).toMatchObject({ isSuspended: true, suspensionReason: 'RISK_HOLD' });
    expect((await standing(bob)).status).toBe('ACTIVE');
  });

  test('the same identity document sent in from two accounts links them, on an auction and off it', async () => {
    const { db } = database;
    // The two bid against each other on one car, and both proved who they are with one paper.
    expect((await bid(alice, 1100)).ok).toBe(true);
    expect((await bid(bob, 1200)).ok).toBe(true);
    await document(alice, 'a'.repeat(64));
    await document(bob, 'a'.repeat(64));

    await runRiskScan(db);

    const found = await signals();
    expect(found.filter((signal) => signal.type === 'LINKED_BIDDERS')).toMatchObject([
      { severity: 'HIGH', auctionId: auction.id, details: { shared: ['document'] } },
    ]);
    expect(found.filter((signal) => signal.type === 'SHARED_IDENTITY')).toMatchObject([
      {
        severity: 'HIGH',
        auctionId: null,
        details: { shared: 'document', accounts: 2 },
        userIds: [alice.id, bob.id].sort(),
      },
    ]);
    // One person with two accounts: neither bids again until an administrator has looked.
    expect((await standing(alice)).status).not.toBe('ACTIVE');
    expect((await bid(alice, 5000)).ok).toBe(false);
    // The seller had nothing to do with it.
    expect((await standing(seller)).status).toBe('ACTIVE');
  });

  test('different papers, a file never attached and numbers too short to mean anything link nobody', async () => {
    const { db } = database;
    await document(alice, 'a'.repeat(64));
    await document(bob, 'b'.repeat(64));
    await document(seller, 'c'.repeat(64), false);
    await document(bob, 'c'.repeat(64), false);
    await dealer(alice, '1234', '0000');
    await dealer(bob, '12-34', '00/00');
    await recordIdentityTraces(db);
    expect(await linksAmong(db, [seller.id, alice.id, bob.id])).toEqual([]);
    await runRiskScan(db);
    expect(await signals()).toEqual([]);
  });

  test('a value still on file is seen again at each scan, so it does not age out while it is there', async () => {
    const { db } = database;
    await dealer(seller, '512345678', 'L-99001');
    const longAgo = new Date(Date.now() - TRACE_RETENTION_MS - 1000);
    await recordIdentityTraces(db, longAgo);
    await recordIdentityTraces(db);
    await deleteOldTraces(db);
    const kept = await db.select().from(accountTraces).where(eq(accountTraces.userId, seller.id));
    expect(kept.map((trace) => `${trace.kind}:${trace.value}`).sort()).toEqual([
      'business:licence:L99001',
      'business:number:512345678',
    ]);
  });

  test('the fingerprint is taken when an identity document is stored, and only then', async () => {
    const { db } = database;
    const ctx = { db, storage: createMemoryStorage(), baseUrl: 'http://media.test', secret: 'x'.repeat(32) };
    const paper = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const first = await saveUpload(ctx, alice, 'verification_document', paper);
    const second = await saveUpload(ctx, bob, 'verification_document', paper);
    const other = await saveUpload(ctx, bob, 'verification_document', Buffer.concat([paper, Buffer.from('x')]));
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.contentHash).toBe(first.contentHash);
    expect(other.contentHash).not.toBe(first.contentHash);
    expect((await saveUpload(ctx, bob, 'deal_document', paper)).contentHash).toBeNull();
  });
});

describe('how the engine runs', () => {
  test('an auction is looked at when it has new bids and again when it closes, and not otherwise', async () => {
    const { db } = database;
    expect(await dueAuctions(db)).toEqual([]);
    await bid(alice, 1100);
    expect(await dueAuctions(db)).toEqual([auction.id]);
    await runRiskScan(db);
    expect(await dueAuctions(db)).toEqual([]);

    await bid(bob, 1200);
    expect(await dueAuctions(db)).toEqual([auction.id]);
    await runRiskScan(db);
    expect(await dueAuctions(db)).toEqual([]);

    await db
      .update(auctions)
      .set({ startsAt: new Date(Date.now() - 20_000), endsAt: new Date(Date.now() - 10) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(db);
    expect(await dueAuctions(db)).toEqual([auction.id]);
    await runRiskScan(db);
    expect(await dueAuctions(db)).toEqual([]);
  });

  test('looking twice, or from two instances at once, records a finding once', async () => {
    const { db } = database;
    await recordTraces(db, seller.id, { deviceId: SELLER_PC });
    await bid(alice, 1100, { deviceId: SELLER_PC });
    await Promise.all([analyzeAuction(db, auction.id), analyzeAuction(db, auction.id), analyzeAuction(db, auction.id)]);
    await runRiskScan(db);
    expect(await signals()).toHaveLength(1);
    expect(await db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'risk_status_changed'))).toHaveLength(
      2
    );
  });

  test('it does not write to the auction, so a watching bidder’s notifications do not move', async () => {
    const { db } = database;
    await bid(alice, 1100);
    const [before] = await db.select().from(auctions).where(eq(auctions.id, auction.id));
    await runRiskScan(db);
    const [after] = await db.select().from(auctions).where(eq(auctions.id, auction.id));
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  test('administrators are never scored, and accounts an administrator froze are left as they are', async () => {
    const { db } = database;
    await db.update(users).set({ status: 'SUSPENDED', statusReason: 'Chargeback' }).where(eq(users.id, bob.id));
    for (const person of [seller, alice, bob, admin]) await recordTraces(db, person.id, { deviceId: SELLER_PC });
    await bid(alice, 1100, { deviceId: SELLER_PC });
    await runRiskScan(db);

    expect(await standing(admin)).toEqual({ status: 'ACTIVE', score: 0, reason: null });
    expect(await standing(bob)).toMatchObject({ status: 'SUSPENDED', reason: 'Chargeback' });
    expect((await standing(alice)).status).toBe('UNDER_REVIEW');
  });

  test('where an account signs in from is remembered, and forgotten after the retention period', async () => {
    const { db } = database;
    await signInFrom(alice, HOME, ALICE_PHONE);
    await signInFrom(alice, HOME, ALICE_PHONE);
    // A device id that is not in the expected form is ignored, not stored.
    await signInFrom(alice, OFFICE, '<script>');
    const traces = await db.select().from(accountTraces).where(eq(accountTraces.userId, alice.id));
    expect(traces.map((trace) => [trace.kind, trace.value]).sort()).toEqual([
      ['device', ALICE_PHONE],
      ['ip', OFFICE],
      ['ip', HOME],
    ]);

    await db
      .update(accountTraces)
      .set({ lastSeenAt: new Date(Date.now() - TRACE_RETENTION_MS - 60_000) })
      .where(and(eq(accountTraces.userId, alice.id), eq(accountTraces.value, HOME)));
    await deleteOldTraces(db);
    const left = await db.select().from(accountTraces).where(eq(accountTraces.userId, alice.id));
    expect(left.map((trace) => trace.value).sort()).toEqual([ALICE_PHONE, OFFICE].sort());
  });
});

describe('administrators and the review queue', () => {
  /** The seller-with-two-accounts case plus a harmless bidding contest, both already found. */
  async function flagged() {
    const { db } = database;
    await recordTraces(db, seller.id, { ip: HOME, deviceId: SELLER_PC });
    await bid(alice, 1100, { ip: ELSEWHERE, deviceId: SELLER_PC });
    const other = await makeAuction(db, await makeCar(db, await makeUser(db)), { startPrice: 1000 });
    const [carol, dave] = await Promise.all([makeAccount(db), makeAccount(db)]);
    await duel(carol, dave, 10, other);
    await runRiskScan(db);
    return { other, carol, dave, asAdmin: await signIn(h, admin) };
  }

  test('only administrators see it', async () => {
    await flagged();
    expect((await h.client().get('/api/admin/fraud/signals')).statusCode).toBe(401);
    const asAlice = await signIn(h, bob);
    expect((await asAlice.get('/api/admin/fraud/signals')).statusCode).toBe(403);
    expect((await asAlice.get(`/api/admin/fraud/users/${alice.id}`)).statusCode).toBe(403);
    expect((await asAlice.post(`/api/admin/fraud/users/${alice.id}/status`, { action: 'MARK_SAFE' })).statusCode).toBe(
      403
    );
    const [signal] = await signals();
    expect(
      (await asAlice.post(`/api/admin/fraud/signals/${signal!.id}/resolve`, { decision: 'DISMISSED' })).statusCode
    ).toBe(403);
  });

  test('the queue lists open signals, the most serious first, with who and which auction', async () => {
    const { asAdmin, other } = await flagged();
    const res = await asAdmin.get('/api/admin/fraud/signals');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 2, open: { CRITICAL: 1, LOW: 1 } });
    expect(body.items.map((item: { type: string }) => item.type)).toEqual([
      'SELLER_BIDDER_LINK',
      'SUSPICIOUS_BIDDING_PATTERN',
    ]);
    const [first, second] = body.items;
    expect(first).toMatchObject({
      severity: 'CRITICAL',
      status: 'OPEN',
      details: { shared: ['device'] },
      // The engine stopped the auction when it found this.
      auction: { id: auction.id, status: 'paused', title: '2020 Toyota Corolla' },
    });
    expect(first.users.map((user: { id: string }) => user.id).sort()).toEqual([seller.id, alice.id].sort());
    expect(first.users.find((user: { id: string }) => user.id === seller.id)).toMatchObject({
      email: seller.email,
      status: 'UNDER_REVIEW',
      riskScore: 80,
      isSeller: true,
    });
    expect(first.users.find((user: { id: string }) => user.id === alice.id)).toMatchObject({ isSeller: false });
    expect(second.auction.id).toBe(other.id);

    expect((await asAdmin.get('/api/admin/fraud/signals?status=DISMISSED')).json().total).toBe(0);
    const firstPage = (await asAdmin.get('/api/admin/fraud/signals?status=ALL&limit=1')).json();
    expect(firstPage.total).toBe(2);
    expect(firstPage.items).toHaveLength(1);
    // An unknown filter falls back to the open ones.
    expect((await asAdmin.get('/api/admin/fraud/signals?status=nonsense')).json().total).toBe(2);
  });

  test('dismissing a signal lifts what the engine did because of it; the decision is recorded', async () => {
    const { db } = database;
    const { asAdmin } = await flagged();
    const signal = (await signals()).find((item) => item.type === 'SELLER_BIDDER_LINK')!;

    const res = await asAdmin.post(`/api/admin/fraud/signals/${signal.id}/resolve`, {
      decision: 'DISMISSED',
      note: 'Father and son, checked by phone',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().signal).toMatchObject({
      status: 'DISMISSED',
      resolutionNote: 'Father and son, checked by phone',
    });

    expect(await standing(alice)).toEqual({ status: 'ACTIVE', score: 0, reason: null });
    expect(await standing(seller)).toEqual({ status: 'ACTIVE', score: 0, reason: null });
    expect((await bid(bob, 1200)).ok).toBe(true);
    expect((await bid(alice, 1300, { deviceId: SELLER_PC })).ok).toBe(true);
    // The same finding is not raised again by the next look at the auction.
    await runRiskScan(db);
    expect((await signals()).filter((item) => item.status === 'OPEN').map((item) => item.type)).toEqual([
      'SUSPICIOUS_BIDDING_PATTERN',
    ]);
    expect((await standing(alice)).status).toBe('ACTIVE');

    const [stored] = await db.select().from(fraudSignals).where(eq(fraudSignals.id, signal.id));
    expect(stored).toMatchObject({ resolvedBy: admin.id });
    expect(stored!.resolvedAt).toBeInstanceOf(Date);
    const [logged] = await db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'fraud_signal_dismissed'));
    expect(logged).toMatchObject({
      actorId: admin.id,
      targetType: 'FraudSignal',
      targetId: signal.id,
      metadata: { type: 'SELLER_BIDDER_LINK', note: 'Father and son, checked by phone' },
    });
  });

  test('confirming keeps the accounts held; reopening puts the signal back in the queue', async () => {
    const { asAdmin } = await flagged();
    const signal = (await signals()).find((item) => item.type === 'SELLER_BIDDER_LINK')!;
    const url = `/api/admin/fraud/signals/${signal.id}/resolve`;

    expect((await asAdmin.post(url, { decision: 'CONFIRMED' })).json().signal.status).toBe('CONFIRMED');
    expect(await standing(alice)).toEqual({ status: 'UNDER_REVIEW', score: 80, reason: ENGINE_REASON });
    expect((await asAdmin.get('/api/admin/fraud/signals')).json().total).toBe(1);

    expect((await asAdmin.post(url, { decision: 'OPEN' })).json().signal).toMatchObject({
      status: 'OPEN',
      resolvedAt: null,
      resolutionNote: null,
    });
    expect((await asAdmin.get('/api/admin/fraud/signals')).json().total).toBe(2);

    expect((await asAdmin.post(url, { decision: 'MAYBE' })).statusCode).toBe(400);
    expect((await asAdmin.post(url, { decision: 'DISMISSED', note: 'x'.repeat(1001) })).statusCode).toBe(400);
    expect(
      (
        await asAdmin.post('/api/admin/fraud/signals/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4/resolve', {
          decision: 'DISMISSED',
        })
      ).statusCode
    ).toBe(404);
  });

  test('a closer look at one account: its signals, what it did, and who else uses its device or address', async () => {
    const { db } = database;
    const { asAdmin } = await flagged();
    await recordTraces(db, bob.id, { ip: ELSEWHERE });

    const res = await asAdmin.get(`/api/admin/fraud/users/${alice.id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user).toMatchObject({
      id: alice.id,
      email: alice.email,
      status: 'UNDER_REVIEW',
      statusReason: ENGINE_REASON,
      riskScore: 80,
    });
    expect(body.user).not.toHaveProperty('passwordHash');
    expect(body.activity).toEqual({ auctionsBidOn: 1, bids: 1, auctionsWon: 0, auctionsListed: 0 });
    expect(body.signals).toMatchObject([{ type: 'SELLER_BIDDER_LINK', auction: { id: auction.id } }]);
    expect(
      body.linked.map((link: { user: { id: string }; kind: string; value: string }) => [
        link.user.id,
        link.kind,
        link.value,
      ])
    ).toEqual([
      // The stronger kind of link first.
      [seller.id, 'device', SELLER_PC],
      [bob.id, 'ip', ELSEWHERE],
    ]);
    expect(body.traces.map((trace: { kind: string; value: string }) => [trace.kind, trace.value]).sort()).toEqual([
      ['device', SELLER_PC],
      ['ip', ELSEWHERE],
    ]);

    expect((await asAdmin.get('/api/admin/fraud/users/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4')).statusCode).toBe(404);
    expect((await asAdmin.get('/api/admin/fraud/users/not-an-id')).statusCode).toBe(400);
  });

  test('marking an account safe dismisses its open signals and frees everyone they held', async () => {
    const { db } = database;
    const { asAdmin } = await flagged();
    const res = await asAdmin.post(`/api/admin/fraud/users/${alice.id}/status`, {
      action: 'MARK_SAFE',
      note: 'Verified',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ id: alice.id, status: 'ACTIVE', riskScore: 0, statusReason: null });

    // The seller was held by the same signal and by nothing else.
    expect(await standing(seller)).toEqual({ status: 'ACTIVE', score: 0, reason: null });
    const all = await signals();
    expect(all.find((item) => item.type === 'SELLER_BIDDER_LINK')).toMatchObject({
      status: 'DISMISSED',
      resolvedBy: admin.id,
      resolutionNote: 'Verified',
    });
    // Signals about other people are not touched.
    expect(all.find((item) => item.type === 'SUSPICIOUS_BIDDING_PATTERN')!.status).toBe('OPEN');
    const [logged] = await db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'fraud_user_mark_safe'));
    expect(logged).toMatchObject({
      actorId: admin.id,
      targetId: alice.id,
      metadata: { from: 'UNDER_REVIEW', note: 'Verified' },
    });
  });

  test('an administrator’s own restriction is not undone by the engine', async () => {
    const { db } = database;
    const asAdmin = await signIn(h, admin);
    const res = await asAdmin.post(`/api/admin/fraud/users/${bob.id}/status`, {
      action: 'LIMIT',
      note: 'Asked for ID',
    });
    expect(res.json().user).toMatchObject({ status: 'LIMITED', statusReason: 'Asked for ID' });
    expect((await bid(bob, 1100)).ok).toBe(false);

    await bid(alice, 1100);
    await runRiskScan(db);
    expect(await standing(bob)).toEqual({ status: 'LIMITED', score: 0, reason: 'Asked for ID' });

    for (const [action, status] of [
      ['UNDER_REVIEW', 'UNDER_REVIEW'],
      ['SUSPEND', 'SUSPENDED'],
    ] as const) {
      expect((await asAdmin.post(`/api/admin/fraud/users/${bob.id}/status`, { action })).json().user.status).toBe(
        status
      );
    }
    expect((await standing(bob)).reason).toBe('Set by an administrator');
  });

  test('banning signs the account out everywhere', async () => {
    const { db } = database;
    const asBob = await signIn(h, bob);
    await signIn(h, bob);
    expect(await db.select().from(sessions).where(eq(sessions.userId, bob.id))).toHaveLength(2);

    const asAdmin = await signIn(h, admin);
    expect(
      (await asAdmin.post(`/api/admin/fraud/users/${bob.id}/status`, { action: 'BAN', note: 'Shill ring' })).statusCode
    ).toBe(200);
    expect(await db.select().from(sessions).where(eq(sessions.userId, bob.id))).toHaveLength(0);
    expect((await asBob.get('/api/auth/me')).json().user).toBeNull();
    expect((await h.client().post('/api/auth/login', { email: bob.email, password: PASSWORD })).statusCode).toBe(403);
  });

  test('administrators cannot be restricted here, nor can one act on themselves', async () => {
    const { db } = database;
    const asAdmin = await signIn(h, admin);
    const colleague = await makeAccount(db, { role: 'admin' });
    const url = (id: string) => `/api/admin/fraud/users/${id}/status`;

    expect((await asAdmin.post(url(colleague.id), { action: 'BAN' })).json().code).toBe('FORBIDDEN');
    expect((await asAdmin.post(url(admin.id), { action: 'MARK_SAFE' })).json().code).toBe('CANNOT_CHANGE_SELF');
    expect((await asAdmin.post(url(bob.id), { action: 'PROMOTE' })).statusCode).toBe(400);
    expect((await asAdmin.post(url('2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4'), { action: 'BAN' })).statusCode).toBe(404);
    expect((await account(colleague)).status).toBe('ACTIVE');
    expect(
      await db
        .select()
        .from(adminAuditLog)
        .where(inArray(adminAuditLog.action, ['fraud_user_ban']))
    ).toEqual([]);
  });
});

describe('a bid far above the price', () => {
  let expensive: Auction;
  let asAlice: Client;
  beforeEach(async () => {
    expensive = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 50_000 });
    asAlice = await signIn(h, alice);
  });

  test('is not placed until the bidder confirms it', async () => {
    const { db } = database;
    // Meant 55,000; typed a zero too many.
    const slip = await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 550_000 });
    expect(slip.statusCode).toBe(409);
    expect(slip.json()).toMatchObject({ code: 'LARGE_BID_UNCONFIRMED' });
    const [stored] = await db.select().from(auctions).where(eq(auctions.id, expensive.id));
    expect(stored).toMatchObject({ bidsCount: 0, currentPriceAgorot: null });
    // The attempt is on record like any other refusal.
    const [attempt] = await db.select().from(bidEvents).where(eq(bidEvents.auctionId, expensive.id));
    expect(attempt).toMatchObject({ outcome: 'rejected', reason: 'LARGE_BID_UNCONFIRMED', userId: alice.id });

    const confirmed = await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 550_000, confirmLarge: true });
    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json().auction.currentPrice).toBe(550_000);
  });

  test('applies to an automatic maximum as well, also when the leader raises theirs', async () => {
    expect(
      (await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 51_000, maxAmount: 600_000 })).json().code
    ).toBe('LARGE_BID_UNCONFIRMED');
    expect(
      (await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 51_000, maxAmount: 60_000 })).statusCode
    ).toBe(201);
    // Alice leads and moves her maximum.
    expect((await asAlice.post('/api/bids', { auctionId: expensive.id, maxAmount: 600_000 })).json().code).toBe(
      'LARGE_BID_UNCONFIRMED'
    );
    const raised = await asAlice.post('/api/bids', { auctionId: expensive.id, maxAmount: 600_000, confirmLarge: true });
    expect(raised.statusCode).toBe(200);
    expect(raised.json().maxAmount).toBe(600_000);
  });

  test('an ordinary strong bid goes straight through', async () => {
    expect((await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 150_000 })).statusCode).toBe(201);
    // On a cheap lot even many times the price is little money.
    expect((await asAlice.post('/api/bids', { auctionId: auction.id, amount: 9_000 })).statusCode).toBe(201);
    expect(
      (await asAlice.post('/api/bids', { auctionId: expensive.id, amount: 'lots', confirmLarge: 'yes' })).statusCode
    ).toBe(400);
  });
});
