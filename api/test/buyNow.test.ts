/**
 * Buying outright at the seller's buy-now price.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { shekelsToAgorot } from '@shared';
import type { Database } from '../src/db/client.ts';
import { bidEvents, bids, outbox } from '../src/db/schema.ts';
import type { Car, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { buyNow } from '../src/modules/bids/buyNow.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { createHarness, makeAccount, signIn, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, makeUser, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let car: Car;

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
  [seller, alice, bob] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db)]);
  car = await makeCar(db, seller);
});

describe('buyNow', () => {
  test('ends the auction at the buy-now price with the buyer as winner', async () => {
    const auction = await makeAuction(database.db, car, { startPrice: 1000, buyNowPrice: 8000, reservePrice: 5000 });
    await placeBid(database.db, { auctionId: auction.id, userId: bob.id, amount: 2000 });

    const before = Date.now();
    const result = await buyNow(database.db, { auctionId: auction.id, userId: alice.id, ip: '203.0.113.9' });
    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      auction: { status: 'sold', currentPrice: 8000, bidsCount: 2 },
    });

    const after = await getAuction(database.db, auction.id);
    expect(after).toMatchObject({
      status: 'sold',
      winnerUserId: alice.id,
      currentPriceAgorot: shekelsToAgorot(8000),
      dealStatus: 'pending',
    });
    expect(after.endsAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(after.endsAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    const [winning] = await database.db.select().from(bids).where(eq(bids.id, after.winnerBidId!));
    expect(winning).toMatchObject({ userId: alice.id, source: 'buy_now', amountAgorot: shekelsToAgorot(8000) });

    const [event] = await database.db.select().from(bidEvents).where(eq(bidEvents.userId, alice.id));
    expect(event).toMatchObject({ outcome: 'accepted', reason: 'BUY_NOW', ip: '203.0.113.9' });
    const [closed] = await database.db.select().from(outbox).where(eq(outbox.topic, 'auction.closed'));
    expect(closed!.payload).toMatchObject({ winnerUserId: alice.id, buyNow: true, previousBidderUserId: bob.id });

    // It is over: no more bids, no second purchase, and the closer leaves it alone.
    expect(await placeBid(database.db, { auctionId: auction.id, userId: bob.id, amount: 9000 })).toMatchObject({
      ok: false,
      code: 'AUCTION_ENDED',
    });
    expect(await buyNow(database.db, { auctionId: auction.id, userId: bob.id })).toMatchObject({
      ok: false,
      code: 'AUCTION_ENDED',
    });
    await closeDueAuctions(database.db);
    expect((await getAuction(database.db, auction.id)).winnerUserId).toBe(alice.id);
  });

  test('is not offered without a buy-now price or once bidding has reached it', async () => {
    const plain = await makeAuction(database.db, car);
    expect(await buyNow(database.db, { auctionId: plain.id, userId: alice.id })).toMatchObject({
      ok: false,
      status: 400,
      code: 'BUY_NOW_NOT_AVAILABLE',
    });

    const other = await makeAuction(database.db, await makeCar(database.db, seller), { buyNowPrice: 3000 });
    await placeBid(database.db, { auctionId: other.id, userId: bob.id, amount: 3000 });
    expect(await buyNow(database.db, { auctionId: other.id, userId: alice.id })).toMatchObject({
      ok: false,
      code: 'BUY_NOW_NOT_AVAILABLE',
    });
    expect((await getAuction(database.db, other.id)).status).toBe('live');
  });

  test('follows the same eligibility rules as a bid', async () => {
    const auction = await makeAuction(database.db, car, { buyNowPrice: 8000 });
    const admin = await makeUser(database.db, { role: 'admin' });
    const suspended = await makeUser(database.db, { status: 'SUSPENDED' });
    const unverified = await makeUser(database.db, { isPhoneVerified: false });
    const attempt = (user: User) => buyNow(database.db, { auctionId: auction.id, userId: user.id });
    expect(await attempt(seller)).toMatchObject({ ok: false, code: 'SELLER_CANNOT_BID' });
    expect(await attempt(admin)).toMatchObject({ ok: false, code: 'ADMIN_CANNOT_BID' });
    expect(await attempt(suspended)).toMatchObject({ ok: false, code: 'ACCOUNT_RESTRICTED' });
    expect(await attempt(unverified)).toMatchObject({ ok: false, code: 'ACCOUNT_NOT_VERIFIED' });

    const upcoming = await makeAuction(database.db, await makeCar(database.db, seller), {
      buyNowPrice: 8000,
      status: 'upcoming',
      startsAt: new Date(Date.now() + 60_000),
    });
    expect(await buyNow(database.db, { auctionId: upcoming.id, userId: alice.id })).toMatchObject({
      ok: false,
      code: 'AUCTION_NOT_LIVE',
    });
    expect((await getAuction(database.db, auction.id)).status).toBe('live');
    expect(await database.db.select().from(bidEvents)).toHaveLength(5);
  });

  test('two buyers at the same moment: one gets the car', async () => {
    const auction = await makeAuction(database.db, car, { buyNowPrice: 8000 });
    const buyers = await Promise.all(Array.from({ length: 8 }, () => makeUser(database.db)));
    const results = await Promise.all(
      buyers.map((user) => buyNow(database.db, { auctionId: auction.id, userId: user.id }))
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.code === 'AUCTION_ENDED')).toHaveLength(7);
    const after = await getAuction(database.db, auction.id);
    expect(after.bidsCount).toBe(1);
    expect(await database.db.select().from(bids)).toHaveLength(1);
  });

  test('over HTTP: sign-in required, a retry buys once, the offer is shown only while it stands', async () => {
    const auction = await makeAuction(database.db, car, { startPrice: 1000, buyNowPrice: 8000 });
    const url = `/api/auctions/${auction.id}/buy-now`;
    expect((await h.client().post(url)).statusCode).toBe(401);
    expect((await h.client().get(`/api/auctions/${auction.id}`)).json().auction.buyNowPrice).toBe(8000);

    const client = await signIn(h, alice);
    const first = await client.post(url, undefined, { 'idempotency-key': 'buy-0000001' });
    const retry = await client.post(url, undefined, { 'idempotency-key': 'buy-0000001' });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      replayed: false,
      bid: { amount: 8000, userId: alice.id },
      auction: { status: 'sold' },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ replayed: true, bid: { id: first.json().bid.id } });
    expect(await database.db.select().from(bids)).toHaveLength(1);

    const page = (await client.get(`/api/auctions/${auction.id}`)).json();
    expect(page.auction).toMatchObject({ status: 'sold', buyNowPrice: null, winnerUserId: alice.id });

    // The same key cannot then be used for an ordinary bid.
    const other = await makeAuction(database.db, await makeCar(database.db, seller));
    const reused = await client.post(
      '/api/bids',
      { auctionId: other.id, amount: 2000 },
      { 'idempotency-key': 'buy-0000001' }
    );
    expect(reused.statusCode).toBe(400);
  });
});
