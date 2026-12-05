/**
 * The decisions behind what the auction page tells the viewer as things happen: which
 * bids are new, when to say a price aloud, whether the end moved, where the viewer
 * stands, how the page is kept current, what the deposit asks of them next.
 * Kept free of React and of the browser so the rules can be tested on their own.
 */

/** A screen reader hears a new price at most this often. */
export const ANNOUNCE_GAP_MS = 5000;
/** From here on the countdown reads as urgent. */
export const LAST_MINUTE_MS = 60 * 1000;
/** How long the "Time extended" note stays next to the countdown. */
export const EXTENDED_NOTE_MS = 6000;
/** A little longer than the flash on a new row lasts. */
export const FLASH_MS = 2000;
/** A connection that comes back within this time is not reported as lost. */
export const RECONNECT_GRACE_MS = 2000;

const idOf = (record) => {
  const raw = record?._id ?? record?.id ?? null;
  return raw ? String(raw) : null;
};

const timeOf = (value) => {
  if (value === null || value === undefined || value === '') return NaN;
  return new Date(value).getTime();
};

/**
 * The highest bid of a list, or null when there is none.
 * @param {object[]} bids
 * @returns {object|null}
 */
export function highestBid(bids) {
  if (!Array.isArray(bids)) return null;
  return bids.reduce((top, bid) => (top && top.amount >= bid.amount ? top : bid), null);
}

/**
 * The ids of the bids the page has not shown before. Nothing is new on the first
 * load, when there is no earlier list to compare with (`seen` is null).
 * @param {Set<string>|null} seen - Ids of every bid shown so far on this auction.
 * @param {object[]} bids - The list as it is now.
 * @returns {string[]}
 */
export function newBidIds(seen, bids) {
  if (!seen || !Array.isArray(bids)) return [];
  const fresh = [];
  for (const bid of bids) {
    const id = idOf(bid);
    if (id && !seen.has(id) && !fresh.includes(id)) fresh.push(id);
  }
  return fresh;
}

/**
 * How long to wait before the next price may be said aloud: 0 when it may be said
 * now. During a bidding war the page waits and then says the latest price once.
 * @param {number|null} lastAt - When the previous announcement was made; null if never.
 * @param {number} now
 * @param {number} [gapMs]
 * @returns {number} Milliseconds.
 */
export function announcementDelay(lastAt, now, gapMs = ANNOUNCE_GAP_MS) {
  if (!Number.isFinite(lastAt)) return 0;
  const elapsed = now - lastAt;
  // A clock that went backwards must not silence the page.
  if (elapsed < 0 || elapsed >= gapMs) return 0;
  return gapMs - elapsed;
}

/**
 * True when a running auction's end moved later (a late bid extended it).
 * @param {string|Date|number|null} previousEndsAt - What the page showed before.
 * @param {string|Date|number|null} nextEndsAt
 * @param {string} state - The derived state of the auction.
 * @returns {boolean}
 */
export function endTimeExtended(previousEndsAt, nextEndsAt, state) {
  if (state !== 'live') return false;
  const before = timeOf(previousEndsAt);
  const after = timeOf(nextEndsAt);
  return Number.isFinite(before) && Number.isFinite(after) && after > before;
}

/**
 * Where the signed-in viewer stands on a running auction: 'leading' when the highest
 * bid is theirs, 'outbid' when they took part and someone else leads, null when they
 * have not bid, are not signed in, or the auction is not live.
 *
 * The server marks the viewer's own bids (`isOwn`). The history is cut at its highest
 * bids, so on a long auction theirs may have dropped out of it: a stored automatic
 * maximum also shows that they took part.
 *
 * @param {object} input
 * @param {boolean} input.signedIn
 * @param {string} input.state
 * @param {object[]} input.bids
 * @param {number|null} [input.myMaxAmount]
 * @returns {('leading'|'outbid'|null)}
 */
export function viewerStanding({ signedIn, state, bids, myMaxAmount = null }) {
  if (!signedIn || state !== 'live') return null;
  const list = Array.isArray(bids) ? bids : [];
  if (highestBid(list)?.isOwn) return 'leading';
  const tookPart = list.some((bid) => bid.isOwn) || (Number.isFinite(myMaxAmount) && myMaxAmount > 0);
  return tookPart ? 'outbid' : null;
}

/**
 * How the page is kept current, for the chip that says so.
 *  - 'live': the connection is up, changes arrive as they happen.
 *  - 'reconnecting': it should be up and is not; a live auction is asked for again
 *    every few seconds meanwhile.
 *  - 'polling': this server has no live connection at all; same refresh on a timer.
 *  - null: nothing to say (the auction is over, or nothing is being refreshed).
 * @param {object} input
 * @param {string} input.state - The derived state of the auction.
 * @param {boolean} input.connected
 * @param {boolean} input.realtimeEnabled
 * @returns {('live'|'reconnecting'|'polling'|null)}
 */
export function connectionStatus({ state, connected, realtimeEnabled }) {
  if (!state || ['ended', 'sold', 'cancelled'].includes(state)) return null;
  if (realtimeEnabled && connected) return 'live';
  // Only a live auction is refreshed on a timer; see useAuctionDetail.
  if (state !== 'live') return null;
  return realtimeEnabled ? 'reconnecting' : 'polling';
}

/**
 * True during the last minute before a moment, not once it has passed.
 * @param {number} remainingMs
 * @param {number} [thresholdMs]
 * @returns {boolean}
 */
export function isLastMinute(remainingMs, thresholdMs = LAST_MINUTE_MS) {
  return Number.isFinite(remainingMs) && remainingMs > 0 && remainingMs <= thresholdMs;
}

/**
 * What the bid form does about the deposit.
 *  - 'none': no deposit is asked for.
 *  - 'held': the viewer's deposit is already in place.
 *  - 'visitor': not signed in; the steps are explained before they register.
 *  - 'needsCard': signed in with no card on file, so a bid cannot go through yet.
 *  - 'ready': signed in with a card; the first bid blocks the deposit by the same click.
 * A server that does not say whether there is a card is treated as 'ready': it
 * refuses the bid itself if there is none.
 * @param {object} input
 * @param {boolean} input.signedIn
 * @param {{required?: boolean, held?: boolean, hasCard?: boolean}|null} input.deposit
 * @returns {('none'|'held'|'visitor'|'needsCard'|'ready')}
 */
export function depositStage({ signedIn, deposit }) {
  if (!deposit?.required) return 'none';
  if (!signedIn) return 'visitor';
  if (deposit.held) return 'held';
  return deposit.hasCard === false ? 'needsCard' : 'ready';
}

/**
 * How the address of the page can be handed over: the system's share sheet, the
 * clipboard, or the old copy command where neither exists.
 * @param {object|null|undefined} nav - The browser's `navigator`.
 * @returns {('native'|'clipboard'|'legacy')}
 */
export function shareMethod(nav) {
  if (typeof nav?.share === 'function') return 'native';
  if (typeof nav?.clipboard?.writeText === 'function') return 'clipboard';
  return 'legacy';
}

/**
 * "March 2024" in the given language; empty for a missing or invalid date. Digits
 * are the same ones the prices use.
 * @param {string|Date|number|null|undefined} value
 * @param {string} [locale]
 * @returns {string}
 */
export function formatMonthYear(value, locale) {
  const time = timeOf(value);
  if (!Number.isFinite(time)) return '';
  const options = { month: 'long', year: 'numeric', numberingSystem: 'latn' };
  try {
    return new Intl.DateTimeFormat(locale || undefined, options).format(new Date(time));
  } catch (err) {
    return new Intl.DateTimeFormat(undefined, options).format(new Date(time));
  }
}
