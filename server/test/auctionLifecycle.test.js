/**
 * The auction lifecycle against a real MongoDB:
 * finalizeAuctionFromBids picks the winner or ends without one and never resurrects
 * a cancelled or paused auction (H1); refreshAuctionLifecycle promotes due auctions
 * and repairs ended+winner into sold; the cron tick honours the global pause and
 * skips suspended auctions.
 *
 * Run with: npm test. Uses mongodb-memory-server unless MONGO_TEST_URI is set.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb, makeUser, makeCar, makeAuction, recordBid, Auction } from '../test-utils/db.js';

const { finalizeAuctionFromBids, refreshAuctionLifecycle } = await import('../src/services/auctionFinalization.js');
const { tickAuctions } = await import('../src/services/cron.js');
const { invalidateCache } = await import('../src/utils/responseCache.js');
const SystemConfig = (await import('../src/models/SystemConfig.js')).default;

let db;
let seller;
let alice;
let bob;
let car;

before(async () => {
  db = await startTestDb();
});
after(async () => {
  await db.stop();
});
beforeEach(async () => {
  await db.reset();
  invalidateCache('system:config');
  [seller, alice, bob] = await Promise.all([makeUser(), makeUser(), makeUser()]);
  car = await makeCar(seller);
});

const past = (minutes) => new Date(Date.now() - minutes * 60_000);
const future = (minutes) => new Date(Date.now() + minutes * 60_000);

describe('finalizeAuctionFromBids', () => {
  test('the highest bid wins: sold, winner recorded, price set to the winning amount', async () => {
    const auction = await makeAuction(car, { endsAt: past(1), sellerUserId: undefined });
    await recordBid(auction, alice, 1100);
    const top = await recordBid(auction, bob, 1300);
    await recordBid(auction, alice, 1200);
    const fresh = await Auction.findById(auction._id);
    await finalizeAuctionFromBids(fresh);
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.status, 'sold');
    assert.equal(String(stored.winnerBidId), String(top._id));
    assert.equal(String(stored.winnerUserId), String(bob._id));
    assert.equal(stored.currentPrice, 1300);
    // The seller was missing on the row and is resolved from the car.
    assert.equal(String(stored.sellerUserId), String(seller._id));
  });

  test('no bids: ended without a winner', async () => {
    const auction = await makeAuction(car, { endsAt: past(1) });
    await finalizeAuctionFromBids(auction);
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.status, 'ended');
    assert.equal(stored.winnerUserId, undefined);
    assert.equal(stored.winnerBidId, undefined);
  });

  test('a cancelled auction with earlier bids is never resurrected as sold (H1); paused is left alone', async () => {
    const cancelled = await makeAuction(car, { endsAt: past(1), status: 'cancelled' });
    await recordBid(cancelled, alice, 1100);
    await finalizeAuctionFromBids(await Auction.findById(cancelled._id));
    assert.equal((await Auction.findById(cancelled._id)).status, 'cancelled');

    const paused = await makeAuction(await makeCar(seller), { endsAt: past(1), status: 'paused', isSuspended: true });
    await recordBid(paused, alice, 1100);
    await finalizeAuctionFromBids(await Auction.findById(paused._id));
    const stored = await Auction.findById(paused._id);
    assert.equal(stored.status, 'paused');
    assert.equal(stored.winnerUserId, undefined);
  });

  test('finalizing twice is idempotent', async () => {
    const auction = await makeAuction(car, { endsAt: past(1) });
    await recordBid(auction, alice, 1100);
    await finalizeAuctionFromBids(await Auction.findById(auction._id));
    await finalizeAuctionFromBids(await Auction.findById(auction._id));
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.status, 'sold');
    assert.equal(stored.bidsCount, 1);
  });
});

describe('refreshAuctionLifecycle', () => {
  test('promotes a due upcoming auction to live and persists it', async () => {
    const auction = await makeAuction(car, { status: 'upcoming', startsAt: past(1), endsAt: future(60) });
    await refreshAuctionLifecycle(auction);
    assert.equal((await Auction.findById(auction._id)).status, 'live');
  });

  test('leaves a future upcoming auction alone', async () => {
    const auction = await makeAuction(car, { status: 'upcoming', startsAt: future(10), endsAt: future(70) });
    await refreshAuctionLifecycle(auction);
    assert.equal((await Auction.findById(auction._id)).status, 'upcoming');
  });

  test('finalizes a live auction whose end passed and repairs ended+winner into sold', async () => {
    const live = await makeAuction(car, { endsAt: past(1) });
    await recordBid(live, alice, 1100);
    await refreshAuctionLifecycle(await Auction.findById(live._id));
    assert.equal((await Auction.findById(live._id)).status, 'sold');

    const inconsistent = await makeAuction(await makeCar(seller), { status: 'ended', endsAt: past(5), winnerUserId: bob._id });
    await refreshAuctionLifecycle(inconsistent);
    assert.equal((await Auction.findById(inconsistent._id)).status, 'sold');
  });

  test('a suspended auction is frozen: neither promoted nor finalized', async () => {
    const auction = await makeAuction(car, { status: 'upcoming', isSuspended: true, startsAt: past(5), endsAt: past(1) });
    await recordBid(auction, alice, 1100);
    await refreshAuctionLifecycle(await Auction.findById(auction._id));
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.status, 'upcoming');
    assert.equal(stored.winnerUserId, undefined);
  });
});

describe('cron tick', () => {
  test('promotes due auctions, closes expired ones, and skips suspended rows', async () => {
    const due = await makeAuction(car, { status: 'upcoming', startsAt: past(1), endsAt: future(60) });
    const expired = await makeAuction(await makeCar(seller), { endsAt: past(1) });
    await recordBid(expired, alice, 1100);
    const expiredNoBids = await makeAuction(await makeCar(seller), { endsAt: past(1) });
    const suspendedDue = await makeAuction(await makeCar(seller), { status: 'upcoming', isSuspended: true, startsAt: past(1), endsAt: future(60) });
    const suspendedExpired = await makeAuction(await makeCar(seller), { isSuspended: true, endsAt: past(1) });
    await recordBid(suspendedExpired, bob, 1100);

    await tickAuctions();

    assert.equal((await Auction.findById(due._id)).status, 'live');
    const sold = await Auction.findById(expired._id);
    assert.equal(sold.status, 'sold');
    assert.equal(String(sold.winnerUserId), String(alice._id));
    assert.equal((await Auction.findById(expiredNoBids._id)).status, 'ended');
    assert.equal((await Auction.findById(suspendedDue._id)).status, 'upcoming');
    assert.equal((await Auction.findById(suspendedExpired._id)).status, 'live');
  });

  test('does nothing while auctions are globally paused', async () => {
    const config = await SystemConfig.loadSingleton();
    config.auctionsPaused = true;
    await config.save();
    invalidateCache('system:config');
    const due = await makeAuction(car, { status: 'upcoming', startsAt: past(1), endsAt: future(60) });
    const expired = await makeAuction(await makeCar(seller), { endsAt: past(1) });

    await tickAuctions();

    assert.equal((await Auction.findById(due._id)).status, 'upcoming');
    assert.equal((await Auction.findById(expired._id)).status, 'live');
  });
});
