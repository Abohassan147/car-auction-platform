/**
 * Pins the public auction list query plan (services/auctionQuery.js), extracted from
 * listAuctions in the phase-7 refactor.
 * Also pins the auction status derivation shared by the bid, ticket, message and
 * watchlist controllers (services/auctionStatus.js).
 *
 * Run with: npm test (node --test). No database needed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const {
  AUCTION_SORT_VALUES,
  buildAuctionSort,
  buildAuctionListQuery,
  buildStatusFilter,
  buildPriceFilter,
  parseLotSearch,
} = await import('../src/services/auctionQuery.js');
const { effectiveAuctionStatus, isAuctionOver, isDueToGoLive } = await import('../src/services/auctionStatus.js');
const { safeUserRegex } = await import('../src/utils/regex.js');
const { schemas } = await import('../src/middlewares/validation.js');

const NOW = new Date('2026-10-27T12:00:00Z');
const deps = { now: NOW, makeRegex: safeUserRegex };

describe('auctionQuery.buildAuctionSort', () => {
  test('every value Joi accepts maps to a real sort (the old handler ignored five of them)', () => {
    for (const value of AUCTION_SORT_VALUES) {
      const { error } = schemas.auctionQuery.validate({ sort: value });
      assert.equal(error, undefined, `${value} should pass the query schema`);
    }
    assert.deepEqual(buildAuctionSort('oldest'), { createdAt: 1 });
    assert.deepEqual(buildAuctionSort('price-asc'), { currentPrice: 1 });
    assert.deepEqual(buildAuctionSort('price_asc'), { currentPrice: 1 });
    assert.deepEqual(buildAuctionSort('price-desc'), { currentPrice: -1 });
    assert.deepEqual(buildAuctionSort('newest'), { createdAt: -1 });
    assert.deepEqual(buildAuctionSort('ending-soon'), { endsAt: 1 });
    assert.deepEqual(buildAuctionSort(undefined), { endsAt: 1 });
    assert.deepEqual(buildAuctionSort('garbage'), { endsAt: 1 });
  });
});

describe('auctionQuery.buildStatusFilter', () => {
  test('hides cancelled and draft whatever is asked for', () => {
    assert.deepEqual(buildStatusFilter(undefined, NOW), { status: { $nin: ['cancelled', 'draft'] } });
    assert.deepEqual(buildStatusFilter('cancelled', NOW), { status: '__none__' });
    assert.deepEqual(buildStatusFilter('draft', NOW), { status: '__none__' });
  });

  test('live, upcoming, ended and sold translate to status plus time windows', () => {
    assert.deepEqual(buildStatusFilter('live', NOW), {
      status: 'live', startsAt: { $lte: NOW }, endsAt: { $gt: NOW }, isSuspended: { $ne: true },
    });
    assert.deepEqual(buildStatusFilter('upcoming', NOW), { status: { $nin: ['cancelled', 'draft'] }, startsAt: { $gt: NOW } });
    assert.deepEqual(buildStatusFilter('sold', NOW), { status: 'sold' });
    assert.deepEqual(buildStatusFilter('paused', NOW), { status: 'paused' });
    const ended = buildStatusFilter('ended', NOW);
    assert.deepEqual(ended.$or, [{ status: { $in: ['ended', 'sold'] } }, { endsAt: { $lte: NOW } }]);
  });
});

describe('auctionQuery search and price', () => {
  test('a lot token searches the auction id and skips the car filter', () => {
    assert.equal(parseLotSearch('Lot #646B2B'), '646b2b');
    assert.equal(parseLotSearch('#abcd'), 'abcd');
    assert.equal(parseLotSearch('toyota'), null);
    const plan = buildAuctionListQuery({ q: 'lot 646b2b', category: '6ad4ec35f44cb5e27755bd13' }, deps);
    assert.equal(plan.carFilter, null);
    assert.equal(plan.lotSearch, '646b2b');
    assert.equal(plan.filter.$expr.$regexMatch.regex, '646b2b');
  });

  test('text search uses the text index from three characters and an escaped regex below', () => {
    const long = buildAuctionListQuery({ q: 'audi' }, deps);
    assert.deepEqual(long.carFilter, { $text: { $search: 'audi' } });
    const short = buildAuctionListQuery({ q: 'a(' }, deps);
    assert.ok(short.carFilter.$or[0].make instanceof RegExp);
    assert.equal(short.carFilter.$or[0].make.source, 'a\\(');
    assert.ok(short.carFilter.$or[0].make.test('A(udi'));
  });

  test('category alone still yields a car filter; price bounds ignore junk', () => {
    const plan = buildAuctionListQuery({ category: '6ad4ec35f44cb5e27755bd13', minPrice: '1000', maxPrice: 'abc' }, deps);
    assert.deepEqual(plan.carFilter, { categoryId: '6ad4ec35f44cb5e27755bd13' });
    assert.deepEqual(plan.filter.currentPrice, { $gte: 1000 });
    assert.equal(buildPriceFilter({}), null);
    assert.deepEqual(buildPriceFilter({ minPrice: 5, maxPrice: 50 }), { currentPrice: { $gte: 5, $lte: 50 } });
  });
});

describe('auctionStatus', () => {
  const minutes = (n) => new Date(NOW.getTime() + n * 60_000);

  test('isAuctionOver: final outcomes, or an end time in the past', () => {
    assert.equal(isAuctionOver({ status: 'sold' }, NOW), true);
    assert.equal(isAuctionOver({ status: 'live', endsAt: minutes(-1) }, NOW), true);
    assert.equal(isAuctionOver({ status: 'live', endsAt: minutes(1) }, NOW), false);
    assert.equal(isAuctionOver(null, NOW), false);
  });

  test('isDueToGoLive: only draft/upcoming between start and end', () => {
    assert.equal(isDueToGoLive({ status: 'upcoming', startsAt: minutes(-5), endsAt: minutes(60) }, NOW), true);
    assert.equal(isDueToGoLive({ status: 'upcoming', startsAt: minutes(5), endsAt: minutes(60) }, NOW), false);
    assert.equal(isDueToGoLive({ status: 'live', startsAt: minutes(-5), endsAt: minutes(60) }, NOW), false);
    assert.equal(isDueToGoLive({ status: 'draft', startsAt: minutes(-90), endsAt: minutes(-30) }, NOW), false);
  });

  test('effectiveAuctionStatus follows the same precedence as the client card', () => {
    assert.equal(effectiveAuctionStatus({ status: 'sold', endsAt: minutes(-1) }, NOW), 'sold');
    assert.equal(effectiveAuctionStatus({ status: 'cancelled' }, NOW), 'cancelled');
    assert.equal(effectiveAuctionStatus({ status: 'live', isSuspended: true, endsAt: minutes(10) }, NOW), 'paused');
    assert.equal(effectiveAuctionStatus({ status: 'live', endsAt: minutes(-1) }, NOW), 'ended');
    assert.equal(effectiveAuctionStatus({ status: 'upcoming', startsAt: minutes(-1), endsAt: minutes(10) }, NOW), 'live');
    assert.equal(effectiveAuctionStatus({ status: 'upcoming', startsAt: minutes(1), endsAt: minutes(10) }, NOW), 'upcoming');
  });
});
