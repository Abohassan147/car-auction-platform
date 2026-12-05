/**
 * The bidding path against a real PostgreSQL. Covers what server/test/placeBid.test.js
 * covered for the old server (eligibility, minimum increment, self-outbidding,
 * anti-sniping) plus what is new: one transaction for price and bid, idempotent
 * retries, the audit trail and the realtime outbox.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ANTI_SNIPING_EXTENSION_MS, MAX_ANTI_SNIPING_EXTENSIONS, MAX_BID_AMOUNT, minimumNextBid } from '@shared';
import type { Database } from '../src/db/client.ts';
import { auctions, bidEvents, bids, outbox, systemConfig } from '../src/db/schema.ts';
import type { Car, User } from '../src/db/schema.ts';
import { placeBid, type PlaceBidResult } from '../src/modules/bids/placeBid.ts';
import {
  getAuction,
  makeAuction,
  makeCar,
  makeUser,
  openTestDatabase,
  recordBid,
  resetDatabase,
} from './support/db.ts';

let database: Database;
let seller: User;
let alice: User;
let bob: User;
let admin: User;
let car: Car;

beforeAll(() => {
  database = openTestDatabase();
});
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob, admin] = await Promise.all([
    makeUser(db),
    makeUser(db),
    makeUser(db),
    makeUser(db, { role: 'admin' }),
  ]);
  car = await makeCar(db, seller);
});

const bid = (user: User, auctionId: string, amount: number, extra: { idempotencyKey?: string; now?: Date } = {}) =>
  placeBid(database.db, { auctionId, userId: user.id, amount, ...extra });

function expectRejected(result: PlaceBidResult, status: number, code: string) {
  expect(result).toMatchObject({ ok: false, status, code });
}

describe('eligibility', () => {
  test('refuses the seller and administrators', async () => {
    const auction = await makeAuction(database.db, car);
    expectRejected(await bid(seller, auction.id, 1100), 403, 'SELLER_CANNOT_BID');
    expectRejected(await bid(admin, auction.id, 1100), 403, 'ADMIN_CANNOT_BID');
  });

  test('refuses accounts that are restricted or not fully verified', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    for (const status of ['LIMITED', 'UNDER_REVIEW', 'SUSPENDED', 'BANNED'] as const) {
      const user = await makeUser(db, { status });
      expectRejected(await bid(user, auction.id, 1100), 403, 'ACCOUNT_RESTRICTED');
    }
    const noPhone = await makeUser(db, { isPhoneVerified: false });
    expectRejected(await bid(noPhone, auction.id, 1100), 403, 'ACCOUNT_NOT_VERIFIED');
    const noEmail = await makeUser(db, { isEmailVerified: false });
    expectRejected(await bid(noEmail, auction.id, 1100), 403, 'ACCOUNT_NOT_VERIFIED');
  });

  test('refuses a paused marketplace, a suspended auction and a cancelled auction', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);

    await db.update(systemConfig).set({ auctionsPaused: true });
    expectRejected(await bid(alice, auction.id, 1100), 503, 'MARKETPLACE_PAUSED');
    await db.update(systemConfig).set({ auctionsPaused: false });

    await db.update(auctions).set({ isSuspended: true }).where(eq(auctions.id, auction.id));
    expectRejected(await bid(alice, auction.id, 1100), 403, 'AUCTION_SUSPENDED');

    await db.update(auctions).set({ isSuspended: false, status: 'cancelled' }).where(eq(auctions.id, auction.id));
    expectRejected(await bid(alice, auction.id, 1100), 400, 'AUCTION_NOT_AVAILABLE');
  });

  test('refuses unknown and malformed ids without a database error', async () => {
    const auction = await makeAuction(database.db, car);
    expectRejected(await bid(alice, '00000000-0000-4000-8000-000000000000', 1100), 404, 'AUCTION_NOT_FOUND');
    expectRejected(await bid(alice, 'not-a-uuid', 1100), 404, 'AUCTION_NOT_FOUND');
    expectRejected(
      await placeBid(database.db, { auctionId: auction.id, userId: 'nobody', amount: 1100 }),
      401,
      'UNAUTHORIZED'
    );
    expectRejected(
      await placeBid(database.db, {
        auctionId: auction.id,
        userId: '00000000-0000-4000-8000-000000000000',
        amount: 1100,
      }),
      401,
      'UNAUTHORIZED'
    );
  });

  test('a bid after the end time is refused and closes the auction for the top bidder', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: new Date(Date.now() - 1000) });
    await recordBid(db, auction, bob, 1200);

    expectRejected(await bid(alice, auction.id, 1300), 400, 'AUCTION_ENDED');

    const stored = await getAuction(db, auction.id);
    expect(stored.status).toBe('sold');
    expect(stored.winnerUserId).toBe(bob.id);
    expect(stored.dealStatus).toBe('pending');
  });

  test('an upcoming auction whose start passed goes live on the first bid', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { status: 'upcoming' });
    expect((await bid(alice, auction.id, 1020)).ok).toBe(true);
    expect((await getAuction(db, auction.id)).status).toBe('live');
  });

  test('an auction that has not started is refused', async () => {
    const auction = await makeAuction(database.db, car, {
      status: 'upcoming',
      startsAt: new Date(Date.now() + 60_000),
    });
    expectRejected(await bid(alice, auction.id, 1100), 400, 'AUCTION_NOT_LIVE');
  });
});

describe('amount rules', () => {
  test('the first bid must beat the start price by the minimum increment', async () => {
    const auction = await makeAuction(database.db, car, { startPrice: 1000 });
    const minimum = minimumNextBid(1000);
    expect(minimum).toBe(1020);

    const low = await bid(alice, auction.id, minimum - 1);
    expectRejected(low, 400, 'BID_TOO_LOW');
    expect(low).toMatchObject({ minimumBid: minimum });

    const accepted = await bid(alice, auction.id, minimum);
    expect(accepted).toMatchObject({ ok: true, replayed: false, extended: false });
    if (!accepted.ok) return;
    expect(accepted.auction).toMatchObject({ currentPrice: 1020, bidsCount: 1 });
    expect(accepted.bid.amountAgorot).toBe(102_000);
  });

  test('each later bid must beat the current price by the minimum increment', async () => {
    const auction = await makeAuction(database.db, car);
    expect((await bid(alice, auction.id, 2000)).ok).toBe(true);
    expectRejected(await bid(bob, auction.id, 2039), 400, 'BID_TOO_LOW');
    expect((await bid(bob, auction.id, 2040)).ok).toBe(true);
  });

  test('refuses fractional, non-positive and absurdly large amounts', async () => {
    const auction = await makeAuction(database.db, car);
    expectRejected(await bid(alice, auction.id, 1100.5), 400, 'INVALID_AMOUNT');
    expectRejected(await bid(alice, auction.id, 0), 400, 'INVALID_AMOUNT');
    expectRejected(await bid(alice, auction.id, -500), 400, 'INVALID_AMOUNT');
    expectRejected(await bid(alice, auction.id, Number.NaN), 400, 'INVALID_AMOUNT');
    expectRejected(await bid(alice, auction.id, MAX_BID_AMOUNT + 1), 400, 'BID_TOO_HIGH');
  });

  test('the current leader cannot outbid themselves', async () => {
    const auction = await makeAuction(database.db, car);
    expect((await bid(alice, auction.id, 1100)).ok).toBe(true);
    expectRejected(await bid(alice, auction.id, 1200), 400, 'ALREADY_HIGHEST_BIDDER');
    expect((await bid(bob, auction.id, 1200)).ok).toBe(true);
    expect((await bid(alice, auction.id, 1300)).ok).toBe(true);
  });
});

describe('anti-sniping', () => {
  test('a bid in the final window extends the end time; an earlier bid does not', async () => {
    const { db } = database;
    const endsAt = new Date(Date.now() + 60_000);
    const auction = await makeAuction(db, car, { endsAt });

    const result = await bid(alice, auction.id, 1100);
    expect(result).toMatchObject({ ok: true, extended: true });
    const stored = await getAuction(db, auction.id);
    expect(stored.endsAt.getTime()).toBe(endsAt.getTime() + ANTI_SNIPING_EXTENSION_MS);
    expect(stored.antiSnipingExtensions).toBe(1);
    expect(stored.antiSnipingLastTriggeredAt).not.toBeNull();

    // Now more than five minutes remain, so the next bid leaves the end time alone.
    expect(await bid(bob, auction.id, 1200)).toMatchObject({ ok: true, extended: false });
    expect((await getAuction(db, auction.id)).endsAt.getTime()).toBe(stored.endsAt.getTime());
  });

  test('a refused bid in the final window does not extend', async () => {
    const { db } = database;
    const endsAt = new Date(Date.now() + 60_000);
    const auction = await makeAuction(db, car, { endsAt });
    expectRejected(await bid(alice, auction.id, 1001), 400, 'BID_TOO_LOW');
    const stored = await getAuction(db, auction.id);
    expect(stored.endsAt.getTime()).toBe(endsAt.getTime());
    expect(stored.antiSnipingExtensions).toBe(0);
  });

  test('extensions stop at the ceiling', async () => {
    const { db } = database;
    const endsAt = new Date(Date.now() + 60_000);
    const auction = await makeAuction(db, car, {
      endsAt,
      antiSnipingExtensions: MAX_ANTI_SNIPING_EXTENSIONS,
    });
    expect(await bid(alice, auction.id, 1100)).toMatchObject({ ok: true, extended: false });
    expect((await getAuction(db, auction.id)).endsAt.getTime()).toBe(endsAt.getTime());
  });
});

describe('idempotency', () => {
  test('a retry with the same key returns the original bid and places nothing new', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    const first = await bid(alice, auction.id, 1100, { idempotencyKey: 'key-1' });
    const retry = await bid(alice, auction.id, 1100, { idempotencyKey: 'key-1' });

    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(retry).toMatchObject({ ok: true, replayed: true });
    if (!first.ok || !retry.ok) return;
    expect(retry.bid.id).toBe(first.bid.id);
    expect(await db.select().from(bids)).toHaveLength(1);
    expect((await getAuction(db, auction.id)).bidsCount).toBe(1);
  });

  test('two copies of the same request sent at once place one bid', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => bid(alice, auction.id, 1100, { idempotencyKey: 'double-click' }))
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await db.select().from(bids)).toHaveLength(1);
  });

  test('reusing a key for a different bid is refused', async () => {
    const auction = await makeAuction(database.db, car);
    expect((await bid(alice, auction.id, 1100, { idempotencyKey: 'key-1' })).ok).toBe(true);
    expect((await bid(bob, auction.id, 1200)).ok).toBe(true);
    expectRejected(await bid(alice, auction.id, 1300, { idempotencyKey: 'key-1' }), 400, 'INVALID_AMOUNT');
  });
});

describe('records', () => {
  test('an accepted bid writes the bid, the audit row and the realtime event together', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    await bid(bob, auction.id, 1100);
    const result = await placeBid(db, {
      auctionId: auction.id,
      userId: alice.id,
      amount: 1200,
      ip: '203.0.113.7',
      userAgent: 'vitest',
      deviceId: 'device-1',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const events = await db.select().from(bidEvents).where(eq(bidEvents.userId, alice.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      auctionId: auction.id,
      bidId: result.bid.id,
      amountAgorot: 120_000,
      outcome: 'accepted',
      reason: null,
      ip: '203.0.113.7',
      userAgent: 'vitest',
      deviceId: 'device-1',
    });

    const published = await db.select().from(outbox).where(eq(outbox.topic, 'bid.placed'));
    expect(published).toHaveLength(2);
    expect(published[1]!.payload).toMatchObject({
      auctionId: auction.id,
      bidId: result.bid.id,
      bidderUserId: alice.id,
      previousBidderUserId: bob.id,
      amountAgorot: 120_000,
      bidsCount: 2,
      extended: false,
    });
  });

  test('a refused bid is audited with its reason and changes nothing else', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    await bid(alice, auction.id, 1001);

    const events = await db.select().from(bidEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'rejected', reason: 'BID_TOO_LOW', bidId: null, amountAgorot: 100_100 });
    expect(await db.select().from(bids)).toHaveLength(0);
    expect(await db.select().from(outbox)).toHaveLength(0);
    expect((await getAuction(db, auction.id)).currentPriceAgorot).toBeNull();
  });

  test('the audit trail cannot be edited or deleted', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car);
    await bid(alice, auction.id, 1100);
    // drizzle wraps the driver error, so the trigger's message is on the cause.
    await expect(db.update(bidEvents).set({ reason: 'tampered' })).rejects.toMatchObject({
      cause: { message: expect.stringContaining('append-only') },
    });
    await expect(db.delete(bidEvents)).rejects.toMatchObject({
      cause: { message: expect.stringContaining('append-only') },
    });
  });
});
