/**
 * The pure schedule and formatting helpers extracted from the create-auction page.
 * Run with: npm test (vitest).
 */
import { describe, expect, test } from 'vitest';
import { durationPartsToMinutes, minutesToDHm, normalizeDurationPart, splitMinutes, toDateOrNull, toLocalInputValue } from './datetime';
import { formatNumber, parseNumber } from './format';
import { formatDuration, formatCountdown, formatDateTime } from './formatTime';
import { DEFAULT_POLICY, mergePolicy, minimumNextBid, isWithinCancelWindow } from '../constants/auctionPolicy';

describe('durations', () => {
  test('splitMinutes and durationPartsToMinutes are inverses, with hours/minutes clamped', () => {
    expect(splitMinutes(1500)).toEqual({ days: 1, hours: 1, minutes: 0 });
    expect(durationPartsToMinutes({ days: 1, hours: 1, minutes: 0 })).toBe(1500);
    expect(durationPartsToMinutes({ days: 0, hours: 30, minutes: 99 })).toBe(23 * 60 + 59);
    expect(normalizeDurationPart('abc')).toBe(0);
    expect(normalizeDurationPart(-5)).toBe(0);
  });

  test('minutesToDHm reads naturally', () => {
    expect(minutesToDHm(0)).toBe('0 minutes');
    expect(minutesToDHm(61)).toBe('1 hour 1 minute');
    expect(minutesToDHm(2 * 1440 + 180)).toBe('2 days 3 hours');
  });

  test('formatDuration switches to days past 24 hours', () => {
    expect(formatDuration(3 * 60_000 + 5000)).toBe('0h 3m 5s');
    expect(formatDuration(26 * 3_600_000)).toBe('1d 2h');
    expect(formatDuration(-1)).toBe('');
  });

  test('formatCountdown says ended once the target passed', () => {
    const t = (key) => key;
    const now = Date.parse('2026-10-27T12:00:00Z');
    expect(formatCountdown('2026-10-27T12:01:30Z', t, now)).toBe('0h 1m 30s');
    expect(formatCountdown('2026-10-27T11:59:59Z', t, now)).toBe('home.ended');
  });
});

describe('dates and numbers', () => {
  test('toDateOrNull and toLocalInputValue', () => {
    expect(toDateOrNull('garbage')).toBeNull();
    expect(toDateOrNull('')).toBeNull();
    const d = new Date(2026, 9, 27, 9, 5);
    expect(toLocalInputValue(d)).toBe('2026-10-27T09:05');
    expect(toLocalInputValue('nope')).toBe('');
  });

  test('formatDateTime never renders Invalid Date', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not a date')).toBe('—');
    expect(formatDateTime('2026-10-27T12:00:00Z', 'en-US')).toMatch(/2026/);
  });

  test('formatNumber and parseNumber round trip', () => {
    expect(formatNumber('1234567')).toBe('1,234,567');
    expect(parseNumber('1,234,567')).toBe('1234567');
    expect(formatNumber('abc')).toBe('');
    expect(parseNumber(null)).toBe('');
  });
});

describe('policy', () => {
  test('minimumNextBid rounds the increment up and follows the served ratio', () => {
    expect(minimumNextBid(1000)).toBe(1020);
    expect(minimumNextBid(1001)).toBe(1001 + Math.ceil(1001 * 0.02));
    expect(minimumNextBid(undefined)).toBe(0);
    expect(minimumNextBid(1000, 0.05)).toBe(1050);
  });

  test('isWithinCancelWindow', () => {
    const now = Date.now();
    expect(isWithinCancelWindow(new Date(now - 1000), now)).toBe(true);
    expect(isWithinCancelWindow(new Date(now - DEFAULT_POLICY.ownerSelfCancelWindowMs - 1), now)).toBe(false);
    expect(isWithinCancelWindow(new Date(now - 10_000), now, 5000)).toBe(false);
    expect(isWithinCancelWindow('garbage', now)).toBe(false);
  });

  test('mergePolicy takes only known, finite, non-negative numbers over the defaults', () => {
    expect(mergePolicy(null)).toEqual(DEFAULT_POLICY);
    const merged = mergePolicy({ maxListingImages: 12, minBidIncrementRatio: 'abc', ownerSelfCancelWindowMs: -1, extra: 7 });
    expect(merged.maxListingImages).toBe(12);
    expect(merged.minBidIncrementRatio).toBe(DEFAULT_POLICY.minBidIncrementRatio);
    expect(merged.ownerSelfCancelWindowMs).toBe(DEFAULT_POLICY.ownerSelfCancelWindowMs);
    expect('extra' in merged).toBe(false);
  });
});
