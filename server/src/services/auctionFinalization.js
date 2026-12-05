import Bid from '../models/Bid.js';
import Car from '../models/Car.js';
import { NON_FINALIZABLE_STATUSES } from '../constants/auctionPolicy.js';
import { resolveSellerId } from './auctionParties.js';
import { isAuctionOver, isDueToGoLive } from './auctionStatus.js';

/**
 * True when the automatic finalizer must leave the auction alone: it already reached a
 * final outcome, was cancelled, or is paused by an administrator.
 * @param {Object} auction - The auction document.
 * @returns {boolean}
 */
export function isAuctionFinalizable(auction) {
  return Boolean(auction) && !NON_FINALIZABLE_STATUSES.includes(auction.status);
}

/**
 * Single server-side path for finalizing an auction. Determines the winner from the highest bid,
 * marks the auction as 'sold' (with winner) or 'ended' (no bids), resolves the seller and persists
 * the changes. Idempotent for already-final auctions,
 * and a no-op for cancelled or paused ones: a cancelled auction with earlier bids must never be
 * resurrected as 'sold' just because its end time passed.
 * Side effects: writes to the Auction/Car documents.
 * @param {Object} auction - The auction document to finalize.
 * @param {Object} [options] - Finalization options.
 * @param {Object|null} [options.session=null] - Optional Mongoose session for transactional reads/writes.
 * @returns {Promise<Object>} The finalized (or unchanged) auction document.
 */
export async function finalizeAuctionFromBids(auction, options = {}) {
  const { session = null } = options;

  if (!auction) return auction;
  if (!isAuctionFinalizable(auction)) {
    return auction;
  }

  let bidQuery = Bid.find({ auctionId: auction._id }).sort({ amount: -1 }).limit(1);
  if (session) bidQuery = bidQuery.session(session);
  const topBid = await bidQuery;
  const winner = topBid[0] || null;

  let sellerId = resolveSellerId(auction);
  if (!sellerId) {
    let carQ = Car.findById(auction.carId).select('createdBy');
    if (session) carQ = carQ.session(session);
    const car = await carQ;
    sellerId = car?.createdBy;
  }
  if (sellerId && !auction.sellerUserId) {
    auction.sellerUserId = sellerId;
  }

  const saveOpts = session ? { session } : {};

  if (winner) {
    auction.status = 'sold';
    auction.winnerBidId = winner._id;
    auction.winnerUserId = winner.userId;
    auction.currentPrice = winner.amount;
    await auction.save(saveOpts);
  } else {
    auction.status = 'ended';
    auction.winnerBidId = undefined;
    auction.winnerUserId = undefined;
    await auction.save(saveOpts);
  }

  return auction;
}

/**
 * Brings an auction's lifecycle state up to date on read: hydrates missing seller/winner references,
 * repairs an inconsistent 'ended'+winner state into 'sold', finalizes auctions whose period has elapsed,
 * and promotes draft/upcoming auctions to 'live' once their start time passes.
 * Side effects: may persist the auction document and trigger finalization.
 * @param {Object} auction - The auction document to refresh.
 * @returns {Promise<Object>} The updated auction document.
 */
export async function refreshAuctionLifecycle(auction) {
  const now = new Date();
  if (!auction || auction.isSuspended) return auction;
  let sellerUpdated = false;
  let winnerUpdated = false;
  let statusUpdated = false;
  if (!auction.sellerUserId && auction.carId?.createdBy) {
    auction.sellerUserId = auction.carId.createdBy?._id || auction.carId.createdBy;
    sellerUpdated = true;
  }
  if (!auction.winnerUserId && auction.winnerBidId) {
    const winnerBid = await Bid.findById(auction.winnerBidId).select('userId');
    if (winnerBid?.userId) {
      auction.winnerUserId = winnerBid.userId;
      winnerUpdated = true;
    }
  }
  if (auction.status === 'ended' && auction.winnerUserId) {
    auction.status = 'sold';
    statusUpdated = true;
  }
  if (isAuctionFinalizable(auction) && now >= auction.startsAt && isAuctionOver(auction, now)) {
    return finalizeAuctionFromBids(auction);
  }
  if (isDueToGoLive(auction, now)) {
    auction.status = 'live';
    await auction.save();
  }
  if (sellerUpdated || winnerUpdated || statusUpdated) {
    await auction.save();
  }
  return auction;
}
