/**
 * Ownership rules, the self-service time windows and the ticket-type gating.
 * The middleware rules are pure; the
 * ticket rules run through createTicket against a real MongoDB.
 *
 * Run with: npm test. Uses mongodb-memory-server unless MONGO_TEST_URI is set.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb, call, makeUser, makeCar, makeAuction, recordBid, Auction, Car } from '../test-utils/db.js';

const {
  assertOwnerSelfAuctionCancellationAllowed,
  enforceAuctionCancellationWindow,
  enforceCarDeleteWindow,
  enforceCarEditPermissions,
} = await import('../src/middlewares/ownership.js');
const { createTicket } = await import('../src/controllers/ticketController.js');
const { OWNER_AUCTION_SELF_CANCEL_WINDOW_MS, MAX_LISTING_IMAGES } = await import('../src/constants/auctionPolicy.js');
const ServiceTicket = (await import('../src/models/ServiceTicket.js')).default;

const ownerId = '6ad4ec35f44cb5e27755bd13';
const strangerId = '6ad4ec35f44cb5e27755bd14';
const owner = { _id: ownerId, role: 'user' };
const stranger = { _id: strangerId, role: 'user' };
const admin = { _id: strangerId, role: 'admin' };
const minutesAgo = (m) => new Date(Date.now() - m * 60_000);

/** Runs a middleware and reports what it passed to next(). */
function run(middleware, req) {
  return new Promise((resolve) => middleware(req, {}, (err) => resolve(err || null)));
}

describe('owner self-cancel window (pure)', () => {
  const auction = (overrides = {}) => ({
    carId: { createdBy: ownerId },
    createdAt: minutesAgo(10),
    endsAt: new Date(Date.now() + 60 * 60_000),
    status: 'live',
    ...overrides,
  });

  test('the owner may cancel inside the window; strangers and expired windows are refused', () => {
    assert.doesNotThrow(() => assertOwnerSelfAuctionCancellationAllowed(auction(), owner));
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(auction(), stranger), (e) => e.status === 403);
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(auction(), null), (e) => e.status === 403);
    const old = auction({ createdAt: new Date(Date.now() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 1000) });
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(old, owner), (e) => e.status === 403 && /window expired/i.test(e.message));
  });

  test('finished, cancelled or time-expired auctions cannot be cancelled', () => {
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(auction({ status: 'sold' }), owner), (e) => e.status === 400);
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(auction({ status: 'cancelled' }), owner), (e) => e.status === 400);
    assert.throws(() => assertOwnerSelfAuctionCancellationAllowed(auction({ endsAt: minutesAgo(1) }), owner), (e) => e.status === 400);
  });

  test('the middleware lets admins through and forwards owner refusals', async () => {
    assert.equal(await run(enforceAuctionCancellationWindow, { auction: auction(), user: admin }), null);
    assert.equal(await run(enforceAuctionCancellationWindow, { auction: auction(), user: owner }), null);
    const err = await run(enforceAuctionCancellationWindow, { auction: auction(), user: stranger });
    assert.equal(err.status, 403);
    assert.equal((await run(enforceAuctionCancellationWindow, { auction: null, user: owner })).status, 404);
  });
});

describe('car edit and delete rules (pure)', () => {
  const car = (overrides = {}) => ({ createdBy: ownerId, createdAt: minutesAgo(10), ...overrides });

  test('owners may edit description and images only, capped at the image limit', async () => {
    assert.equal(await run(enforceCarEditPermissions, { car: car(), user: owner, body: { description: 'x', images: ['a'] } }), null);
    const forbidden = await run(enforceCarEditPermissions, { car: car(), user: owner, body: { make: 'BMW' } });
    assert.equal(forbidden.status, 403);
    assert.match(forbidden.message, /make/);
    const tooMany = await run(enforceCarEditPermissions, { car: car(), user: owner, body: { images: Array(MAX_LISTING_IMAGES + 1).fill('k') } });
    assert.equal(tooMany.status, 400);
    assert.equal((await run(enforceCarEditPermissions, { car: car(), user: stranger, body: { description: 'x' } })).status, 403);
    assert.equal(await run(enforceCarEditPermissions, { car: car(), user: admin, body: { make: 'BMW' } }), null);
  });

  test('owners may delete inside the window, admins always, strangers never', async () => {
    assert.equal(await run(enforceCarDeleteWindow, { car: car(), user: owner }), null);
    const late = car({ createdAt: new Date(Date.now() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 1000) });
    assert.equal((await run(enforceCarDeleteWindow, { car: late, user: owner })).status, 403);
    assert.equal(await run(enforceCarDeleteWindow, { car: late, user: admin }), null);
    assert.equal((await run(enforceCarDeleteWindow, { car: car(), user: stranger })).status, 403);
  });
});

describe('ticket type gating (createTicket)', () => {
  let db;
  let seller;
  let winner;
  let other;
  let car;

  before(async () => {
    db = await startTestDb();
  });
  after(async () => {
    await db.stop();
  });
  beforeEach(async () => {
    await db.reset();
    [seller, winner, other] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    car = await makeCar(seller);
  });

  const open = (user, body) => call(createTicket, { user, body });
  /** Backdates an auction past the self-cancel window (raw update: timestamps would refuse). */
  const backdate = (auction) =>
    Auction.collection.updateOne({ _id: auction._id }, { $set: { createdAt: new Date(Date.now() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 60_000) } });

  test('a general ticket needs no auction; a second active one of the same type is refused', async () => {
    const first = await open(other, { type: 'other', reason: 'Hello' });
    assert.equal(first.status, 201);
    assert.equal(first.body.status, 'open');
    assert.equal(await ServiceTicket.countDocuments(), 1);
    assert.equal((await open(other, { type: 'other', reason: 'Again' })).status, 409);
    assert.equal((await open(other, { type: 'fraud_or_scam', reason: 'Different type' })).status, 201);
  });

  test('owner-only types: strangers are refused, and an auction stop inside the window needs no ticket', async () => {
    const auction = await makeAuction(car);
    const body = { type: 'request_auction_stop', auctionId: String(auction._id), reason: 'Stop it' };
    assert.equal((await open(other, body)).status, 403);
    const early = await open(seller, body);
    assert.equal(early.status, 400);
    assert.match(early.body.message, /no ticket needed/);
    await backdate(auction);
    const late = await open(seller, body);
    assert.equal(late.status, 201);
    assert.equal(String(late.body.carId), String(car._id));
    assert.equal((await open(seller, { type: 'request_car_removal', carId: String(car._id), reason: 'Remove' })).status, 201);
  });

  test('corrections tied to a car must come from its owner; ended auctions accept only no-completion reports', async () => {
    assert.equal((await open(other, { type: 'incorrect_car_details', carId: String(car._id), reason: 'Wrong year' })).status, 403);
    assert.equal((await open(seller, { type: 'incorrect_car_details', carId: String(car._id), reason: 'Wrong year' })).status, 201);
    const ended = await makeAuction(car, { status: 'ended', endsAt: new Date(Date.now() - 60_000) });
    assert.equal((await open(other, { type: 'fraud_or_scam', auctionId: String(ended._id), reason: 'Scam' })).status, 403);
  });

  test('no-completion: only after the end, only by seller or winner, once each, targeting the other party', async () => {
    const live = await makeAuction(car);
    const liveBody = { type: 'no_completion_of_deal', auctionId: String(live._id), reason: 'Ghosted' };
    assert.equal((await open(winner, liveBody)).status, 400);

    const sold = await makeAuction(await makeCar(seller), { status: 'sold', endsAt: new Date(Date.now() - 60_000), winnerUserId: winner._id });
    await recordBid(sold, winner, 1200);
    const body = { type: 'no_completion_of_deal', auctionId: String(sold._id), reason: 'Ghosted' };
    assert.equal((await open(other, body)).status, 403);

    const byWinner = await open(winner, body);
    assert.equal(byWinner.status, 201);
    assert.equal(String(byWinner.body.targetUserId), String(seller._id));
    assert.equal((await open(winner, body)).status, 409);

    const bySeller = await open(seller, body);
    assert.equal(bySeller.status, 201);
    assert.equal(String(bySeller.body.targetUserId), String(winner._id));
  });

  test('a missing auction or car answers 404, a malformed id 400', async () => {
    assert.equal((await open(other, { type: 'other', auctionId: '6ad4ec35f44cb5e27755bd99', reason: 'x' })).status, 404);
    assert.equal((await open(other, { type: 'other', carId: '6ad4ec35f44cb5e27755bd99', reason: 'x' })).status, 404);
    assert.equal((await open(other, { type: 'other', auctionId: 'nope', reason: 'x' })).status, 400);
    assert.equal(await Car.countDocuments(), 1);
  });
});
