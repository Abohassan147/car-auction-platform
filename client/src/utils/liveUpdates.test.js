/**
 * The rules for applying live messages to what a page shows: a page never goes back
 * in time, whatever order messages and responses arrive in.
 * Run with: npm test (vitest).
 */
import { afterEach, describe, expect, test } from 'vitest';
import { deriveState } from './auctionStatus';
import { applyAuctionMessage, applyListMessage, isBehind, mergeBids } from './liveUpdates';
import { resetServerClock, serverNow, setServerTime } from './serverClock';

const auction = (overrides = {}) => ({
  _id: 'a1',
  id: 'a1',
  status: 'live',
  currentPrice: 1000,
  bidsCount: 2,
  endsAt: '2026-11-16T12:00:00.000Z',
  buyNowPrice: 5000,
  reserveMet: false,
  carId: { make: 'Toyota' },
  ...overrides,
});

describe('applyAuctionMessage', () => {
  test('a bid updates the price, the count, the end time and what depends on them', () => {
    const next = applyAuctionMessage(auction(), {
      auctionId: 'a1',
      currentPrice: 1500,
      bidsCount: 3,
      endsAt: '2026-11-16T12:02:00.000Z',
      reserveMet: true,
      buyNowPrice: null,
      extended: true,
      serverTime: 123,
    });
    expect(next).toMatchObject({
      currentPrice: 1500,
      bidsCount: 3,
      endsAt: '2026-11-16T12:02:00.000Z',
      reserveMet: true,
      buyNowPrice: null,
      status: 'live',
    });
    // Everything the message does not mention stays, and nothing foreign is copied in.
    expect(next.carId).toEqual({ make: 'Toyota' });
    expect(next).not.toHaveProperty('serverTime');
    expect(next).not.toHaveProperty('extended');
  });

  test('a message about another auction, or none, changes nothing', () => {
    const shown = auction();
    expect(applyAuctionMessage(shown, { auctionId: 'other', currentPrice: 9 })).toBe(shown);
    expect(applyAuctionMessage(shown, null)).toBe(shown);
    expect(applyAuctionMessage(null, { auctionId: 'a1' })).toBeNull();
  });

  test('an older message does not undo a newer state', () => {
    const shown = auction({ bidsCount: 5, currentPrice: 2000 });
    expect(applyAuctionMessage(shown, { auctionId: 'a1', bidsCount: 4, currentPrice: 1800 })).toBe(shown);
    // The same count again (a message already reflected by a reload) is harmless.
    expect(applyAuctionMessage(shown, { auctionId: 'a1', bidsCount: 5, currentPrice: 2000 })).toEqual(shown);
  });

  test('an auction that is over stays over', () => {
    const sold = auction({ status: 'sold', bidsCount: 3, currentPrice: 5000 });
    // A bid message that was still on its way when the car was bought outright.
    expect(applyAuctionMessage(sold, { auctionId: 'a1', bidsCount: 3, currentPrice: 1500 })).toBe(sold);
    expect(applyAuctionMessage(sold, { auctionId: 'a1', status: 'live', endsAt: 'x' })).toBe(sold);
  });

  test('the end of an auction is applied', () => {
    const next = applyAuctionMessage(auction(), {
      auctionId: 'a1',
      status: 'sold',
      hasWinner: true,
      currentPrice: 1000,
      bidsCount: 2,
      buyNowPrice: null,
    });
    expect(next).toMatchObject({ status: 'sold', hasWinner: true, buyNowPrice: null });
    expect(applyAuctionMessage(auction(), { auctionId: 'a1', status: 'cancelled' }).status).toBe('cancelled');
  });
});

describe('bids taken out after an account was banned', () => {
  const shown = { _id: 'a1', status: 'live', currentPrice: 2500, bidsCount: 4 };

  test('a lower count is refused from an ordinary message, as going back in time', () => {
    expect(applyAuctionMessage(shown, { auctionId: 'a1', currentPrice: 1600, bidsCount: 2 })).toBe(shown);
  });

  test('the same numbers marked as voided are the newer ones, on a page and on a card', () => {
    const message = { auctionId: 'a1', currentPrice: 1600, bidsCount: 2, voided: true };
    expect(applyAuctionMessage(shown, message)).toMatchObject({ currentPrice: 1600, bidsCount: 2, status: 'live' });
    expect(applyListMessage([shown], message)[0]).toMatchObject({ currentPrice: 1600, bidsCount: 2 });
  });

  test('it still cannot reopen an auction that is over', () => {
    const over = { ...shown, status: 'sold' };
    expect(applyAuctionMessage(over, { auctionId: 'a1', currentPrice: 1600, bidsCount: 2, voided: true })).toBe(over);
  });
});

describe('isBehind', () => {
  test('fewer bids, or running when the page already shows the end, is behind', () => {
    expect(isBehind(auction({ bidsCount: 3 }), { bidsCount: 2, status: 'live' })).toBe(true);
    expect(isBehind(auction({ status: 'sold' }), { bidsCount: 2, status: 'live' })).toBe(true);
    expect(isBehind(auction({ bidsCount: 3 }), { bidsCount: 3, status: 'live' })).toBe(false);
    expect(isBehind(auction({ bidsCount: 3 }), { bidsCount: 4, status: 'sold' })).toBe(false);
    expect(isBehind(null, { bidsCount: 0 })).toBe(false);
  });
});

describe('mergeBids', () => {
  const mine = { _id: 'b1', id: 'b1', amount: 1100, bidderTag: 'AAAA', isOwn: true };
  const theirs = { _id: 'b2', id: 'b2', amount: 1200, bidderTag: 'BBBB', isOwn: false };

  test('new bids are added highest first; known ones are not duplicated', () => {
    const merged = mergeBids([theirs, mine], [
      { _id: 'b2', id: 'b2', amount: 1200, bidderTag: 'BBBB' },
      { _id: 'b3', id: 'b3', amount: 1500, bidderTag: 'CCCC' },
    ]);
    expect(merged.map((bid) => bid.id)).toEqual(['b3', 'b2', 'b1']);
    expect(merged[0].isOwn).toBe(false);
  });

  test('a pushed bid with the viewer’s label on this auction is marked as their own', () => {
    // Their automatic bid, placed by the server while they were outbid.
    const merged = mergeBids([theirs, mine], [
      { _id: 'b3', id: 'b3', amount: 1500, bidderTag: 'BBBB', automatic: false },
      { _id: 'b4', id: 'b4', amount: 1530, bidderTag: 'AAAA', automatic: true },
    ]);
    expect(merged.map((bid) => [bid.id, bid.isOwn])).toEqual([
      ['b4', true],
      ['b3', false],
      ['b2', false],
      ['b1', true],
    ]);
  });

  test('a visitor who has not bid owns nothing', () => {
    const merged = mergeBids([theirs], [{ _id: 'b3', id: 'b3', amount: 1500, bidderTag: 'BBBB' }]);
    expect(merged.every((bid) => bid.isOwn === false)).toBe(true);
  });

  test('nothing new returns the same list', () => {
    const list = [theirs, mine];
    expect(mergeBids(list, [])).toBe(list);
    expect(mergeBids(list, undefined)).toBe(list);
    expect(mergeBids(list, [{ id: 'b1', amount: 1100, bidderTag: 'AAAA' }])).toBe(list);
  });
});

describe('applyListMessage', () => {
  test('only the card the message is about changes', () => {
    const cards = [auction(), auction({ _id: 'a2', id: 'a2' })];
    const next = applyListMessage(cards, { auctionId: 'a2', currentPrice: 1700, bidsCount: 3 });
    expect(next[0]).toBe(cards[0]);
    expect(next[1]).toMatchObject({ id: 'a2', currentPrice: 1700, bidsCount: 3 });
  });

  test('a message about a card that is not on the page leaves the list untouched', () => {
    const cards = [auction()];
    expect(applyListMessage(cards, { auctionId: 'zz', currentPrice: 1 })).toBe(cards);
  });
});

describe('server clock', () => {
  afterEach(() => resetServerClock());

  test('the time follows the server, not this computer', () => {
    expect(Math.abs(serverNow() - Date.now())).toBeLessThan(50);
    // This computer is two minutes ahead of the server.
    setServerTime(Date.now() - 120000);
    expect(Math.abs(serverNow() - (Date.now() - 120000))).toBeLessThan(50);
    setServerTime(NaN);
    setServerTime(undefined);
    expect(Math.abs(serverNow() - (Date.now() - 120000))).toBeLessThan(50);
  });

  test('an auction is live or over by the server’s clock', () => {
    const endsInOneMinute = {
      status: 'live',
      startsAt: new Date(Date.now() - 3600000).toISOString(),
      endsAt: new Date(Date.now() + 60000).toISOString(),
    };
    expect(deriveState(endsInOneMinute)).toBe('live');
    // The server is two minutes ahead: for it, the auction is already over.
    setServerTime(Date.now() + 120000);
    expect(deriveState(endsInOneMinute)).toBe('ended');
  });
});
