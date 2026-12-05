/**
 * Pure bidding-eligibility rules, kept free of database and Express dependencies so
 * they can be unit tested directly (see server/test/bidEligibility.test.js).
 *
 * Both helpers return null when bidding is allowed, or { status, message } describing
 * the refusal. Every rule fails closed: missing or unresolvable input is a refusal,
 * never a pass.
 */

/**
 * Refuses bids from administrator accounts. Admins moderate auctions (suspend, cancel,
 * edit price and timing) and may list cars on behalf of other sellers, so bidding would
 * be self-dealing on a market they control.
 * @param {object|null|undefined} user - The authenticated user placing the bid.
 * @returns {{status: number, message: string}|null} The refusal, or null if allowed.
 */
export function adminBidRejection(user) {
  if (!user) return { status: 401, message: 'Unauthorized' };
  if (user.role === 'admin') {
    return { status: 403, message: 'Administrators cannot place bids' };
  }
  return null;
}

/**
 * Refuses a seller bidding on their own auction. An unresolvable seller is refused too:
 * before this check was fail-closed, an auction with no resolvable seller skipped the
 * comparison entirely and let its own seller bid.
 * @param {string|object|null|undefined} sellerId - The auction's seller id, if resolvable.
 * @param {string|object|null|undefined} userId - The id of the user placing the bid.
 * @returns {{status: number, message: string}|null} The refusal, or null if allowed.
 */
export function sellerBidRejection(sellerId, userId) {
  if (!sellerId) {
    return {
      status: 409,
      message: 'Auction seller could not be verified. Bidding is disabled on this auction.',
    };
  }
  if (!userId) return { status: 401, message: 'Unauthorized' };
  if (String(sellerId) === String(userId)) {
    return { status: 403, message: 'Sellers cannot bid on their own auctions' };
  }
  return null;
}
