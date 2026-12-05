/**
 * URL <-> filter state round trip for the auctions list.
 * Run with: npm test (vitest).
 */
import { describe, expect, test } from 'vitest';
import {
  DEFAULT_AUCTION_FILTERS,
  buildAuctionApiParams,
  buildAuctionsPath,
  filtersToSearchParams,
  parseFiltersFromSearchParams,
} from './useAuctionFilters';

describe('parseFiltersFromSearchParams', () => {
  test('empty params give the defaults', () => {
    expect(parseFiltersFromSearchParams(new URLSearchParams())).toEqual(DEFAULT_AUCTION_FILTERS);
  });

  test('unknown status and sort values fall back instead of leaking to the API', () => {
    const parsed = parseFiltersFromSearchParams(new URLSearchParams('status=cancelled&sort=bogus'));
    expect(parsed.status).toBe('live');
    expect(parsed.sort).toBe('ending');
  });

  test('reads every supported key', () => {
    const parsed = parseFiltersFromSearchParams(new URLSearchParams('status=ended&search=audi&category=abc&minBid=10&maxBid=99&sort=price_desc'));
    expect(parsed).toEqual({ status: 'ended', q: 'audi', category: 'abc', minPrice: '10', maxPrice: '99', sort: 'price_desc' });
  });
});

describe('round trip', () => {
  test.each([
    { status: 'live', q: '', category: '', minPrice: '', maxPrice: '', sort: 'ending' },
    { status: 'upcoming', q: 'golf', category: 'cat1', minPrice: '5', maxPrice: '', sort: 'newest' },
    { status: 'ended', q: 'lot #abcd', category: '', minPrice: '', maxPrice: '20000', sort: 'price_asc' },
  ])('filters -> params -> filters is the identity: %o', (filters) => {
    const params = filtersToSearchParams(filters, new URLSearchParams());
    expect(parseFiltersFromSearchParams(params)).toEqual(filters);
  });

  test('defaults are dropped from the URL and stale keys are removed when cleared', () => {
    const prev = new URLSearchParams('search=old&category=c&minBid=1&maxBid=2&sort=newest');
    const params = filtersToSearchParams(DEFAULT_AUCTION_FILTERS, prev);
    expect(params.toString()).toBe('status=live');
    expect(buildAuctionsPath(DEFAULT_AUCTION_FILTERS)).toBe('/auctions?status=live');
    expect(buildAuctionsPath({ ...DEFAULT_AUCTION_FILTERS, status: 'ended', sort: 'price_desc' })).toBe('/auctions?status=ended&sort=price_desc');
  });
});

describe('buildAuctionApiParams', () => {
  test('omits empty values and always sends a sort', () => {
    expect(buildAuctionApiParams(DEFAULT_AUCTION_FILTERS)).toEqual({
      status: 'live', q: undefined, category: undefined, minPrice: undefined, maxPrice: undefined, sort: 'ending',
    });
    expect(buildAuctionApiParams({ ...DEFAULT_AUCTION_FILTERS, minPrice: '0', q: 'x' })).toMatchObject({ minPrice: '0', q: 'x' });
  });
});
