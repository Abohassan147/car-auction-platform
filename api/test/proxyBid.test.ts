/**
 * Automatic bidding: a bidder names the most they will pay and the system bids for
 * them. Checks the rule for who leads and at what price, that a ceiling is never
 * revealed, and that the books still balance however requests interleave.
 */
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ANTI_SNIPING_EXTENSION_MS, agorotToShekels, minimumNextBid, shekelsToAgorot } from '@shared';
import type { Database } from '../src/db/client.ts';
import { bidEvents, bids, outbox, proxyBids, users } from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { placeBid, planBids, type PlaceBidInput } from '../src/modules/bids/placeBid.ts';
import { createHarness, makeAccount, signIn, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, makeUser, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let carol: User;
let car: Car;
let auction: Auction;

beforeAll(async () => {
  database = openTestDatabase(30);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob, carol] = await Promise.all([makeUser(db), makeUser(db), makeUser(db), makeUser(db)]);
  car = await makeCar(db, seller);
  auction = await makeAuction(db, car, { startPrice: 1000 });
});

const bid = (user: User, input: Partial<PlaceBidInput>) =>
  placeBid(database.db, { auctionId: auction.id, userId: user.id, ...input });

/** The auction's bids, lowest first, as [bidder, shekels, source]. */
async function history() {
  const rows = await database.db
    .select()
    .from(bids)
    .where(eq(bids.auctionId, auction.id))
    .orderBy(asc(bids.amountAgorot));
  const name = new Map([
    [alice.id, 'alice'],
    [bob.id, 'bob'],
    [carol.id, 'carol'],
  ]);
  return rows.map((row) => [name.get(row.userId), agorotToShekels(row.amountAgorot), row.source]);
}

async function ceilingOf(user: User): Promise<number | null> {
  const [row] = await database.db
    .select()
    .from(proxyBids)
    .where(and(eq(proxyBids.auctionId, auction.id), eq(proxyBids.userId, user.id)));
  return row ? agorotToShekels(row.maxAmountAgorot) : null;
}

describe('planBids (the rule itself)', () => {
  const leader = { userId: 'L', ceiling: 5000 };
  const amounts = (plan: ReturnType<typeof planBids>) => plan.rows.map((row) => `${row.userId}@${row.amount}`);

  test('with nobody to answer, the bid simply goes in', () => {
    expect(amounts(planBids('N', 1020, 1020, null))).toEqual(['N@1020']);
    expect(amounts(planBids('N', 6000, 6000, leader))).toEqual(['N@6000']);
  });

  test('a lower bid is answered one increment above it, never above the ceiling', () => {
    const plan = planBids('N', 2000, 2000, leader);
    expect(amounts(plan)).toEqual(['N@2000', `L@${minimumNextBid(2000)}`]);
    expect(plan.leaderUserId).toBe('L');
    // 4950 + 2% would pass the ceiling, so the answer stops at the ceiling.
    expect(amounts(planBids('N', 4950, 4950, leader))).toEqual(['N@4950', 'L@5000']);
  });

  test('the higher of two ceilings leads, one increment above the other', () => {
    const plan = planBids('N', 2000, 9000, leader);
    expect(amounts(plan)).toEqual(['N@2000', 'L@5000', `N@${minimumNextBid(5000)}`]);
    expect(plan.leaderUserId).toBe('N');
    // ...or at its own ceiling when that is closer.
    expect(amounts(planBids('N', 2000, 5050, leader))).toEqual(['N@2000', 'L@5000', 'N@5050']);
    // A newcomer below the standing ceiling is carried up to their own and answered.
    expect(amounts(planBids('N', 2000, 3000, leader))).toEqual(['N@2000', 'N@3000', `L@${minimumNextBid(3000)}`]);
  });

  test('on equal ceilings the earlier one keeps the lead', () => {
    const plan = planBids('N', 2000, 5000, leader);
    expect(amounts(plan)).toEqual(['N@2000', 'L@5000']);
    expect(plan).toMatchObject({ leaderUserId: 'L', refused: false });
    // A plain bid of exactly the ceiling has no room left: the ceiling's owner stands at it.
    expect(planBids('N', 5000, 5000, leader)).toMatchObject({ leaderUserId: 'L', refused: true });
    // Going past it from the same opening works, and pays one step above.
    expect(amounts(planBids('N', 5000, 8000, leader))).toEqual(['L@5000', `N@${minimumNextBid(5000)}`]);
  });

  test('every plan is strictly increasing and nobody is taken above their ceiling', () => {
    let seed = 42;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % max;
    };
    for (let i = 0; i < 5000; i += 1) {
      const opening = 1000 + random(4000);
      const ceiling = opening + (random(3) === 0 ? 0 : random(4000));
      const standing = random(4) === 0 ? null : { userId: 'L', ceiling: 900 + random(8000) };
      const plan = planBids('N', opening, ceiling, standing);
      const rows = plan.rows.map((row) => row.amount);
      expect(rows, JSON.stringify({ opening, ceiling, standing })).toEqual([...new Set(rows)].sort((a, b) => a - b));
      for (const row of plan.rows) {
        expect(row.amount).toBeLessThanOrEqual(row.userId === 'N' ? ceiling : standing!.ceiling);
        expect(row.amount).toBeGreaterThanOrEqual(opening);
      }
      // Whoever placed the highest row leads, and the one willing to pay more is that bidder.
      expect(plan.rows.at(-1)!.userId).toBe(plan.leaderUserId);
      const leaderWins = standing !== null && standing.ceiling >= opening && standing.ceiling >= ceiling;
      expect(plan.leaderUserId).toBe(leaderWins ? 'L' : 'N');
      expect(plan.rows.filter((row) => row.own).length).toBe(plan.refused ? 0 : 1);
    }
  });
});

describe('bidding with a ceiling', () => {
  test('a ceiling alone places the smallest acceptable bid and stays secret', async () => {
    const result = await bid(alice, { maxAmount: 5000 });
    expect(result).toMatchObject({
      ok: true,
      leading: true,
      maxAmount: 5000,
      auction: { currentPrice: 1020, bidsCount: 1 },
    });
    expect(await history()).toEqual([['alice', 1020, 'manual']]);
    expect(await ceilingOf(alice)).toBe(5000);

    // Nothing the public can read mentions 5000.
    const page = await h.client().get(`/api/auctions/${auction.id}`);
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain('5000');
    expect(page.json().myMaxAmount).toBeNull();
    const events = await database.db.select().from(outbox);
    expect(JSON.stringify(events)).not.toContain(String(shekelsToAgorot(5000)));
  });

  test('a challenger below the ceiling is outbid at once and told so', async () => {
    await bid(alice, { maxAmount: 5000 });
    const result = await bid(bob, { amount: 2000 });
    expect(result).toMatchObject({
      ok: true,
      leading: false,
      auction: { currentPrice: minimumNextBid(2000), bidsCount: 3 },
    });
    expect(await history()).toEqual([
      ['alice', 1020, 'manual'],
      ['bob', 2000, 'manual'],
      ['alice', 2040, 'proxy'],
    ]);
    const [event] = await database.db
      .select()
      .from(outbox)
      .where(eq(outbox.topic, 'bid.placed'))
      .orderBy(asc(outbox.id))
      .offset(1);
    expect(event!.payload).toMatchObject({ bidderUserId: bob.id, leaderUserId: alice.id, automaticBids: 1 });
  });

  test('a challenger above the ceiling takes the lead one step above it', async () => {
    await bid(alice, { maxAmount: 5000 });
    const result = await bid(bob, { amount: 2000, maxAmount: 9000 });
    expect(result).toMatchObject({
      ok: true,
      leading: true,
      maxAmount: 9000,
      auction: { currentPrice: 5100, bidsCount: 4 },
    });
    expect(await history()).toEqual([
      ['alice', 1020, 'manual'],
      ['bob', 2000, 'manual'],
      ['alice', 5000, 'proxy'],
      ['bob', 5100, 'proxy'],
    ]);
    // Alice's ceiling is spent: Carol only has to beat Bob's.
    expect(await bid(carol, { amount: minimumNextBid(5100) })).toMatchObject({ ok: true, leading: false });
    expect((await getAuction(database.db, auction.id)).currentPriceAgorot).toBe(
      shekelsToAgorot(minimumNextBid(minimumNextBid(5100)))
    );
  });

  test('a bid equal to a standing ceiling is refused, and the ceiling is spent holding the lead', async () => {
    await bid(alice, { maxAmount: 5000 });
    const result = await bid(bob, { amount: 5000 });
    expect(result).toMatchObject({ ok: false, code: 'BID_TOO_LOW', minimumBid: minimumNextBid(5000) });
    expect(await history()).toEqual([
      ['alice', 1020, 'manual'],
      ['alice', 5000, 'proxy'],
    ]);
    const after = await getAuction(database.db, auction.id);
    expect(after).toMatchObject({ currentPriceAgorot: shekelsToAgorot(5000), bidsCount: 2 });
    const [event] = await database.db.select().from(bidEvents).where(eq(bidEvents.userId, bob.id));
    expect(event).toMatchObject({ outcome: 'rejected', reason: 'BID_TOO_LOW' });
    // One step higher is accepted.
    expect(await bid(bob, { amount: minimumNextBid(5000) })).toMatchObject({ ok: true, leading: true });
  });

  test('the leader may move their ceiling without bidding, but not below their bid', async () => {
    await bid(alice, { amount: 2000 });
    const raised = await bid(alice, { maxAmount: 6000 });
    expect(raised).toMatchObject({
      ok: true,
      maxOnly: true,
      leading: true,
      maxAmount: 6000,
      auction: { currentPrice: 2000, bidsCount: 1 },
    });
    expect(await history()).toEqual([['alice', 2000, 'manual']]);
    expect(await bid(alice, { maxAmount: 3000 })).toMatchObject({ ok: true, maxOnly: true });
    expect(await ceilingOf(alice)).toBe(3000);
    expect(await bid(alice, { maxAmount: 1500 })).toMatchObject({ ok: false, code: 'INVALID_AMOUNT' });
    // A plain bid by the leader is still refused.
    expect(await bid(alice, { amount: 2500 })).toMatchObject({ ok: false, code: 'ALREADY_HIGHEST_BIDDER' });

    const events = await database.db.select().from(bidEvents).where(eq(bidEvents.reason, 'MAX_UPDATED'));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ outcome: 'accepted', bidId: null, amountAgorot: shekelsToAgorot(6000) });
    // Moving a ceiling never extends an auction or announces anything.
    expect(await database.db.select().from(outbox)).toHaveLength(1);
  });

  test('a plain bid replaces an earlier ceiling', async () => {
    await bid(alice, { maxAmount: 3000 });
    await bid(bob, { amount: 3500 });
    expect(await bid(alice, { amount: 4000 })).toMatchObject({ ok: true, leading: true, maxAmount: null });
    expect(await ceilingOf(alice)).toBeNull();
  });

  test('a ceiling below the minimum, above the limit, or below the bid is refused', async () => {
    expect(await bid(alice, { maxAmount: 1010 })).toMatchObject({ ok: false, code: 'BID_TOO_LOW', minimumBid: 1020 });
    expect(await bid(alice, { amount: 2000, maxAmount: 1500 })).toMatchObject({ ok: false, code: 'INVALID_AMOUNT' });
    expect(await bid(alice, { amount: 2000, maxAmount: 20_000_000 })).toMatchObject({
      ok: false,
      code: 'BID_TOO_HIGH',
    });
    expect(await bid(alice, { maxAmount: 1500.5 })).toMatchObject({ ok: false, code: 'INVALID_AMOUNT' });
    expect(await bid(alice, {})).toMatchObject({ ok: false, code: 'INVALID_AMOUNT' });
    expect(await history()).toEqual([]);
  });

  test('a restricted account is no longer bid for', async () => {
    await bid(alice, { maxAmount: 5000 });
    await database.db.update(users).set({ status: 'SUSPENDED' }).where(eq(users.id, alice.id));
    expect(await bid(bob, { amount: 2000 })).toMatchObject({
      ok: true,
      leading: true,
      auction: { currentPrice: 2000 },
    });
  });

  test('a retry with the same key places nothing new, whatever the ceiling did meanwhile', async () => {
    await bid(alice, { maxAmount: 5000 });
    const first = await bid(bob, { amount: 2000, maxAmount: 3000, idempotencyKey: 'key-00000001' });
    const retry = await bid(bob, { amount: 2000, maxAmount: 3000, idempotencyKey: 'key-00000001' });
    expect(first).toMatchObject({ ok: true, replayed: false, leading: false });
    expect(retry).toMatchObject({ ok: true, replayed: true, leading: false });
    if (first.ok && retry.ok) expect(retry.bid.id).toBe(first.bid.id);
    expect((await getAuction(database.db, auction.id)).bidsCount).toBe(4);
  });

  test('a late contest between two ceilings extends the auction once, not once per bid', async () => {
    await bid(alice, { maxAmount: 5000 });
    const before = await getAuction(database.db, auction.id);
    expect(before.antiSnipingExtensions).toBe(0);

    // One minute before the end, Bob's request causes three bids.
    const late = new Date(before.endsAt.getTime() - 60_000);
    expect(await bid(bob, { amount: 2000, maxAmount: 9000, now: late })).toMatchObject({ ok: true, extended: true });
    const after = await getAuction(database.db, auction.id);
    expect(after.bidsCount).toBe(4);
    expect(after.antiSnipingExtensions).toBe(1);
    expect(after.endsAt.getTime() - before.endsAt.getTime()).toBe(ANTI_SNIPING_EXTENSION_MS);
  });
});

describe('over HTTP', () => {
  test('the bidder sees their own ceiling; nobody else does', async () => {
    const [a, b] = await Promise.all([makeAccount(database.db), makeAccount(database.db)]);
    const aliceClient = await signIn(h, a);
    const placed = await aliceClient.post('/api/bids', { auctionId: auction.id, maxAmount: 7777 });
    expect(placed.statusCode).toBe(201);
    expect(placed.json()).toMatchObject({ leading: true, maxAmount: 7777, auction: { currentPrice: 1020 } });

    expect((await aliceClient.get(`/api/auctions/${auction.id}`)).json().myMaxAmount).toBe(7777);
    for (const client of [
      await signIn(h, b),
      await signIn(h, await makeAccount(database.db, { role: 'admin' })),
      h.client(),
    ]) {
      const res = await client.get(`/api/auctions/${auction.id}`);
      expect(res.body).not.toContain('7777');
    }
    const sellerView = await (await signIn(h, await makeAccount(database.db))).get('/api/auctions');
    expect(sellerView.body).not.toContain('7777');

    // The leader moving the ceiling is a 200, not a new bid.
    const moved = await aliceClient.post('/api/bids', { auctionId: auction.id, maxAmount: 8000 });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ maxAmount: 8000, auction: { bidsCount: 1 } });
    expect((await aliceClient.post('/api/bids', { auctionId: auction.id })).statusCode).toBe(400);
  });

  test('automatic bids are marked in the history', async () => {
    await bid(alice, { maxAmount: 5000 });
    await bid(bob, { amount: 2000 });
    const res = await h.client().get(`/api/auctions/${auction.id}`);
    expect(res.json().bids.map((b: { amount: number; automatic: boolean }) => [b.amount, b.automatic])).toEqual([
      [2040, true],
      [2000, false],
      [1020, false],
    ]);
  });
});

describe('under concurrency', () => {
  test('many bidders with ceilings at once: the books balance and the highest ceiling leads', async () => {
    const bidders = await Promise.all(Array.from({ length: 24 }, () => makeUser(database.db)));
    const ceilings = bidders.map((_, i) => 2000 + i * 500);
    const results = await Promise.all(
      bidders.map((user, i) =>
        // Whether a ceiling counts as "large" depends on the price when its bid runs,
        // which depends on the order the bids land in. That guard is not under test.
        placeBid(database.db, { auctionId: auction.id, userId: user.id, maxAmount: ceilings[i]!, confirmedLarge: true })
      )
    );
    expect(results.filter((r) => !r.ok && r.code !== 'BID_TOO_LOW')).toEqual([]);

    const rows = await database.db
      .select()
      .from(bids)
      .where(eq(bids.auctionId, auction.id))
      .orderBy(asc(bids.amountAgorot));
    const after = await getAuction(database.db, auction.id);
    expect(after.bidsCount).toBe(rows.length);
    expect(after.currentPriceAgorot).toBe(rows.at(-1)!.amountAgorot);
    expect(new Set(rows.map((r) => r.amountAgorot)).size).toBe(rows.length);

    // Nobody was taken past the ceiling they gave.
    const ceilingByUser = new Map(bidders.map((user, i) => [user.id, ceilings[i]!]));
    for (const row of rows) {
      expect(agorotToShekels(row.amountAgorot)).toBeLessThanOrEqual(ceilingByUser.get(row.userId)!);
    }
    // The bidder willing to pay the most leads, and pays no more than one step above
    // the runner-up's ceiling.
    const top = bidders.at(-1)!;
    const price = agorotToShekels(after.currentPriceAgorot!);
    expect(rows.at(-1)!.userId).toBe(top.id);
    expect(price).toBeLessThanOrEqual(minimumNextBid(ceilings.at(-2)!));
    // Nobody else could still bid: the next acceptable bid is beyond every other ceiling.
    for (const ceiling of ceilings.slice(0, -1)) expect(ceiling).toBeLessThan(minimumNextBid(price));
  });
});
