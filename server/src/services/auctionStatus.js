/**
 * The one place that turns an auction's stored status plus its timestamps into the
 * state a caller should act on. Before this module the same comparisons were spelled
 * out in the bid, ticket, message and watchlist controllers and in the finalizer,
 * each with its own small differences.
 *
 * Pure: no database, no Express. The finalizer still owns the writes.
 */

/**
 * True once an auction is over for every purpose: it reached a final outcome, or its
 * end time passed (the cron may not have finalized it yet).
 * @param {{status?: string, endsAt?: Date|string}|null} auction
 * @param {Date|number} [now]
 * @returns {boolean}
 */
export function isAuctionOver(auction, now = Date.now()) {
  if (!auction) return false;
  if (auction.status === 'ended' || auction.status === 'sold') return true;
  if (!auction.endsAt) return false;
  return new Date(auction.endsAt).getTime() <= new Date(now).getTime();
}

/**
 * True while a stored draft/upcoming auction should already be live: its start time
 * passed and its end time has not.
 * @param {{status?: string, startsAt?: Date|string, endsAt?: Date|string}|null} auction
 * @param {Date|number} [now]
 * @returns {boolean}
 */
export function isDueToGoLive(auction, now = Date.now()) {
  if (!auction) return false;
  if (auction.status !== 'draft' && auction.status !== 'upcoming') return false;
  const t = new Date(now).getTime();
  const starts = auction.startsAt ? new Date(auction.startsAt).getTime() : NaN;
  const ends = auction.endsAt ? new Date(auction.endsAt).getTime() : NaN;
  return Number.isFinite(starts) && t >= starts && (!Number.isFinite(ends) || t < ends);
}

/**
 * The state an auction is effectively in right now, regardless of whether the cron
 * has caught up with it:
 * - 'sold' / 'cancelled' are stored outcomes and stay as they are;
 * - a suspended or paused auction is 'paused';
 * - an auction whose end time passed is 'ended' (or 'sold' if it already is);
 * - an upcoming/draft auction whose start time passed is 'live';
 * - otherwise the stored status.
 * @param {{status?: string, isSuspended?: boolean, startsAt?: Date|string, endsAt?: Date|string}|null} auction
 * @param {Date|number} [now]
 * @returns {string}
 */
export function effectiveAuctionStatus(auction, now = Date.now()) {
  if (!auction) return 'unknown';
  if (auction.status === 'sold' || auction.status === 'cancelled') return auction.status;
  if (auction.isSuspended || auction.status === 'paused') return 'paused';
  if (isAuctionOver(auction, now)) return 'ended';
  if (isDueToGoLive(auction, now)) return 'live';
  return auction.status || 'unknown';
}
