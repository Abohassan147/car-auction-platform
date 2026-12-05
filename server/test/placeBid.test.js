/**
 * The bidding path against a real MongoDB:
 * eligibility, the minimum increment, self-outbidding, anti-sniping extension in the
 * same atomic update, and the compare-and-swap that keeps a concurrent pair of bids
 * from moving the price backwards.
 *
 * Run with: npm test. Uses mongodb-memory-server (downloads a MongoDB binary on the
 * first run) unless MONGO_TEST_URI points at a server.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb, call, makeUser, makeCar, makeAuction, recordBid, Auction, Bid } from '../test-utils/db.js';

const { placeBid } = await import('../src/controllers/bidController.js');
const { ANTI_SNIPING_EXTENSION_MS, minimumNextBid } = await import('../src/constants/auctionPolicy.js');
const { invalidateCache } = await import('../src/utils/responseCache.js');
const SystemConfig = (await import('../src/models/SystemConfig.js')).default;

let db;
let seller;
let alice;
let bob;
let admin;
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
  [seller, alice, bob, admin] = await Promise.all([makeUser(), makeUser(), makeUser(), makeUser({ role: 'admin' })]);
  car = await makeCar(seller);
});

const bid = (user, auction, amount) => call(placeBid, { user, body: { auctionId: String(auction._id), amount } });

describe('placeBid eligibility', () => {
  test('refuses the seller, admins, a paused marketplace, a suspended and a cancelled auction', async () => {
    const auction = await makeAuction(car);
    assert.equal((await bid(seller, auction, 1100)).status, 403);
    assert.equal((await bid(admin, auction, 1100)).status, 403);

    const config = await SystemConfig.loadSingleton();
    config.auctionsPaused = true;
    await config.save();
    invalidateCache('system:config');
    assert.equal((await bid(alice, auction, 1100)).status, 503);
    config.auctionsPaused = false;
    await config.save();
    invalidateCache('system:config');

    await Auction.updateOne({ _id: auction._id }, { isSuspended: true });
    assert.equal((await bid(alice, auction, 1100)).status, 403);
    await Auction.updateOne({ _id: auction._id }, { isSuspended: false, status: 'cancelled' });
    assert.equal((await bid(alice, auction, 1100)).status, 400);
  });

  test('a bid after the end time is refused and finalizes the auction', async () => {
    const auction = await makeAuction(car, { endsAt: new Date(Date.now() - 1000) });
    await recordBid(auction, bob, 1200);
    const res = await bid(alice, auction, 1300);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /ended/);
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.status, 'sold');
    assert.equal(String(stored.winnerUserId), String(bob._id));
  });

  test('an upcoming auction whose start passed goes live on the first bid', async () => {
    const auction = await makeAuction(car, { status: 'upcoming' });
    const res = await bid(alice, auction, 1020);
    assert.equal(res.status, 201);
    assert.equal((await Auction.findById(auction._id)).status, 'live');
  });
});

describe('placeBid amounts', () => {
  test('enforces the minimum increment and rejects self-outbidding', async () => {
    const auction = await makeAuction(car);
    const low = await bid(alice, auction, minimumNextBid(1000) - 1);
    assert.equal(low.status, 400);
    assert.equal(low.body.message, `Minimum bid is ${minimumNextBid(1000)}`);

    const ok = await bid(alice, auction, 1020);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.auction.currentPrice, 1020);
    assert.equal(ok.body.auction.bidsCount, 1);
    assert.equal(ok.body.extended, false);

    const again = await bid(alice, auction, 2000);
    assert.equal(again.status, 400);
    assert.match(again.body.message, /outbid yourself/);

    const other = await bid(bob, auction, minimumNextBid(1020));
    assert.equal(other.status, 201);
    assert.equal(await Bid.countDocuments({ auctionId: auction._id }), 2);
  });

  test('a bid inside the final window extends the end time atomically', async () => {
    const endsAt = new Date(Date.now() + 2 * 60_000);
    const auction = await makeAuction(car, { endsAt });
    const res = await bid(alice, auction, 1020);
    assert.equal(res.status, 201);
    assert.equal(res.body.extended, true);
    assert.equal(new Date(res.body.auction.endsAt).getTime(), endsAt.getTime() + ANTI_SNIPING_EXTENSION_MS);
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.antiSnipingExtensions, 1);
    assert.ok(stored.antiSnipingLastTriggeredAt);
  });

  test('a rejected bid never extends the auction', async () => {
    const endsAt = new Date(Date.now() + 60_000);
    const auction = await makeAuction(car, { endsAt });
    assert.equal((await bid(alice, auction, 5)).status, 400);
    assert.equal((await Auction.findById(auction._id)).endsAt.getTime(), endsAt.getTime());
  });
});

describe('placeBid compare-and-swap', () => {
  test('two concurrent bids on the same snapshot: the price only moves forward and bidsCount matches the accepted bids', async () => {
    const auction = await makeAuction(car);
    const results = await Promise.all([bid(alice, auction, 1020), bid(bob, auction, 1030)]);
    const accepted = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    assert.equal(accepted.length + rejected.length, 2, JSON.stringify(results.map((r) => r.body)));
    assert.ok(accepted.length >= 1);

    const stored = await Auction.findById(auction._id);
    assert.equal(stored.bidsCount, accepted.length);
    assert.equal(stored.currentPrice, Math.max(...accepted.map((r) => r.body.auction.currentPrice)));
    assert.equal(await Bid.countDocuments({ auctionId: auction._id }), accepted.length);
  });

  test('a stale snapshot is refused with 409 when the price changed underneath', async () => {
    const auction = await makeAuction(car);
    // Simulate the race deterministically: a competing bid lands after the handler
    // would have read the auction, by moving the price before the CAS update runs.
    const original = Auction.findOneAndUpdate.bind(Auction);
    let intercepted = false;
    Auction.findOneAndUpdate = async function patched(filter, update, options) {
      if (!intercepted) {
        intercepted = true;
        await recordBid(auction, bob, 1500);
      }
      return original(filter, update, options);
    };
    try {
      const res = await bid(alice, auction, 1020);
      assert.equal(res.status, 409);
    } finally {
      Auction.findOneAndUpdate = original;
    }
    const stored = await Auction.findById(auction._id);
    assert.equal(stored.currentPrice, 1500);
    assert.equal(stored.bidsCount, 1);
  });
});
