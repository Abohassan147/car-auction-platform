/**
 * What the auction page tells the viewer as things happen: nothing on first load, a
 * new bid once, a price said aloud not too often, the end moving, where they stand.
 * Run with: npx vitest run src/pages/auction-detail/liveSignals.test.js
 */
import { describe, expect, test } from 'vitest';
import {
  ANNOUNCE_GAP_MS,
  LAST_MINUTE_MS,
  announcementDelay,
  connectionStatus,
  depositStage,
  endTimeExtended,
  formatMonthYear,
  highestBid,
  isLastMinute,
  newBidIds,
  shareMethod,
  viewerStanding,
} from './liveSignals';

const bid = (id, amount, overrides = {}) => ({ _id: id, id, amount, bidderTag: 'AAAA', isOwn: false, ...overrides });

describe('newBidIds', () => {
  test('nothing is new on the first load', () => {
    expect(newBidIds(null, [bid('b1', 1000), bid('b2', 1100)])).toEqual([]);
    expect(newBidIds(undefined, [bid('b1', 1000)])).toEqual([]);
  });

  test('only bids the page has not shown before are new', () => {
    const seen = new Set(['b1', 'b2']);
    expect(newBidIds(seen, [bid('b3', 1200), bid('b2', 1100), bid('b1', 1000)])).toEqual(['b3']);
    expect(newBidIds(seen, [bid('b4', 1300), bid('b3', 1200), bid('b2', 1100)])).toEqual(['b4', 'b3']);
  });

  test('the same list again (a re-render, a refresh that changed nothing) has nothing new', () => {
    const list = [bid('b2', 1100), bid('b1', 1000)];
    const seen = new Set(['b1', 'b2']);
    expect(newBidIds(seen, list)).toEqual([]);
    expect(newBidIds(seen, [...list])).toEqual([]);
    // A shorter list (the history is cut at its highest bids) is not news either.
    expect(newBidIds(seen, [bid('b2', 1100)])).toEqual([]);
  });

  test('the first bid on an auction that had none is new', () => {
    expect(newBidIds(new Set(), [bid('b1', 1000)])).toEqual(['b1']);
  });

  test('a bid known only by `id`, a repeated one and a broken one are handled', () => {
    const seen = new Set(['b1']);
    expect(newBidIds(seen, [{ id: 'b2', amount: 5 }, { id: 'b2', amount: 5 }, { amount: 9 }, null])).toEqual(['b2']);
    expect(newBidIds(seen, undefined)).toEqual([]);
  });
});

describe('announcementDelay', () => {
  test('the first price is said at once', () => {
    expect(announcementDelay(null, 1000)).toBe(0);
    expect(announcementDelay(undefined, 1000)).toBe(0);
  });

  test('a second one within five seconds waits for the rest of them', () => {
    expect(ANNOUNCE_GAP_MS).toBe(5000);
    expect(announcementDelay(10000, 10001)).toBe(4999);
    expect(announcementDelay(10000, 12000)).toBe(3000);
    expect(announcementDelay(10000, 14999)).toBe(1);
  });

  test('after five seconds it is due again', () => {
    expect(announcementDelay(10000, 15000)).toBe(0);
    expect(announcementDelay(10000, 60000)).toBe(0);
  });

  test('a clock that jumped back does not silence the page', () => {
    expect(announcementDelay(10000, 9000)).toBe(0);
  });

  test('the gap can be chosen', () => {
    expect(announcementDelay(0, 500, 1000)).toBe(500);
    expect(announcementDelay(0, 1000, 1000)).toBe(0);
  });
});

describe('endTimeExtended', () => {
  const noon = '2026-11-16T12:00:00.000Z';
  const twoPast = '2026-11-16T12:02:00.000Z';

  test('a later end on a live auction is an extension', () => {
    expect(endTimeExtended(noon, twoPast, 'live')).toBe(true);
    expect(endTimeExtended(new Date(noon), new Date(twoPast).getTime(), 'live')).toBe(true);
  });

  test('the same end, or an earlier one, is not', () => {
    expect(endTimeExtended(noon, noon, 'live')).toBe(false);
    expect(endTimeExtended(twoPast, noon, 'live')).toBe(false);
    // The same moment written differently.
    expect(endTimeExtended(noon, '2026-11-16T14:00:00.000+02:00', 'live')).toBe(false);
  });

  test('nothing to compare with (first load) is not', () => {
    expect(endTimeExtended(null, twoPast, 'live')).toBe(false);
    expect(endTimeExtended(undefined, twoPast, 'live')).toBe(false);
    expect(endTimeExtended(noon, null, 'live')).toBe(false);
    expect(endTimeExtended('not a date', twoPast, 'live')).toBe(false);
  });

  test('only while the auction is live', () => {
    // A seller or an administrator rescheduling an auction that has not started.
    expect(endTimeExtended(noon, twoPast, 'upcoming')).toBe(false);
    expect(endTimeExtended(noon, twoPast, 'ended')).toBe(false);
    expect(endTimeExtended(noon, twoPast, 'paused')).toBe(false);
  });
});

describe('viewerStanding', () => {
  const mine = (id, amount) => bid(id, amount, { isOwn: true, bidderTag: 'MINE' });

  test('the highest bid is theirs: leading', () => {
    const bids = [mine('b3', 1300), bid('b2', 1200), mine('b1', 1000)];
    expect(viewerStanding({ signedIn: true, state: 'live', bids })).toBe('leading');
    // Whatever order the list is in.
    expect(viewerStanding({ signedIn: true, state: 'live', bids: [...bids].reverse() })).toBe('leading');
  });

  test('they bid and someone else is higher: outbid', () => {
    const bids = [bid('b3', 1300), mine('b2', 1200), bid('b1', 1000)];
    expect(viewerStanding({ signedIn: true, state: 'live', bids })).toBe('outbid');
  });

  test('they have not bid: nothing to say', () => {
    expect(viewerStanding({ signedIn: true, state: 'live', bids: [bid('b1', 1000)] })).toBeNull();
    expect(viewerStanding({ signedIn: true, state: 'live', bids: [] })).toBeNull();
    expect(viewerStanding({ signedIn: true, state: 'live', bids: undefined })).toBeNull();
  });

  test('their bids dropped out of the history but their maximum is stored: outbid', () => {
    const bids = [bid('b9', 9000), bid('b8', 8000)];
    expect(viewerStanding({ signedIn: true, state: 'live', bids, myMaxAmount: 5000 })).toBe('outbid');
    expect(viewerStanding({ signedIn: true, state: 'live', bids, myMaxAmount: null })).toBeNull();
    expect(viewerStanding({ signedIn: true, state: 'live', bids, myMaxAmount: 0 })).toBeNull();
  });

  test('a visitor, or an auction that is not live, gets no banner', () => {
    const bids = [mine('b1', 1000)];
    expect(viewerStanding({ signedIn: false, state: 'live', bids })).toBeNull();
    for (const state of ['upcoming', 'paused', 'ended', 'sold', 'cancelled']) {
      expect(viewerStanding({ signedIn: true, state, bids })).toBeNull();
    }
  });
});

describe('highestBid', () => {
  test('the highest amount wins; an empty list has none', () => {
    expect(highestBid([bid('b1', 1000), bid('b3', 1300), bid('b2', 1200)]).id).toBe('b3');
    expect(highestBid([])).toBeNull();
    expect(highestBid(undefined)).toBeNull();
  });
});

describe('connectionStatus', () => {
  test('connected: live, for an auction that is running or about to', () => {
    for (const state of ['live', 'upcoming', 'paused']) {
      expect(connectionStatus({ state, connected: true, realtimeEnabled: true })).toBe('live');
    }
  });

  test('a live auction whose connection is down: reconnecting', () => {
    expect(connectionStatus({ state: 'live', connected: false, realtimeEnabled: true })).toBe('reconnecting');
  });

  test('a server without a live connection: refreshed on a timer, never "reconnecting"', () => {
    expect(connectionStatus({ state: 'live', connected: false, realtimeEnabled: false })).toBe('polling');
    // "Connected" cannot be true there; if it ever were, it would not be believed.
    expect(connectionStatus({ state: 'live', connected: true, realtimeEnabled: false })).toBe('polling');
  });

  test('no chip once the auction is over', () => {
    for (const state of ['ended', 'sold', 'cancelled']) {
      expect(connectionStatus({ state, connected: true, realtimeEnabled: true })).toBeNull();
      expect(connectionStatus({ state, connected: false, realtimeEnabled: true })).toBeNull();
      expect(connectionStatus({ state, connected: false, realtimeEnabled: false })).toBeNull();
    }
  });

  test('no chip promising a refresh that does not happen', () => {
    // Without a connection only a live auction is asked for again.
    expect(connectionStatus({ state: 'upcoming', connected: false, realtimeEnabled: true })).toBeNull();
    expect(connectionStatus({ state: 'paused', connected: false, realtimeEnabled: false })).toBeNull();
    expect(connectionStatus({ state: null, connected: true, realtimeEnabled: true })).toBeNull();
  });
});

describe('isLastMinute', () => {
  test('from one minute left down to the end, not after it', () => {
    expect(LAST_MINUTE_MS).toBe(60000);
    expect(isLastMinute(60001)).toBe(false);
    expect(isLastMinute(60000)).toBe(true);
    expect(isLastMinute(1)).toBe(true);
    expect(isLastMinute(0)).toBe(false);
    expect(isLastMinute(-5000)).toBe(false);
    expect(isLastMinute(NaN)).toBe(false);
    expect(isLastMinute(90000, 120000)).toBe(true);
  });
});

describe('depositStage', () => {
  const deposit = (overrides = {}) => ({ required: true, amount: 500, held: false, hasCard: true, ...overrides });

  test('no deposit asked for', () => {
    expect(depositStage({ signedIn: true, deposit: null })).toBe('none');
    expect(depositStage({ signedIn: true, deposit: deposit({ required: false }) })).toBe('none');
    expect(depositStage({ signedIn: false, deposit: deposit({ required: false }) })).toBe('none');
  });

  test('a visitor is told before registering, whatever the rest says', () => {
    expect(depositStage({ signedIn: false, deposit: deposit({ hasCard: false }) })).toBe('visitor');
  });

  test('signed in without a card: a card comes first', () => {
    expect(depositStage({ signedIn: true, deposit: deposit({ hasCard: false }) })).toBe('needsCard');
  });

  test('signed in with a card: the first bid places the deposit', () => {
    expect(depositStage({ signedIn: true, deposit: deposit() })).toBe('ready');
    // A server that does not say: let it refuse the bid itself.
    expect(depositStage({ signedIn: true, deposit: { required: true, amount: 500, held: false } })).toBe('ready');
  });

  test('a deposit already in place needs nothing more, card or not', () => {
    expect(depositStage({ signedIn: true, deposit: deposit({ held: true }) })).toBe('held');
    expect(depositStage({ signedIn: true, deposit: deposit({ held: true, hasCard: false }) })).toBe('held');
  });
});

describe('shareMethod', () => {
  test('the share sheet when the browser has one, else the clipboard, else the old way', () => {
    expect(shareMethod({ share: () => {}, clipboard: { writeText: () => {} } })).toBe('native');
    expect(shareMethod({ clipboard: { writeText: () => {} } })).toBe('clipboard');
    expect(shareMethod({})).toBe('legacy');
    expect(shareMethod(undefined)).toBe('legacy');
    expect(shareMethod({ share: true })).toBe('legacy');
  });
});

describe('formatMonthYear', () => {
  test('month and year in the language asked for', () => {
    expect(formatMonthYear('2024-03-15T10:00:00.000Z', 'en')).toBe('March 2024');
    expect(formatMonthYear('2024-03-15T10:00:00.000Z', 'he')).toContain('2024');
    expect(formatMonthYear('2024-03-15T10:00:00.000Z', 'he')).not.toContain('March');
    // Arabic keeps the digits the prices use.
    expect(formatMonthYear('2024-03-15T10:00:00.000Z', 'ar')).toContain('2024');
  });

  test('nothing for a missing or invalid date', () => {
    expect(formatMonthYear(null, 'en')).toBe('');
    expect(formatMonthYear(undefined, 'en')).toBe('');
    expect(formatMonthYear('', 'en')).toBe('');
    expect(formatMonthYear('not a date', 'en')).toBe('');
  });

  test('an unknown language falls back instead of failing', () => {
    expect(formatMonthYear('2024-03-15T10:00:00.000Z', 'not_a_locale!')).toContain('2024');
  });
});
