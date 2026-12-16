/**
 * The bidding rules, in one place for the API and the client. Ported from
 * server/src/constants/auctionPolicy.js.
 *
 * Prices on the wire and in these helpers are whole shekels. The database stores
 * agorot (integers); the API converts at its edge with the helpers at the bottom.
 */
import type { AuctionStatus } from './enums.ts';

/** Owner self-service cancel window, measured from auction creation. */
export const OWNER_AUCTION_SELF_CANCEL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Anti-sniping: a valid bid inside the final window pushes the end time out by the
 * extension, so a last-second bid can always be answered.
 */
export const ANTI_SNIPING_WINDOW_MS = 5 * 60 * 1000;
export const ANTI_SNIPING_EXTENSION_MS = 5 * 60 * 1000;

/**
 * Most times one auction may be extended (24 x 5 minutes = 2 extra hours). Without a
 * ceiling two bidders can keep a listing open indefinitely.
 */
export const MAX_ANTI_SNIPING_EXTENSIONS = 24;

/** A bid must beat the current price by at least this fraction of it (rounded up). */
export const MIN_BID_INCREMENT_RATIO = 0.02;

/** Largest bid the API accepts, in shekels. Catches typos such as an extra zero. */
export const MAX_BID_AMOUNT = 10_000_000;

/**
 * A bid more than this many times the current price, and more than
 * LARGE_BID_MIN_JUMP shekels above it, has to be confirmed before it is placed. It is
 * almost always a slip of the finger, and a bid cannot be taken back.
 */
export const LARGE_BID_RATIO = 3;
export const LARGE_BID_MIN_JUMP = 10_000;

/** Length of an auction created without an explicit end time. */
export const DEFAULT_AUCTION_DURATION_MS = 3 * 60 * 60 * 1000;

/** Longest auction a seller may schedule. */
export const MAX_AUCTION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

/** Photos a listing may carry. */
export const MAX_LISTING_IMAGES = 10;
/**
 * The suspension reason of a new listing that an administrator has not approved yet.
 * Such an auction is held like any suspended one, and is also hidden from everyone but
 * its seller and the administrators.
 */
export const PENDING_REVIEW_REASON = 'PENDING_REVIEW';

/**
 * The suspension reason of an auction the risk engine stopped by itself, because it
 * found a bidder tied to the seller. An administrator resumes or cancels it.
 */
export const RISK_HOLD_REASON = 'RISK_HOLD';

/** A car cannot go to auction without at least this many photos. */
export const MIN_LISTING_IMAGES = 1;

/** Statuses an auction never leaves on its own. */
export const AUCTION_FINAL_STATUSES = ['ended', 'sold', 'cancelled'] as const satisfies readonly AuctionStatus[];

/**
 * Statuses the automatic finalizer must never turn into 'sold' or 'ended': the two
 * final outcomes, a cancelled auction (cancellation is final even with earlier bids),
 * and an admin-paused auction (bidders could not compete while it was paused).
 */
export const NON_FINALIZABLE_STATUSES = [
  'ended',
  'sold',
  'cancelled',
  'paused',
] as const satisfies readonly AuctionStatus[];

/** Statuses the public list never shows. */
export const AUCTION_HIDDEN_STATUSES = ['cancelled', 'draft'] as const satisfies readonly AuctionStatus[];

/** Smallest acceptable bid, in shekels, for an auction at the given price. */
export function minimumNextBid(currentPrice: number): number {
  const base = Number(currentPrice) || 0;
  return base + Math.ceil(base * MIN_BID_INCREMENT_RATIO);
}

/** True when a bid (or an automatic maximum) of this amount needs the bidder's explicit confirmation. */
export function isLargeBid(amount: number, currentPrice: number): boolean {
  return amount > currentPrice * LARGE_BID_RATIO && amount - currentPrice > LARGE_BID_MIN_JUMP;
}

export const AGOROT_PER_SHEKEL = 100;

export function shekelsToAgorot(shekels: number): number {
  return Math.round(shekels * AGOROT_PER_SHEKEL);
}

export function agorotToShekels(agorot: number): number {
  return agorot / AGOROT_PER_SHEKEL;
}
