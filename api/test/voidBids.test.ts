/**
 * What happens to a banned account's bids on auctions that are still open, and what
 * is left alone.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { bids, outbox, proxyBids, voidedBids } from '../src/db/schema.ts';
import type { Auction, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { voidBidsOf } from '../src/modules/bids/voidBids.ts';
import { createHarness, makeAccount, signIn, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let shill: User;
let admin: User;
let auction: Auction;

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
  [seller, alice, bob, shill, admin] = await Promise.all([
    makeAccount(db),
    makeAccount(db),
    makeAccount(db),
    makeAccount(db),
    makeAccount(db, { role: 'admin' }),
  ]);
  auction = await makeAuction(db, await makeCar(db, seller));
});

const bid = (user: User, amount: number, maxAmount?: number) =>
  placeBid(database.db, { auctionId: auction.id, userId: user.id, amount, maxAmount });
const amountsLeft = async () =>
  (await database.db.select().from(bids).where(eq(bids.auctionId, auction.id)))
    .map((row) => row.amountAgorot / 100)
    .sort((a, b) => a - b);
const voidFor = (user: User) => database.db.transaction((tx) => voidBidsOf(tx, user.id, 'test'));

describe('voiding the bids of a banned account', () => {
  test('the price falls back to the highest bid that is left, and the record is kept', async () => {
    expect((await bid(alice, 1100)).ok).toBe(true);
    expect((await bid(shill, 1500)).ok).toBe(true);
    expect((await bid(bob, 1600)).ok).toBe(true);
    expect((await bid(shill, 2500)).ok).toBe(true);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ currentPriceAgorot: 250_000, bidsCount: 4 });

    expect(await voidFor(shill)).toEqual([auction.id]);

    expect(await amountsLeft()).toEqual([1100, 1600]);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ currentPriceAgorot: 160_000, bidsCount: 2 });
    const kept = await database.db.select().from(voidedBids).where(eq(voidedBids.userId, shill.id));
    expect(kept.map((row) => [row.amountAgorot / 100, row.reason]).sort()).toEqual([
      [1500, 'test'],
      [2500, 'test'],
    ]);
    // Pages that are open are told the new price.
    const [event] = await database.db.select().from(outbox).where(eq(outbox.topic, 'bids.voided'));
    expect(event!.payload).toMatchObject({
      auctionId: auction.id,
      priceAgorot: 160_000,
      bidsCount: 2,
      leaderUserId: bob.id,
    });
  });

  test('bidding goes on from the real price, and an amount the banned account used is free again', async () => {
    await bid(alice, 1100);
    await bid(shill, 2500);
    await voidFor(shill);

    // 2,500 would have been refused as taken; the next bid only has to beat 1,100.
    expect((await bid(bob, 1200)).ok).toBe(true);
    expect((await bid(alice, 2500)).ok).toBe(true);
    expect(await amountsLeft()).toEqual([1100, 1200, 2500]);
  });

  test('an automatic maximum of the banned account stops with its bids', async () => {
    await bid(shill, 1100, 5000);
    expect(await database.db.select().from(proxyBids).where(eq(proxyBids.userId, shill.id))).toHaveLength(1);
    await voidFor(shill);
    expect(await database.db.select().from(proxyBids).where(eq(proxyBids.userId, shill.id))).toHaveLength(0);
    // Nothing answers Bob's bid now.
    expect(await bid(bob, 1200)).toMatchObject({
      ok: true,
      leading: true,
      auction: { currentPrice: 1200, bidsCount: 1 },
    });
  });

  test('an auction left with no bids is back to having none, and ends unsold', async () => {
    await bid(shill, 1500);
    await voidFor(shill);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ currentPriceAgorot: null, bidsCount: 0 });

    await database.db.execute(`update auctions set ends_at = now() - interval '1 second' where id = '${auction.id}'`);
    await closeDueAuctions(database.db);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'ended', winnerUserId: null });
  });

  test('an auction that is over is not touched: its winner and its sale stand', async () => {
    await bid(shill, 1500);
    await database.db.execute(`update auctions set ends_at = now() - interval '1 second' where id = '${auction.id}'`);
    await closeDueAuctions(database.db);
    expect(await voidFor(shill)).toEqual([]);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'sold', winnerUserId: shill.id });
    expect(await amountsLeft()).toEqual([1500]);
  });

  test('an auction whose bids were voided still cannot be deleted: the record is kept', async () => {
    await bid(shill, 1500);
    await voidFor(shill);
    const res = await (await signIn(h, admin)).delete(`/api/auctions/${auction.id}`);
    expect([res.statusCode, res.json().code]).toEqual([409, 'AUCTION_HAS_BIDS']);
  });

  test('an administrator banning an account does it, from either place a ban is given', async () => {
    await bid(alice, 1100);
    await bid(shill, 1500);
    const asAdmin = await signIn(h, admin);
    const banned = await asAdmin.put(`/api/admin/users/${shill.id}`, { status: 'BANNED', statusReason: 'Shill' });
    expect(banned.statusCode).toBe(200);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ currentPriceAgorot: 110_000, bidsCount: 1 });

    await bid(bob, 1300);
    const viaRisk = await asAdmin.post(`/api/admin/fraud/users/${bob.id}/status`, {
      action: 'BAN',
      note: 'Second account',
    });
    expect(viaRisk.statusCode).toBe(200);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ currentPriceAgorot: 110_000, bidsCount: 1 });
    const [row] = await database.db.select().from(voidedBids).where(eq(voidedBids.userId, bob.id));
    expect(row).toMatchObject({ reason: 'Second account' });
  });
});
