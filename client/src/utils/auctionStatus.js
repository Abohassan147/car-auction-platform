import { serverNow } from './serverClock';

/**
 * The one place the client turns an auction's stored status plus its timestamps into
 * the state it renders. Cards, the detail page, the list filters and the admin table
 * all used to carry their own copy of this comparison.
 */

/** States in which an auction accepts no more bids and never will. */
export const FINAL_AUCTION_STATES = ['ended', 'sold', 'cancelled'];

/**
 * Derives the effective lifecycle state of an auction from its status flags and
 * start/end timestamps. Stored outcomes (sold, cancelled) win; then a passed end
 * time means ended; a suspended or paused auction is paused; an auction whose
 * start time has not come is upcoming; a started one is live.
 *
 * @param {Object} auction - Auction with status, isSuspended, startsAt, endsAt.
 * @param {number} [now] - Clock to evaluate against (the server's clock by default).
 * @returns {('sold'|'ended'|'cancelled'|'paused'|'upcoming'|'live')}
 */
export function deriveState(auction, now = serverNow()) {
  if (!auction) return 'upcoming';
  const ends = auction.endsAt ? new Date(auction.endsAt).getTime() : null;
  const starts = auction.startsAt ? new Date(auction.startsAt).getTime() : null;
  const hasStarted = Boolean(starts) && now >= starts;
  const hasEnded = Boolean(ends) && now >= ends;

  if (auction.status === 'sold') return 'sold';
  if (auction.status === 'cancelled') return 'cancelled';
  if (auction.status === 'ended' || hasEnded) return 'ended';
  // Admin-suspended auctions must never render as live with a running countdown
  if (auction.isSuspended || auction.status === 'paused') return 'paused';
  if (!hasStarted) return 'upcoming';
  return 'live';
}

/**
 * True when the state is one of the final outcomes.
 * @param {string} state
 * @returns {boolean}
 */
export function isFinalState(state) {
  return FINAL_AUCTION_STATES.includes(state);
}

/**
 * Localized label for an auction state.
 * @param {string} state
 * @param {Function} t - i18next translate function.
 * @returns {string}
 */
export function getAuctionStatusLabel(state, t) {
  const labels = {
    live: t('nav.live'),
    upcoming: t('nav.upcoming'),
    ended: t('home.ended'),
    sold: t('auctionDetail.sold'),
    paused: t('admin.status.paused'),
    cancelled: t('admin.status.cancelled'),
    draft: t('admin.status.draft'),
  };
  return labels[state] || state;
}

/** Pill tone per auction state (see components/Pill.jsx). */
export const AUCTION_STATE_TONES = {
  live: 'emerald',
  upcoming: 'cyan',
  paused: 'amber',
  ended: 'slate',
  sold: 'emerald',
  cancelled: 'rose',
  draft: 'sky',
};
