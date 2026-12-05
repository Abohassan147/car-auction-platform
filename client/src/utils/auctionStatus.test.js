/**
 * The one client-side auction state derivation.
 * Run with: npm test (vitest).
 */
import { describe, expect, test } from 'vitest';
import { AUCTION_STATE_TONES, deriveState, getAuctionStatusLabel, isFinalState } from './auctionStatus';

const NOW = Date.parse('2026-10-27T12:00:00Z');
const minutes = (n) => new Date(NOW + n * 60_000).toISOString();

describe('deriveState', () => {
  test.each([
    ['sold stays sold even past the end', { status: 'sold', startsAt: minutes(-120), endsAt: minutes(-60) }, 'sold'],
    ['cancelled stays cancelled', { status: 'cancelled', startsAt: minutes(-120), endsAt: minutes(60) }, 'cancelled'],
    ['stored ended', { status: 'ended', startsAt: minutes(-120), endsAt: minutes(60) }, 'ended'],
    ['live whose end time passed is ended before the cron catches up', { status: 'live', startsAt: minutes(-120), endsAt: minutes(-1) }, 'ended'],
    ['suspended is paused, never live', { status: 'live', isSuspended: true, startsAt: minutes(-10), endsAt: minutes(60) }, 'paused'],
    ['stored paused', { status: 'paused', startsAt: minutes(-10), endsAt: minutes(60) }, 'paused'],
    ['upcoming before the start', { status: 'upcoming', startsAt: minutes(10), endsAt: minutes(70) }, 'upcoming'],
    ['draft before the start', { status: 'draft', startsAt: minutes(10), endsAt: minutes(70) }, 'upcoming'],
    ['upcoming whose start passed is live', { status: 'upcoming', startsAt: minutes(-1), endsAt: minutes(70) }, 'live'],
    ['live between start and end', { status: 'live', startsAt: minutes(-1), endsAt: minutes(70) }, 'live'],
    ['no timestamps: trust the stored status direction', { status: 'live' }, 'upcoming'],
  ])('%s', (_name, auction, expected) => {
    expect(deriveState(auction, NOW)).toBe(expected);
  });

  test('null auction is upcoming (nothing to show yet)', () => {
    expect(deriveState(null, NOW)).toBe('upcoming');
  });

  test('the clock argument drives the result: the same auction flips as time passes', () => {
    const auction = { status: 'upcoming', startsAt: minutes(5), endsAt: minutes(10) };
    expect(deriveState(auction, NOW)).toBe('upcoming');
    expect(deriveState(auction, NOW + 6 * 60_000)).toBe('live');
    expect(deriveState(auction, NOW + 11 * 60_000)).toBe('ended');
  });
});

describe('state helpers', () => {
  test('isFinalState', () => {
    expect(['ended', 'sold', 'cancelled'].every(isFinalState)).toBe(true);
    expect(['live', 'upcoming', 'paused'].some(isFinalState)).toBe(false);
  });

  test('every state has a label and a tone', () => {
    const t = (key) => key;
    for (const state of ['live', 'upcoming', 'ended', 'sold', 'paused', 'cancelled', 'draft']) {
      expect(getAuctionStatusLabel(state, t)).not.toBe(state);
      expect(AUCTION_STATE_TONES[state]).toBeTruthy();
    }
    expect(getAuctionStatusLabel('weird', t)).toBe('weird');
  });
});
