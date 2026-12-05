/**
 * The risk rules on their own: which facts produce which findings, how findings add
 * up to a score, and what the score does to an account.
 */
import { describe, expect, test } from 'vitest';
import { LARGE_BID_MIN_JUMP, LARGE_BID_RATIO, isLargeBid } from '@shared';
import {
  DEVICE_MIN_ACCOUNTS,
  PATTERN_MIN_BIDS,
  evaluateAuction,
  evaluateDevice,
  type AuctionFacts,
} from '../src/modules/risk/rules.ts';
import { ENGINE_REASON, nextStatus, riskScore, statusForScore } from '../src/modules/risk/score.ts';
import { linkableAddress } from '../src/modules/risk/traces.ts';

const AUCTION = 'auction-1';
const SELLER = 'seller';
const [A, B, C] = ['bidder-a', 'bidder-b', 'bidder-c'];

const facts = (overrides: Partial<AuctionFacts> = {}): AuctionFacts => ({
  auctionId: AUCTION,
  sellerId: SELLER,
  bids: [{ userId: A }, { userId: B }],
  links: [],
  histories: [],
  ...overrides,
});
const turns = (first: string, second: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({ userId: i % 2 === 0 ? first : second }));

describe('seller and bidder', () => {
  test('a bidder on the seller’s device is critical; at the seller’s address, worth a look', () => {
    const findings = evaluateAuction(
      facts({
        links: [
          { a: A, b: SELLER, kind: 'device' },
          { a: A, b: SELLER, kind: 'ip' },
          { a: B, b: SELLER, kind: 'ip' },
        ],
      })
    );
    expect(findings).toEqual([
      {
        type: 'SELLER_BIDDER_LINK',
        severity: 'CRITICAL',
        userIds: [SELLER, A],
        dedupeKey: `seller-bidder:${AUCTION}:${A}:device`,
        details: { shared: ['device', 'ip'] },
      },
      {
        type: 'SELLER_BIDDER_LINK',
        severity: 'MEDIUM',
        userIds: [SELLER, B],
        dedupeKey: `seller-bidder:${AUCTION}:${B}:ip`,
        details: { shared: ['ip'] },
      },
    ]);
  });

  test('a link to someone who did not bid on this auction is not about this auction', () => {
    expect(evaluateAuction(facts({ links: [{ a: C, b: SELLER, kind: 'device' }] }))).toEqual([]);
  });

  test('an auction nobody bid on has nothing to find', () => {
    expect(evaluateAuction(facts({ bids: [], links: [{ a: A, b: SELLER, kind: 'device' }] }))).toEqual([]);
  });
});

describe('bidders on one auction', () => {
  test('two of them on one device are reported; sharing an address is not', () => {
    const findings = evaluateAuction(
      facts({
        links: [
          { a: A, b: B, kind: 'device' },
          { a: A, b: B, kind: 'ip' },
        ],
      })
    );
    expect(findings).toEqual([
      {
        type: 'LINKED_BIDDERS',
        severity: 'HIGH',
        userIds: [A, B],
        dedupeKey: `linked-bidders:${AUCTION}:${A}:${B}`,
        details: { shared: ['device'] },
      },
    ]);
    expect(evaluateAuction(facts({ links: [{ a: A, b: B, kind: 'ip' }] }))).toEqual([]);
  });

  test('the same pair gets the same key whichever way round the link is', () => {
    const [one] = evaluateAuction(facts({ links: [{ a: B, b: A, kind: 'device' }] }));
    expect(one!.dedupeKey).toBe(`linked-bidders:${AUCTION}:${A}:${B}`);
  });
});

describe('bidding pattern', () => {
  test('two bidders trading most of the bids is noted, at low weight', () => {
    const findings = evaluateAuction(facts({ bids: turns(A, B, 10) }));
    expect(findings).toEqual([
      {
        type: 'SUSPICIOUS_BIDDING_PATTERN',
        severity: 'LOW',
        userIds: [A, B],
        dedupeKey: `pattern:${AUCTION}:${A}:${B}`,
        details: { bids: 10, pairBids: 10, share: 1, turns: 9 },
      },
    ]);
  });

  test('not before there are enough bids, and not when the bids are spread out', () => {
    expect(evaluateAuction(facts({ bids: turns(A, B, PATTERN_MIN_BIDS - 1) }))).toEqual([]);
    const spread = [A, B, C, 'd', 'e', A, B, C, 'd', 'e'].map((userId) => ({ userId }));
    expect(evaluateAuction(facts({ bids: spread }))).toEqual([]);
  });

  test('a pair taking turns many times is noted even among other bidders', () => {
    // A and B trade 10 bids (9 turns) among 16 bids: 62% of the bids, under the share rule.
    const bids = [...turns(A, B, 10), ...['c', 'd', 'e', 'f', 'g', 'h'].map((userId) => ({ userId }))];
    const findings = evaluateAuction(facts({ bids }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ userIds: [A, B], details: { share: 0.63, turns: 9 } });
  });

  test('a pair that both dominates and takes turns is one finding', () => {
    expect(evaluateAuction(facts({ bids: turns(A, B, 20) }))).toHaveLength(1);
  });
});

describe('shill profile', () => {
  const history = (auctionsWithSeller: number, auctionsTotal: number, winsWithSeller = 0) => ({
    userId: A,
    auctionsWithSeller,
    auctionsTotal,
    winsWithSeller,
  });

  test('a bidder who keeps bidding on one seller’s cars and never wins', () => {
    const findings = evaluateAuction(facts({ histories: [history(5, 6)] }));
    expect(findings).toEqual([
      {
        type: 'SHILL_BIDDING_RISK',
        severity: 'MEDIUM',
        userIds: [SELLER, A],
        dedupeKey: `shill:${SELLER}:${A}`,
        details: { auctionsWithSeller: 5, auctionsTotal: 6, winsWithSeller: 0, noticedOnAuction: AUCTION },
      },
    ]);
  });

  test('not a newcomer, not someone who also bids elsewhere, not a returning customer', () => {
    expect(evaluateAuction(facts({ histories: [history(4, 4)] }))).toEqual([]);
    expect(evaluateAuction(facts({ histories: [history(5, 10)] }))).toEqual([]);
    expect(evaluateAuction(facts({ histories: [history(8, 8, 1)] }))).toEqual([]);
  });
});

describe('devices', () => {
  test('several accounts on one device', () => {
    expect(evaluateDevice('dev-1', ['a', 'b'])).toBeNull();
    expect(DEVICE_MIN_ACCOUNTS).toBe(3);
    expect(evaluateDevice('dev-1', ['a', 'b', 'c'])).toEqual({
      type: 'MANY_ACCOUNTS_ONE_DEVICE',
      severity: 'MEDIUM',
      userIds: ['a', 'b', 'c'],
      dedupeKey: 'device:dev-1',
      details: { deviceId: 'dev-1', accounts: 3 },
    });
  });
});

describe('score and status', () => {
  test('each kind of signal counts once, at its most serious', () => {
    expect(riskScore([])).toBe(0);
    expect(riskScore([{ type: 'SUSPICIOUS_BIDDING_PATTERN', severity: 'LOW' }])).toBe(10);
    // Ten bidding contests are not ten times as suspicious as one.
    expect(riskScore(Array.from({ length: 10 }, () => ({ type: 'SUSPICIOUS_BIDDING_PATTERN', severity: 'LOW' })))).toBe(
      10
    );
    expect(
      riskScore([
        { type: 'SELLER_BIDDER_LINK', severity: 'MEDIUM' },
        { type: 'SELLER_BIDDER_LINK', severity: 'CRITICAL' },
        { type: 'SHILL_BIDDING_RISK', severity: 'MEDIUM' },
      ])
    ).toBe(100);
  });

  test('thresholds', () => {
    expect([0, 39, 40, 79, 80, 200].map(statusForScore)).toEqual([
      'ACTIVE',
      'ACTIVE',
      'LIMITED',
      'LIMITED',
      'UNDER_REVIEW',
      'UNDER_REVIEW',
    ]);
  });

  test('the engine restricts, and lifts only its own restrictions', () => {
    const active = { status: 'ACTIVE', statusReason: null } as const;
    expect(nextStatus(active, 10)).toBeNull();
    expect(nextStatus(active, 40)).toBe('LIMITED');
    expect(nextStatus(active, 80)).toBe('UNDER_REVIEW');

    const byEngine = { status: 'LIMITED', statusReason: ENGINE_REASON } as const;
    expect(nextStatus(byEngine, 40)).toBeNull();
    expect(nextStatus(byEngine, 90)).toBe('UNDER_REVIEW');
    expect(nextStatus(byEngine, 0)).toBe('ACTIVE');
    expect(nextStatus({ status: 'UNDER_REVIEW', statusReason: ENGINE_REASON }, 40)).toBe('LIMITED');

    // Limited by an administrator: the engine may tighten it but never loosens it.
    const byAdmin = { status: 'LIMITED', statusReason: 'Asked for documents' } as const;
    expect(nextStatus(byAdmin, 0)).toBeNull();
    expect(nextStatus(byAdmin, 80)).toBe('UNDER_REVIEW');
  });

  test('the engine never touches a suspended or banned account', () => {
    for (const status of ['SUSPENDED', 'BANNED'] as const) {
      expect(nextStatus({ status, statusReason: null }, 0)).toBeNull();
      expect(nextStatus({ status, statusReason: ENGINE_REASON }, 200)).toBeNull();
    }
  });
});

describe('addresses', () => {
  test('a public address is compared as it is; IPv6 by its network', () => {
    expect(linkableAddress('203.0.113.7')).toBe('203.0.113.7');
    expect(linkableAddress(' 203.0.113.7 ')).toBe('203.0.113.7');
    expect(linkableAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    // Two addresses of one home network.
    expect(linkableAddress('2a02:6680:1101:abcd:1111:2222:3333:4444')).toBe('2a02:6680:1101:abcd::/64');
    expect(linkableAddress('2A02:6680:1101:ABCD::1')).toBe('2a02:6680:1101:abcd::/64');
    expect(linkableAddress('2a02:6680:1101:abce::1')).not.toBe(linkableAddress('2a02:6680:1101:abcd::1'));
  });

  test('private, local and malformed addresses identify nobody', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.9',
      '192.168.1.20',
      '100.64.0.1',
      '169.254.1.1',
      '::1',
      '::ffff:127.0.0.1',
      'fe80::1',
      'fd00::1',
      'unknown',
      '',
      undefined,
      null,
    ]) {
      expect(linkableAddress(ip)).toBeNull();
    }
  });
});

describe('large bids', () => {
  test('far above the price in both ratio and amount needs confirming', () => {
    expect(LARGE_BID_RATIO).toBe(3);
    expect(LARGE_BID_MIN_JUMP).toBe(10_000);
    // An extra zero.
    expect(isLargeBid(500_000, 50_000)).toBe(true);
    // A strong but plausible bid.
    expect(isLargeBid(150_000, 50_000)).toBe(false);
    expect(isLargeBid(150_001, 50_000)).toBe(true);
    // A cheap lot: many times the price, but little money.
    expect(isLargeBid(9_000, 1_000)).toBe(false);
    expect(isLargeBid(11_000, 1_000)).toBe(false);
    expect(isLargeBid(11_001, 1_000)).toBe(true);
  });
});
