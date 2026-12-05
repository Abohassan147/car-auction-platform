/**
 * Races the old server could lose: many bids at once, and a bid arriving while the
 * auction is being closed.
 */
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { ANTI_SNIPING_EXTENSION_MS, agorotToShekels, minimumNextBid, shekelsToAgorot } from '@shared';
import type { Database } from '../src/db/client.ts';
import { bidEvents, bids, outbox } from '../src/db/schema.ts';
import type { Car, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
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
let car: Car;

beforeAll(() => {
  database = openTestDatabase(20);
});
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  seller = await makeUser(database.db);
  car = await makeCar(database.db, seller);
});

test('100 simultaneous bids leave a consistent auction', async () => {
  const { db } = database;
  const auction = await makeAuction(db, car, { startPrice: 1000 });
  const bidders = await Promise.all(Array.from({ length: 100 }, () => makeUser(db)));

  // Each amount is 3% above the one before, so any amount clears the 2% increment
  // over every lower one. Whatever order the bids take the lock in, the highest
  // offer is therefore always acceptable; lower ones lose if a higher one got in first.
  const amounts = bidders.map((_, i) => Math.ceil(1020 * 1.03 ** i));
  const results = await Promise.all(
    bidders.map((user, i) => placeBid(db, { auctionId: auction.id, userId: user.id, amount: amounts[i]! }))
  );

  const accepted = results.filter((r) => r.ok);
  const rejected = results.filter((r) => !r.ok);
  expect(accepted.length).toBeGreaterThan(0);
  expect(accepted.length + rejected.length).toBe(100);
  for (const r of rejected) expect(r).toMatchObject({ code: 'BID_TOO_LOW' });

  const stored = await getAuction(db, auction.id);
  const rows = await db.select().from(bids).where(eq(bids.auctionId, auction.id)).orderBy(asc(bids.amountAgorot));

  // Exactly one bid row per accepted result, and the counter agrees.
  expect(rows).toHaveLength(accepted.length);
  expect(stored.bidsCount).toBe(accepted.length);

  // The price is the highest bid, which is the highest amount anyone offered.
  expect(stored.currentPriceAgorot).toBe(rows.at(-1)!.amountAgorot);
  expect(stored.currentPriceAgorot).toBe(shekelsToAgorot(amounts.at(-1)!));

  // Every accepted bid respected the increment over the bid before it.
  let price = 1000;
  for (const row of rows) {
    const amount = agorotToShekels(row.amountAgorot);
    expect(amount).toBeGreaterThanOrEqual(minimumNextBid(price));
    price = amount;
  }

  // One audit row per attempt and one realtime event per accepted bid.
  expect(await db.select().from(bidEvents)).toHaveLength(100);
  expect(await db.select().from(outbox).where(eq(outbox.topic, 'bid.placed'))).toHaveLength(accepted.length);
});

test('a last-second bid and the closer cannot both win', async () => {
  const { db } = database;

  for (let round = 0; round < 20; round += 1) {
    const roundCar = await makeCar(db, seller);
    const [first, second] = await Promise.all([makeUser(db), makeUser(db)]);
    const endsAt = new Date(Date.now() + 1000);
    const auction = await makeAuction(db, roundCar, { endsAt });
    await recordBid(db, auction, first, 1100);

    // The bid is stamped just before the end, the closer just after it, and both
    // start together. Whichever takes the row lock first decides the outcome.
    const bidTime = new Date(endsAt.getTime() - 1);
    const closeTime = new Date(endsAt.getTime() + 1);
    const [bidResult] = await Promise.all([
      placeBid(db, { auctionId: auction.id, userId: second.id, amount: 1200, now: bidTime }),
      closeDueAuctions(db, closeTime),
    ]);

    const stored = await getAuction(db, auction.id);
    if (bidResult.ok) {
      // The bid got in first and extended the auction, so the closer must have left it open.
      expect(bidResult.extended).toBe(true);
      expect(stored.status).toBe('live');
      expect(stored.winnerUserId).toBeNull();
      expect(stored.currentPriceAgorot).toBe(120_000);
      expect(stored.endsAt.getTime()).toBe(endsAt.getTime() + ANTI_SNIPING_EXTENSION_MS);
    } else {
      // The closer got in first: sold to the earlier bidder at their price.
      expect(bidResult.code).toBe('AUCTION_ENDED');
      expect(stored.status).toBe('sold');
      expect(stored.winnerUserId).toBe(first.id);
      expect(stored.currentPriceAgorot).toBe(110_000);
    }
    // Either way the stored price matches the highest recorded bid.
    const rows = await db.select().from(bids).where(eq(bids.auctionId, auction.id));
    expect(stored.currentPriceAgorot).toBe(Math.max(...rows.map((r) => r.amountAgorot)));
    expect(stored.bidsCount).toBe(rows.length);
  }
});
