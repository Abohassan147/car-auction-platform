import { isFinalState } from './auctionStatus';
import { idOf, sameId } from './ids';

/**
 * Applying what the server pushes over the live connection to what a page already
 * shows. Kept free of React so the rules can be tested on their own.
 *
 * Messages and HTTP responses can arrive in either order. The rule that keeps the
 * page from going backwards: the number of bids on an auction only grows, and an
 * auction that is over stays over. The one exception is marked by the server: a
 * message with `voided` says bids were taken out (their account was banned), so the
 * lower count and price it carries are the newer ones.
 */

/** The auction fields a pushed message may carry. */
const LIVE_FIELDS = ['status', 'currentPrice', 'bidsCount', 'endsAt', 'reserveMet', 'buyNowPrice', 'hasWinner'];

/**
 * True when `incoming` describes an earlier moment of the auction than `current`.
 * @param {object|null} current - What the page shows.
 * @param {object} incoming - A response or a message about the same auction.
 * @returns {boolean}
 */
export function isBehind(current, incoming) {
  if (!current || !incoming) return false;
  if (Number.isFinite(incoming.bidsCount) && incoming.bidsCount < (current.bidsCount || 0)) return true;
  if (isFinalState(current.status) && incoming.status && !isFinalState(incoming.status)) return true;
  return false;
}

/**
 * The auction with a pushed message applied. Returns the same object when the message
 * is about another auction or is older than what is shown.
 * @param {object|null} auction
 * @param {object} message - 'auction:bid', 'auction:state' or 'list:update' data.
 * @returns {object|null}
 */
export function applyAuctionMessage(auction, message) {
  if (!auction || !message || !sameId(idOf(auction), message.auctionId)) return auction;
  if (!message.voided && isBehind(auction, message)) return auction;
  // A message without a status (a bid) cannot reopen an auction that already closed.
  if (isFinalState(auction.status) && !message.status) return auction;
  const next = { ...auction };
  for (const field of LIVE_FIELDS) {
    if (message[field] !== undefined) next[field] = message[field];
  }
  return next;
}

/**
 * The bid history with newly pushed bids added, highest first. Bids already in the
 * list are left alone. A pushed bid does not say whose it is; it is marked as the
 * viewer's own when it carries the label the viewer's earlier bids on this auction
 * carry.
 * @param {object[]} bids
 * @param {object[]} [incoming]
 * @returns {object[]}
 */
export function mergeBids(bids, incoming = []) {
  if (!Array.isArray(incoming) || incoming.length === 0) return bids;
  const known = new Set(bids.map(idOf));
  const ownTag = bids.find((bid) => bid.isOwn)?.bidderTag || null;
  const fresh = incoming
    .filter((bid) => !known.has(idOf(bid)))
    .map((bid) => ({ ...bid, isOwn: ownTag !== null && bid.bidderTag === ownTag }));
  if (fresh.length === 0) return bids;
  return [...fresh, ...bids].sort((a, b) => b.amount - a.amount);
}

/**
 * A list of auction cards with a pushed message applied to the card it is about.
 * Returns the same array when no card changed, so React skips the render.
 * @param {object[]} items
 * @param {object} message - 'list:update' data.
 * @returns {object[]}
 */
export function applyListMessage(items, message) {
  let changed = false;
  const next = items.map((item) => {
    const updated = applyAuctionMessage(item, message);
    if (updated !== item) changed = true;
    return updated;
  });
  return changed ? next : items;
}
