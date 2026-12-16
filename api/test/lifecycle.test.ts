/**
 * Closing and opening auctions. Covers the lifecycle cases of
 * server/test/auctionLifecycle.test.js plus the reserve price and the database rule
 * of one active auction per car.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { auctions, outbox, systemConfig, users } from '../src/db/schema.ts';
import type { Car, User } from '../src/db/schema.ts';
import { closeDueAuctions, promoteDueAuctions } from '../src/modules/auctions/lifecycle.ts';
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
let car: Car;

const past = (ms = 1000) => new Date(Date.now() - ms);

beforeAll(() => {
  database = openTestDatabase();
});
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
  car = await makeCar(db, seller);
});

describe('closing', () => {
  test('the highest bidder wins and the deal opens as pending', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await recordBid(db, auction, alice, 1100);
    await recordBid(db, auction, bob, 1500);

    expect(await closeDueAuctions(db)).toEqual([auction.id]);

    const stored = await getAuction(db, auction.id);
    expect(stored).toMatchObject({
      status: 'sold',
      winnerUserId: bob.id,
      currentPriceAgorot: 150_000,
      dealStatus: 'pending',
    });
    const [event] = await db.select().from(outbox).where(eq(outbox.topic, 'auction.closed'));
    expect(event!.payload).toMatchObject({
      auctionId: auction.id,
      status: 'sold',
      winnerUserId: bob.id,
      sellerUserId: seller.id,
      finalPriceAgorot: 150_000,
      reserveMet: true,
    });
  });

  test('an auction nobody bid on ends without a winner', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await closeDueAuctions(db);
    expect(await getAuction(db, auction.id)).toMatchObject({ status: 'ended', winnerUserId: null, dealStatus: null });
  });

  test('a top bid below the reserve price ends the auction unsold', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past(), reservePrice: 5000 });
    await recordBid(db, auction, alice, 4999);
    await closeDueAuctions(db);

    expect(await getAuction(db, auction.id)).toMatchObject({ status: 'ended', winnerUserId: null });
    const [event] = await db.select().from(outbox).where(eq(outbox.topic, 'auction.closed'));
    expect(event!.payload).toMatchObject({ status: 'ended', reserveMet: false, finalPriceAgorot: null });
  });

  test('a top bid at the reserve price sells', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past(), reservePrice: 5000 });
    await recordBid(db, auction, alice, 5000);
    await closeDueAuctions(db);
    expect(await getAuction(db, auction.id)).toMatchObject({ status: 'sold', winnerUserId: alice.id });
  });

  test('a bidder who was banned after bidding does not win: the next bidder does', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await recordBid(db, auction, alice, 1100);
    await recordBid(db, auction, bob, 1500);
    await db.update(users).set({ status: 'BANNED' }).where(eq(users.id, bob.id));

    await closeDueAuctions(db);
    expect(await getAuction(db, auction.id)).toMatchObject({
      status: 'sold',
      winnerUserId: alice.id,
      currentPriceAgorot: 110_000,
    });
  });

  test('an auction whose only bidder was banned ends without a winner', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await recordBid(db, auction, bob, 1500);
    await db.update(users).set({ status: 'BANNED' }).where(eq(users.id, bob.id));

    await closeDueAuctions(db);
    expect(await getAuction(db, auction.id)).toMatchObject({ status: 'ended', winnerUserId: null });
  });

  test('leaves alone auctions that are still running, cancelled, paused or suspended', async () => {
    const { db } = database;
    const cases = [
      { name: 'running', overrides: {} },
      { name: 'cancelled', overrides: { status: 'cancelled' as const, endsAt: past() } },
      { name: 'paused', overrides: { status: 'paused' as const, endsAt: past() } },
      { name: 'suspended', overrides: { isSuspended: true, endsAt: past() } },
    ];
    const created = [];
    for (const c of cases) {
      const auction = await makeAuction(db, await makeCar(db, seller), c.overrides);
      await recordBid(db, auction, alice, 1100);
      created.push({ ...c, auction });
    }

    expect(await closeDueAuctions(db)).toEqual([]);
    for (const { name, auction } of created) {
      const stored = await getAuction(db, auction.id);
      expect(stored.status, name).toBe(auction.status);
      expect(stored.winnerUserId, name).toBeNull();
    }
  });

  test('does nothing while the marketplace is paused, then catches up', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await recordBid(db, auction, alice, 1100);

    await db.update(systemConfig).set({ auctionsPaused: true });
    expect(await closeDueAuctions(db)).toEqual([]);
    expect((await getAuction(db, auction.id)).status).toBe('live');

    await db.update(systemConfig).set({ auctionsPaused: false });
    expect(await closeDueAuctions(db)).toEqual([auction.id]);
  });

  test('closing twice changes nothing the second time', async () => {
    const { db } = database;
    const auction = await makeAuction(db, car, { endsAt: past() });
    await recordBid(db, auction, alice, 1100);
    await closeDueAuctions(db);
    expect(await closeDueAuctions(db)).toEqual([]);
    expect(await db.select().from(outbox).where(eq(outbox.topic, 'auction.closed'))).toHaveLength(1);
  });
});

describe('opening', () => {
  test('upcoming auctions go live once their start time passes', async () => {
    const { db } = database;
    const due = await makeAuction(db, car, { status: 'upcoming' });
    const later = await makeAuction(db, await makeCar(db, seller), {
      status: 'upcoming',
      startsAt: new Date(Date.now() + 60_000),
    });

    expect(await promoteDueAuctions(db)).toEqual([due.id]);
    expect((await getAuction(db, due.id)).status).toBe('live');
    expect((await getAuction(db, later.id)).status).toBe('upcoming');
    expect(await db.select().from(outbox).where(eq(outbox.topic, 'auction.live'))).toHaveLength(1);
  });

  test('a suspended auction and a paused marketplace are not opened', async () => {
    const { db } = database;
    const suspended = await makeAuction(db, car, { status: 'upcoming', isSuspended: true });
    expect(await promoteDueAuctions(db)).toEqual([]);

    await db.update(auctions).set({ isSuspended: false }).where(eq(auctions.id, suspended.id));
    await db.update(systemConfig).set({ auctionsPaused: true });
    expect(await promoteDueAuctions(db)).toEqual([]);
  });
});

describe('database rules', () => {
  test('a car cannot have two active auctions, but can be relisted after one ends', async () => {
    const { db } = database;
    const first = await makeAuction(db, car);
    await expect(makeAuction(db, car)).rejects.toMatchObject({
      cause: { constraint_name: 'auctions_one_active_per_car' },
    });

    await db.update(auctions).set({ status: 'ended' }).where(eq(auctions.id, first.id));
    await expect(makeAuction(db, car)).resolves.toMatchObject({ status: 'live' });
  });

  test('refuses an auction that ends before it starts or has a non-positive price', async () => {
    const { db } = database;
    await expect(makeAuction(db, car, { endsAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })).rejects.toMatchObject({
      cause: { constraint_name: 'auctions_ends_after_starts' },
    });
    await expect(makeAuction(db, car, { startPrice: 0 })).rejects.toMatchObject({
      cause: { constraint_name: 'auctions_start_price_positive' },
    });
  });
});
