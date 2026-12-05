import Bid from '../models/Bid.js';

/**
 * Who sold and who won an auction. Older auctions have no sellerUserId and carry
 * the seller only on the populated car; older sold auctions may have no winnerUserId
 * and need the winning bid (or the top bid) looked up. These were re-derived inline
 * in six files.
 */

/**
 * @param {object|null|undefined} auction - Auction, optionally with carId populated.
 * @returns {*} The seller's user id, or null.
 */
export function resolveSellerId(auction) {
  return auction?.sellerUserId || auction?.carId?.createdBy?._id || auction?.carId?.createdBy || null;
}

/**
 * Resolves seller and winner ids, querying bids only when the auction document does
 * not already record the winner.
 * @param {object} auction - Auction document (carId populated when available).
 * @param {{ run?: (label: string, fn: () => Promise<*>) => Promise<*> }} [options]
 *   `run` wraps each database call (used for request timing instrumentation).
 * @returns {Promise<{ sellerId: *, winnerId: * }>}
 */
export async function resolveAuctionParties(auction, { run = (_label, fn) => fn() } = {}) {
  const sellerId = resolveSellerId(auction);
  let winnerId = auction?.winnerUserId || null;
  if (!winnerId && auction?.winnerBidId) {
    const winnerBid = await run('bid.winner', () => Bid.findById(auction.winnerBidId).select('userId'));
    winnerId = winnerBid?.userId || null;
  }
  if (!winnerId && auction?._id) {
    const topBid = await run('bid.top', () => Bid.find({ auctionId: auction._id }).sort({ amount: -1 }).limit(1));
    winnerId = topBid[0]?.userId || null;
  }
  return { sellerId, winnerId };
}
