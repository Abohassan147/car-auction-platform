import { serverNow } from '../utils/serverClock';

/**
 * Auction rules the client shows as hints and uses for button visibility. The
 * numbers come from GET /api/policy (see context/PolicyContext.jsx); these defaults
 * cover the first render and an unreachable API, and the server enforces every rule.
 */
export const DEFAULT_POLICY = Object.freeze({
  /** A bid must beat the current price by this fraction of it, rounded up. */
  minBidIncrementRatio: 0.02,
  /** How long after creating a listing the seller may cancel it without a ticket. */
  ownerSelfCancelWindowMs: 60 * 60 * 1000,
  /** A late bid inside this window extends the auction by the extension. */
  antiSnipingWindowMs: 5 * 60 * 1000,
  antiSnipingExtensionMs: 5 * 60 * 1000,
  /** Auction length when the seller sets none, and the longest allowed. */
  defaultAuctionDurationMs: 3 * 60 * 60 * 1000,
  maxAuctionDurationMs: 30 * 24 * 60 * 60 * 1000,
  /** Photos a listing may carry. */
  maxListingImages: 10,
  /** Images a support ticket may attach. */
  maxTicketAttachments: 5,
  /** Largest profile picture the account page accepts (bytes). */
  maxProfilePictureBytes: 5 * 1024 * 1024,
  /** Largest listing image the upload endpoint accepts (bytes). */
  maxUploadBytes: 8 * 1024 * 1024,
  /** The version of the terms of use in force; empty until the API has answered. */
  termsVersion: '',
});

/**
 * Merges the policy the API answered over the defaults. Only known keys with a
 * finite number are taken, so a partial or malformed answer never breaks a hint.
 * @param {object|null|undefined} remote
 * @returns {object}
 */
export function mergePolicy(remote) {
  const merged = { ...DEFAULT_POLICY };
  for (const key of Object.keys(DEFAULT_POLICY)) {
    if (key === 'termsVersion') continue;
    const value = Number(remote?.[key]);
    if (Number.isFinite(value) && value >= 0) merged[key] = value;
  }
  // The one value that is a label, not a number.
  if (typeof remote?.termsVersion === 'string') merged.termsVersion = remote.termsVersion;
  return merged;
}

/**
 * Smallest acceptable next bid for an auction, computed exactly like the server.
 * @param {number} currentPrice
 * @param {number} [ratio] - policy.minBidIncrementRatio
 * @returns {number}
 */
export function minimumNextBid(currentPrice, ratio = DEFAULT_POLICY.minBidIncrementRatio) {
  const base = Number(currentPrice) || 0;
  return base + Math.ceil(base * ratio);
}

/**
 * True while the seller may still cancel the listing directly.
 * @param {string|Date} createdAt
 * @param {number} [now]
 * @param {number} [windowMs] - policy.ownerSelfCancelWindowMs
 * @returns {boolean}
 */
export function isWithinCancelWindow(createdAt, now = serverNow(), windowMs = DEFAULT_POLICY.ownerSelfCancelWindowMs) {
  const created = new Date(createdAt).getTime();
  return Number.isFinite(created) && now - created <= windowMs;
}
