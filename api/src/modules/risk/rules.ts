/**
 * What the risk engine looks for in an auction. Pure: facts in, findings out.
 *
 * The thing being guarded against is shill bidding: a seller (or a friend) bidding on
 * the seller's own car to push the price up, with no intention of buying. No single
 * pattern proves it, and honest bidders produce the same patterns all the time, so
 * each rule is given a weight that says how much it means on its own:
 *
 * - A bidder using the seller's own device is as close to proof as it gets (CRITICAL).
 * - Two bidders on one auction using one device are one person bidding twice (HIGH).
 * - A bidder at the seller's address, a bidder who only ever bids on one seller's cars
 *   and never wins, several accounts on one device: worth a look (MEDIUM).
 * - Two bidders trading bids back and forth is what a real contest looks like too (LOW).
 *
 * See `score.ts` for how findings add up to what happens to an account.
 */
import type { FraudSeverity, FraudSignalType, TraceKind } from '../../db/schema.ts';

/** Bids on an auction before the pattern rule looks at it. */
export const PATTERN_MIN_BIDS = 10;
/** Two bidders holding at least this share of an auction's bids. */
export const PATTERN_PAIR_SHARE = 0.8;
/** Or taking the lead from each other at least this many times. */
export const PATTERN_MIN_TURNS = 8;

/** Auctions of one seller a bidder took part in before the shill profile applies. */
export const SHILL_MIN_SELLER_AUCTIONS = 5;
/** And those being at least this share of all the auctions they bid on. */
export const SHILL_MIN_SELLER_SHARE = 0.8;

/** Accounts on one device before it is reported. */
export const DEVICE_MIN_ACCOUNTS = 3;

/** One bid, whoever typed it or had the system place it for them. */
export interface BidFact {
  userId: string;
}

export interface LinkFact {
  a: string;
  b: string;
  kind: TraceKind;
}

/** How a bidder's activity is spread over sellers. */
export interface BidderHistory {
  userId: string;
  /** Distinct auctions of this auction's seller the bidder bid on. */
  auctionsWithSeller: number;
  /** Distinct auctions the bidder bid on, any seller. */
  auctionsTotal: number;
  /** Auctions of this seller the bidder won. */
  winsWithSeller: number;
}

export interface AuctionFacts {
  auctionId: string;
  sellerId: string;
  /** Oldest first. */
  bids: BidFact[];
  /** Links between any two of the seller and the bidders. */
  links: LinkFact[];
  histories: BidderHistory[];
}

export interface Finding {
  type: FraudSignalType;
  severity: FraudSeverity;
  userIds: string[];
  /** The same finding always gets the same key, so it is recorded once. */
  dedupeKey: string;
  details: Record<string, unknown>;
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** What an account told the site about who it is, as opposed to where it was seen from. */
const IDENTITY_KINDS: ReadonlySet<TraceKind> = new Set<TraceKind>(['business', 'document']);

function sellerLinks({ auctionId, sellerId, bids, links }: AuctionFacts): Finding[] {
  const bidders = new Set(bids.map((bid) => bid.userId));
  const shared = new Map<string, Set<TraceKind>>();
  for (const link of links) {
    const other = link.a === sellerId ? link.b : link.b === sellerId ? link.a : null;
    if (other === null || !bidders.has(other)) continue;
    shared.set(other, (shared.get(other) ?? new Set()).add(link.kind));
  }
  return [...shared].map(([bidderId, kinds]) => {
    const sameDevice = kinds.has('device');
    const sameIdentity = [...kinds].some((kind) => IDENTITY_KINDS.has(kind));
    // A shared address may be a household or a workplace. A shared device, business
    // number or identity document is the same person or the same firm.
    const strong = sameDevice || sameIdentity;
    return {
      type: 'SELLER_BIDDER_LINK',
      severity: strong ? 'CRITICAL' : 'MEDIUM',
      userIds: [sellerId, bidderId],
      dedupeKey: `seller-bidder:${auctionId}:${bidderId}:${sameDevice ? 'device' : sameIdentity ? 'identity' : 'ip'}`,
      details: { shared: [...kinds].sort() },
    };
  });
}

function linkedBidders({ auctionId, sellerId, bids, links }: AuctionFacts): Finding[] {
  const bidders = new Set(bids.map((bid) => bid.userId));
  // One finding for each pair, whatever they share.
  const pairs = new Map<string, { a: string; b: string; kinds: Set<TraceKind> }>();
  for (const link of links) {
    if (link.kind === 'ip' || link.a === sellerId || link.b === sellerId) continue;
    if (!bidders.has(link.a) || !bidders.has(link.b)) continue;
    const key = pairKey(link.a, link.b);
    const pair = pairs.get(key) ?? { a: link.a, b: link.b, kinds: new Set<TraceKind>() };
    pairs.set(key, { ...pair, kinds: pair.kinds.add(link.kind) });
  }
  return [...pairs].map(([key, pair]) => ({
    type: 'LINKED_BIDDERS',
    severity: 'HIGH',
    userIds: [pair.a, pair.b],
    dedupeKey: `linked-bidders:${auctionId}:${key}`,
    details: { shared: [...pair.kinds].sort() },
  }));
}

function biddingPattern({ auctionId, bids }: AuctionFacts): Finding[] {
  if (bids.length < PATTERN_MIN_BIDS) return [];

  const counts = new Map<string, number>();
  const turns = new Map<string, number>();
  bids.forEach((bid, index) => {
    counts.set(bid.userId, (counts.get(bid.userId) ?? 0) + 1);
    const previous = bids[index - 1];
    if (previous && previous.userId !== bid.userId) {
      const key = pairKey(previous.userId, bid.userId);
      turns.set(key, (turns.get(key) ?? 0) + 1);
    }
  });

  const findings = new Map<string, Finding>();
  const report = (a: string, b: string) => {
    const key = pairKey(a, b);
    const pairBids = (counts.get(a) ?? 0) + (counts.get(b) ?? 0);
    findings.set(key, {
      type: 'SUSPICIOUS_BIDDING_PATTERN',
      severity: 'LOW',
      userIds: [a, b].sort(),
      dedupeKey: `pattern:${auctionId}:${key}`,
      details: {
        bids: bids.length,
        pairBids,
        share: Math.round((pairBids / bids.length) * 100) / 100,
        turns: turns.get(key) ?? 0,
      },
    });
  };

  const [first, second] = [...counts].sort((x, y) => y[1] - x[1]);
  if (first && second && (first[1] + second[1]) / bids.length >= PATTERN_PAIR_SHARE) report(first[0], second[0]);
  for (const [key, count] of turns) {
    if (count < PATTERN_MIN_TURNS) continue;
    const [a, b] = key.split(':') as [string, string];
    report(a, b);
  }
  return [...findings.values()];
}

function shillProfile({ auctionId, sellerId, histories }: AuctionFacts): Finding[] {
  return histories
    .filter(
      (history) =>
        history.auctionsWithSeller >= SHILL_MIN_SELLER_AUCTIONS &&
        history.auctionsWithSeller / Math.max(1, history.auctionsTotal) >= SHILL_MIN_SELLER_SHARE &&
        history.winsWithSeller === 0
    )
    .map((history) => ({
      type: 'SHILL_BIDDING_RISK',
      severity: 'MEDIUM',
      userIds: [sellerId, history.userId],
      // About the pair, not the auction: it is one finding however many auctions follow.
      dedupeKey: `shill:${sellerId}:${history.userId}`,
      details: {
        auctionsWithSeller: history.auctionsWithSeller,
        auctionsTotal: history.auctionsTotal,
        winsWithSeller: history.winsWithSeller,
        noticedOnAuction: auctionId,
      },
    }));
}

/** Everything the rules find in one auction. */
export function evaluateAuction(facts: AuctionFacts): Finding[] {
  if (facts.bids.length === 0) return [];
  return [...sellerLinks(facts), ...linkedBidders(facts), ...biddingPattern(facts), ...shillProfile(facts)];
}

/**
 * Several accounts that gave the same business number or sent in the same identity
 * document. On its own it may be innocent (two partners of one firm), so it asks for a
 * look; it becomes serious through the auction rules, when the two meet in one auction.
 */
export function evaluateIdentity(kind: 'business' | 'document', value: string, userIds: string[]): Finding | null {
  if (userIds.length < 2) return null;
  return {
    type: 'SHARED_IDENTITY',
    // The same paper proving two different people is not something partners do.
    severity: kind === 'document' ? 'HIGH' : 'MEDIUM',
    userIds,
    dedupeKey: `identity:${kind}:${value}`,
    details: { shared: kind, accounts: userIds.length },
  };
}

/** Several accounts on one device. */
export function evaluateDevice(deviceId: string, userIds: string[]): Finding | null {
  if (userIds.length < DEVICE_MIN_ACCOUNTS) return null;
  return {
    type: 'MANY_ACCOUNTS_ONE_DEVICE',
    severity: 'MEDIUM',
    userIds,
    dedupeKey: `device:${deviceId}`,
    details: { deviceId, accounts: userIds.length },
  };
}
