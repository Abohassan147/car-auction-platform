/**
 * Pure builders for the public auction list (GET /auctions). listAuctions used to
 * assemble the Mongo filter, the car sub-filter and the sort inline in one 140-line
 * handler, which made the sort bug below invisible: Joi accepted eight sort values
 * and the handler recognised three, so "oldest" or "price-asc" silently sorted by
 * end time. Everything here is testable without a database.
 */
import { AUCTION_HIDDEN_STATUSES } from '../constants/auctionPolicy.js';

/** Matches "Lot #646b2b", "#646b2b" or a bare 4-12 hex-digit id fragment. */
const LOT_TOKEN_REGEX = /^(?:lot\s*)?#?([0-9a-fA-F]{4,12})$/i;

/** Sort values the list accepts (also the Joi whitelist) and what each one means. */
export const AUCTION_SORT_OPTIONS = {
  ending: { endsAt: 1 },
  'ending-soon': { endsAt: 1 },
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  price_asc: { currentPrice: 1 },
  'price-asc': { currentPrice: 1 },
  price_desc: { currentPrice: -1 },
  'price-desc': { currentPrice: -1 },
};

export const AUCTION_SORT_VALUES = Object.keys(AUCTION_SORT_OPTIONS);

/**
 * Maps a sort query value onto a Mongo sort spec. Unknown or missing values sort by
 * soonest end, the list's default.
 * @param {string|undefined} sort
 * @returns {Record<string, 1|-1>}
 */
export function buildAuctionSort(sort) {
  return { ...(AUCTION_SORT_OPTIONS[sort] || AUCTION_SORT_OPTIONS.ending) };
}

/**
 * Extracts the lot-number token from a free-text search, or null when the query is
 * an ordinary text search.
 * @param {string|undefined} q
 * @returns {string|null}
 */
export function parseLotSearch(q) {
  const cleaned = String(q || '').trim();
  const match = cleaned.match(LOT_TOKEN_REGEX);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Builds the status/time part of the auction filter. Cancelled and draft auctions are
 * never exposed by the public list, whatever status is asked for.
 * @param {string|undefined} status - Requested status filter.
 * @param {Date} now
 * @returns {object} Mongo filter fragment.
 */
export function buildStatusFilter(status, now) {
  const hidden = { $nin: AUCTION_HIDDEN_STATUSES };
  switch (status) {
    case 'live':
      return { status: 'live', startsAt: { $lte: now }, endsAt: { $gt: now }, isSuspended: { $ne: true } };
    case 'ended':
      return { status: hidden, $or: [{ status: { $in: ['ended', 'sold'] } }, { endsAt: { $lte: now } }] };
    case 'sold':
      return { status: 'sold' };
    case 'upcoming':
      return { status: hidden, startsAt: { $gt: now } };
    case 'paused':
      return { status: 'paused' };
    default:
      if (status && AUCTION_HIDDEN_STATUSES.includes(status)) {
        // Hidden statuses are admin-only views; the public endpoint returns nothing.
        return { status: '__none__' };
      }
      return { status: hidden };
  }
}

/**
 * Builds the car-side filter (text/regex search and category) that is resolved to a
 * set of car ids before the auction query runs. Empty when nothing restricts the car.
 * Queries shorter than three characters use a safe regex instead of the text index.
 * @param {{q?: string, category?: string}} params
 * @param {(value: string) => RegExp} makeRegex - Escaping regex factory (see utils/regex.js).
 * @returns {object} Mongo filter for the Car collection, possibly empty.
 */
export function buildCarFilter({ q, category }, makeRegex) {
  const carFilter = {};
  const cleaned = String(q || '').trim();
  if (cleaned.length >= 3) {
    carFilter.$text = { $search: cleaned };
  } else if (cleaned.length) {
    const regex = makeRegex(cleaned);
    carFilter.$or = [{ make: regex }, { model: regex }, { description: regex }, { plateNumber: regex }];
  }
  if (category) carFilter.categoryId = category;
  return carFilter;
}

/**
 * Builds the price range filter, ignoring non-numeric bounds.
 * @param {{minPrice?: string|number, maxPrice?: string|number}} params
 * @returns {object|null} `{ currentPrice: {...} }` or null when no bound applies.
 */
export function buildPriceFilter({ minPrice, maxPrice }) {
  const range = {};
  const min = Number(minPrice);
  const max = Number(maxPrice);
  if (minPrice !== undefined && minPrice !== '' && Number.isFinite(min)) range.$gte = min;
  if (maxPrice !== undefined && maxPrice !== '' && Number.isFinite(max)) range.$lte = max;
  return Object.keys(range).length ? { currentPrice: range } : null;
}

/**
 * Assembles the complete list query plan from the validated query string.
 * The controller resolves `carFilter` to ids (one database round trip) and merges
 * them into `filter.carId` before running the auction query.
 * @param {{status?: string, q?: string, sort?: string, category?: string, minPrice?: *, maxPrice?: *}} query
 * @param {{now?: Date, makeRegex: (value: string) => RegExp}} deps
 * @returns {{filter: object, carFilter: object|null, sort: object, lotSearch: string|null}}
 */
export function buildAuctionListQuery(query, { now = new Date(), makeRegex }) {
  const filter = buildStatusFilter(query.status, now);
  const lotSearch = parseLotSearch(query.q);
  let carFilter = null;

  if (lotSearch) {
    // Filter by auctions whose ObjectId string contains the searched token.
    filter.$expr = {
      $regexMatch: { input: { $toString: '$_id' }, regex: lotSearch, options: 'i' },
    };
  } else {
    const built = buildCarFilter(query, makeRegex);
    if (Object.keys(built).length) carFilter = built;
  }

  const price = buildPriceFilter(query);
  if (price) Object.assign(filter, price);

  return { filter, carFilter, sort: buildAuctionSort(query.sort), lotSearch };
}
