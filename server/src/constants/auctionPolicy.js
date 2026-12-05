/**
 * Owner self-service window from resource creation (auction cancel without ticket, ticket routing hints).
 * Car owner delete window in `enforceCarDeleteWindow` uses the same duration.
 */
export const OWNER_AUCTION_SELF_CANCEL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Anti-sniping: a valid bid placed within the final ANTI_SNIPING_WINDOW_MS of an
 * auction pushes the end time out by ANTI_SNIPING_EXTENSION_MS, keeping the
 * competition fair against last-second bids.
 */
export const ANTI_SNIPING_WINDOW_MS = 5 * 60 * 1000;
export const ANTI_SNIPING_EXTENSION_MS = 5 * 60 * 1000;

/**
 * A bid must beat the current price by at least this fraction of it (rounded up).
 * The client computes the same minimum for its placeholder; keep the two in sync.
 */
export const MIN_BID_INCREMENT_RATIO = 0.02;

/** Length of an auction created without an explicit end time. */
export const DEFAULT_AUCTION_DURATION_MS = 3 * 60 * 60 * 1000;

/** Longest auction a seller may schedule. */
export const MAX_AUCTION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

/** Photos a listing may carry (car images and auction media alike). */
export const MAX_LISTING_IMAGES = 10;

/** Images a support ticket may attach. */
export const MAX_TICKET_ATTACHMENTS = 5;

/**
 * Statuses an auction never leaves on its own. "Active" for ownership and plate-reuse
 * checks means "not in this list".
 */
export const AUCTION_FINAL_STATUSES = ['ended', 'sold', 'cancelled'];

/**
 * Statuses that the automatic finalizer must never turn into 'sold' or 'ended':
 * the two final outcomes themselves, a cancelled auction (cancellation is final even
 * if bids were placed before it), and an admin-paused auction (bidders could not
 * compete, so its end time passing proves nothing).
 */
export const NON_FINALIZABLE_STATUSES = ['ended', 'sold', 'cancelled', 'paused'];

/** Statuses the public list never shows, whatever filter is requested. */
export const AUCTION_HIDDEN_STATUSES = ['cancelled', 'draft'];

/**
 * Computes the smallest acceptable bid for an auction at its current price.
 * @param {number} currentPrice - Current (or start) price.
 * @returns {number}
 */
export function minimumNextBid(currentPrice) {
  const base = Number(currentPrice) || 0;
  return base + Math.ceil(base * MIN_BID_INCREMENT_RATIO);
}
