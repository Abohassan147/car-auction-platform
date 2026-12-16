/**
 * The signed-in user's own lists: watchlist, bids, purchases, sales, notifications.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { auctions, users, watchlistItems } from '../src/db/schema.ts';
import type { User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { createHarness, makeAccount, PASSWORD, signIn, type Client, type Harness } from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let aliceClient: Client;

beforeAll(async () => {
  database = openTestDatabase(10);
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
  aliceClient = await signIn(h, alice);
});

const HOUR = 60 * 60 * 1000;
const end = (auctionId: string) =>
  database.db
    .update(auctions)
    .set({ endsAt: new Date(Date.now() - 1000) })
    .where(eq(auctions.id, auctionId));

describe('watchlist', () => {
  test('add, list soonest-ending first, remove; adding twice keeps one entry', async () => {
    const { db } = database;
    const later = await makeAuction(db, await makeCar(db, seller), { endsAt: new Date(Date.now() + 5 * HOUR) });
    const sooner = await makeAuction(db, await makeCar(db, seller), { endsAt: new Date(Date.now() + HOUR) });

    expect((await h.client().get('/api/me/watchlist')).statusCode).toBe(401);
    await aliceClient.post(`/api/me/watchlist/${later.id}`);
    await aliceClient.post(`/api/me/watchlist/${later.id}`);
    const added = await aliceClient.post(`/api/me/watchlist/${sooner.id}`);
    expect(added.json().items.map((item: { _id: string }) => item._id)).toEqual([sooner.id, later.id]);

    const list = (await aliceClient.get('/api/me/watchlist?limit=1')).json();
    expect(list).toMatchObject({ total: 2, page: 1, pages: 2 });
    expect(list.items[0]).toMatchObject({ _id: sooner.id, carId: { make: 'Toyota' } });
    // Each user has their own list.
    expect((await (await signIn(h, bob)).get('/api/me/watchlist')).json().total).toBe(0);

    const removed = await aliceClient.delete(`/api/me/watchlist/${sooner.id}`);
    expect(removed.json().items.map((item: { _id: string }) => item._id)).toEqual([later.id]);
  });

  test('finished auctions cannot be added and drop off by themselves; suspended ones are hidden, not dropped', async () => {
    const { db } = database;
    const running = await makeAuction(db, await makeCar(db, seller));
    const frozen = await makeAuction(db, await makeCar(db, seller));
    const sold = await makeAuction(db, await makeCar(db, seller), { status: 'sold' });
    const cancelled = await makeAuction(db, await makeCar(db, seller), { status: 'cancelled' });

    for (const auction of [sold, cancelled]) {
      const res = await aliceClient.post(`/api/me/watchlist/${auction.id}`);
      expect([res.statusCode, res.json().code]).toEqual([400, 'AUCTION_NOT_WATCHABLE']);
    }
    expect((await aliceClient.post('/api/me/watchlist/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4')).statusCode).toBe(404);
    expect((await aliceClient.post('/api/me/watchlist/nope')).statusCode).toBe(400);

    await aliceClient.post(`/api/me/watchlist/${running.id}`);
    await aliceClient.post(`/api/me/watchlist/${frozen.id}`);
    await db.update(auctions).set({ isSuspended: true }).where(eq(auctions.id, frozen.id));
    await end(running.id);

    expect((await aliceClient.get('/api/me/watchlist')).json().items).toEqual([]);
    const stored = await db.select().from(watchlistItems).where(eq(watchlistItems.userId, alice.id));
    expect(stored.map((row) => row.auctionId)).toEqual([frozen.id]);
    // Once the suspension is lifted it is back.
    await db.update(auctions).set({ isSuspended: false }).where(eq(auctions.id, frozen.id));
    expect((await aliceClient.get('/api/me/watchlist')).json().total).toBe(1);
  });
});

describe('activity', () => {
  test('my bids: one row per auction with my highest bid and where I stand', async () => {
    const { db } = database;
    const leading = await makeAuction(db, await makeCar(db, seller));
    const outbid = await makeAuction(db, await makeCar(db, seller));
    const won = await makeAuction(db, await makeCar(db, seller));
    const lost = await makeAuction(db, await makeCar(db, seller));
    const bid = (auctionId: string, user: User, amount: number) => placeBid(db, { auctionId, userId: user.id, amount });

    await bid(leading.id, alice, 1100);
    await bid(leading.id, bob, 1200);
    await bid(leading.id, alice, 1300);
    await bid(outbid.id, alice, 1100);
    await bid(outbid.id, bob, 1500);
    await bid(won.id, alice, 2000);
    await bid(lost.id, alice, 1100);
    await bid(lost.id, bob, 3000);
    await end(won.id);
    await end(lost.id);
    await closeDueAuctions(db);

    const res = (await aliceClient.get('/api/me/bids')).json();
    expect(res.total).toBe(4);
    const byId = new Map(res.items.map((item: { _id: string }) => [item._id, item]));
    expect(byId.get(leading.id)).toMatchObject({ standing: 'leading', myHighest: 1300, myBids: 2, currentPrice: 1300 });
    expect(byId.get(outbid.id)).toMatchObject({ standing: 'outbid', myHighest: 1100, myBids: 1, currentPrice: 1500 });
    expect(byId.get(won.id)).toMatchObject({ standing: 'won', winnerUserId: alice.id });
    // Who beat me is not my business.
    expect(byId.get(lost.id)).toMatchObject({ standing: 'lost', winnerUserId: null });
    expect((await aliceClient.get('/api/me/bids?limit=3&page=2')).json().items).toHaveLength(1);
    expect((await h.client().get('/api/me/bids')).statusCode).toBe(401);

    const purchases = (await aliceClient.get('/api/me/purchases')).json();
    expect(purchases.items.map((item: { _id: string }) => item._id)).toEqual([won.id]);
    expect((await (await signIn(h, bob)).get('/api/me/purchases')).json().items[0]._id).toBe(lost.id);
  });

  test('my sales: everything I listed, newest first, with the reserve I set', async () => {
    const { db } = database;
    const first = await makeAuction(db, await makeCar(db, seller), {
      createdAt: new Date(Date.now() - HOUR),
      reservePrice: 5000,
    });
    const second = await makeAuction(db, await makeCar(db, seller), { status: 'cancelled' });
    await makeAuction(db, await makeCar(db, bob));

    const res = (await (await signIn(h, seller)).get('/api/me/sales')).json();
    expect(res.items.map((item: { _id: string }) => item._id)).toEqual([second.id, first.id]);
    expect(res.items[1].reservePrice).toBe(5000);
    expect(res.total).toBe(2);
  });

  test('notifications: outbid, won, sold and ended-unsold, unread until seen', async () => {
    const { db } = database;
    const contested = await makeAuction(db, await makeCar(db, seller));
    const mine = await makeAuction(db, await makeCar(db, seller));
    const unsold = await makeAuction(db, await makeCar(db, seller));
    await placeBid(db, { auctionId: contested.id, userId: alice.id, amount: 1100 });
    await placeBid(db, { auctionId: contested.id, userId: bob.id, amount: 1500 });
    await placeBid(db, { auctionId: mine.id, userId: alice.id, amount: 2000 });
    await end(mine.id);
    await end(unsold.id);
    await closeDueAuctions(db);

    const feed = (await aliceClient.get('/api/me/notifications')).json();
    expect(feed.unread).toBe(2);
    expect(feed.items.map((item: { type: string }) => item.type).sort()).toEqual(['outbid', 'won']);
    expect(feed.items.find((item: { type: string }) => item.type === 'outbid')).toMatchObject({
      auctionId: contested.id,
      amount: 1500,
      title: '2020 Toyota Corolla',
      unread: true,
    });

    const sellerFeed = (await (await signIn(h, seller)).get('/api/me/notifications')).json();
    expect(
      sellerFeed.items.map((item: { type: string; amount: number | null }) => [item.type, item.amount]).sort()
    ).toEqual([
      ['endedNoBids', null],
      ['sold', 2000],
    ]);

    expect((await aliceClient.post('/api/me/notifications/seen')).json()).toEqual({ ok: true });
    const after = (await aliceClient.get('/api/me/notifications')).json();
    expect(after.unread).toBe(0);
    expect(after.items).toHaveLength(2);
    expect((await h.client().get('/api/me/notifications')).statusCode).toBe(401);
  });
});

describe('my own information', () => {
  test("the export holds what I gave and did, and nobody else's details", async () => {
    const auction = await makeAuction(database.db, await makeCar(database.db, seller));
    await placeBid(database.db, { auctionId: auction.id, userId: alice.id, amount: 1100 });
    await placeBid(database.db, { auctionId: auction.id, userId: bob.id, amount: 1500 });

    const res = await aliceClient.get('/api/me/export');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const data = res.json();
    expect(data.account).toMatchObject({ id: alice.id, email: alice.email, name: alice.name });
    expect(data.bids).toEqual([expect.objectContaining({ auctionId: auction.id, amount: 1100 })]);
    expect(data.auctions).toEqual([]);
    // The password, in any form, is not part of it, and neither is the other bidder.
    expect(res.body).not.toContain('passwordHash');
    expect(res.body).not.toContain(bob.email);
    expect(res.body).not.toContain(bob.id);

    expect((await h.client().get('/api/me/export')).statusCode).toBe(401);
  });

  test('I can close my own account, with my password, once nothing is left open', async () => {
    const auction = await makeAuction(database.db, await makeCar(database.db, seller));
    await placeBid(database.db, { auctionId: auction.id, userId: alice.id, amount: 1100 });

    const wrong = await aliceClient.post('/api/me/account/close', { password: 'Wrong!Passw0rd' });
    expect([wrong.statusCode, wrong.json().code]).toEqual([400, 'WRONG_PASSWORD']);
    // A bid on an auction that is still running ties the account to someone else.
    const tied = await aliceClient.post('/api/me/account/close', { password: PASSWORD });
    expect([tied.statusCode, tied.json().code]).toEqual([409, 'USER_HAS_OPEN_BUSINESS']);

    await database.db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(database.db);
    // Winning opened a sale, which is open business too.
    expect((await aliceClient.post('/api/me/account/close', { password: PASSWORD })).statusCode).toBe(409);

    const bobClient = await signIn(h, bob);
    const closed = await bobClient.post('/api/me/account/close', { password: PASSWORD });
    expect(closed.statusCode).toBe(200);
    const [row] = await database.db.select().from(users).where(eq(users.id, bob.id));
    expect(row).toMatchObject({ name: 'Deleted user', phone: null, passwordHash: null });
    expect(row!.email).not.toBe(bob.email);
    expect(row!.deletedAt).not.toBeNull();
    // The session ended with the account, and the old password opens nothing.
    expect((await bobClient.get('/api/auth/me')).json().user).toBeNull();
    const again = await h.client().post('/api/auth/login', { email: bob.email, password: PASSWORD });
    expect(again.statusCode).toBe(401);
  });
});
