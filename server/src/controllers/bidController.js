import createError from 'http-errors';
import Auction from '../models/Auction.js';
import Bid from '../models/Bid.js';
import Car from '../models/Car.js';
import { finalizeAuctionFromBids } from '../services/auctionFinalization.js';
import { isAuctionOver, isDueToGoLive } from '../services/auctionStatus.js';
import { loadSystemConfig } from '../services/systemConfig.js';
import { invalidateCache } from '../utils/responseCache.js';
import { adminBidRejection, sellerBidRejection } from '../utils/bidEligibility.js';
import { ANTI_SNIPING_WINDOW_MS, ANTI_SNIPING_EXTENSION_MS, minimumNextBid } from '../constants/auctionPolicy.js';

/**
 * Validates that an auction is currently open for bidding by the given user.
 * Checks global pause state, suspension, status, and timing; auto-finalizes ended auctions,
 * promotes draft/upcoming auctions to live once started, resolves the seller id, and forbids
 * both administrators and the auction's own seller from bidding.
 * @param {object} auction - The auction document to validate.
 * @param {object} user - The authenticated user attempting to bid.
 * @returns {Promise<void>} Resolves if bidding is allowed; otherwise throws an http-error.
 */
async function ensureOpenAuction(auction, user) {
  const systemConfig = await loadSystemConfig();
  const now = new Date();
  const userId = user?._id;
  if (!auction) throw createError(404, 'Auction not found');
  const adminRefusal = adminBidRejection(user);
  if (adminRefusal) throw createError(adminRefusal.status, adminRefusal.message);
  if (systemConfig.auctionsPaused) throw createError(503, 'Auctions are paused by an administrator');
  if (auction.isSuspended) throw createError(403, 'This auction is suspended by an administrator');
  if (auction.status === 'cancelled') {
    throw createError(400, 'Auction is not available for bidding');
  }
  if (isAuctionOver(auction, now)) {
    // Finalize with a standalone document (outside any bid transaction) so the
    // state change survives the transaction abort triggered by the throw below.
    const standalone = await Auction.findById(auction._id);
    if (standalone) await finalizeAuctionFromBids(standalone);
    throw createError(400, 'Auction ended');
  }
  if (isDueToGoLive(auction, now)) {
    auction.status = 'live';
    await auction.save();
  }
  if (auction.status !== 'live') throw createError(400, 'Auction not live yet');
  let sellerId = auction.sellerUserId;
  if (!sellerId && auction.carId && typeof auction.carId === 'object') {
    sellerId = auction.carId.createdBy?._id || auction.carId.createdBy;
  }
  if (!sellerId && auction.carId) {
    const car = await Car.findById(auction.carId).select('createdBy');
    if (car?.createdBy) {
      sellerId = car.createdBy;
      auction.sellerUserId = car.createdBy;
      await auction.save();
    }
  }
  // Fail closed: an auction whose seller cannot be resolved (legacy row without
  // sellerUserId whose car was deleted, or a car saved without createdBy) used to
  // skip the self-bid check entirely, which let a seller bid on their own listing.
  const sellerRefusal = sellerBidRejection(sellerId, userId);
  if (sellerRefusal) throw createError(sellerRefusal.status, sellerRefusal.message);
}

/**
 * POST /bids — places a bid on an auction.
 * Reads { auctionId, amount } from req.body and the bidder from req.user. Ensures the auction is
 * open, prevents self-outbidding, enforces the minimum increment (MIN_BID_INCREMENT_RATIO), and
 * atomically updates the auction price and bid count. A valid bid placed within the anti-sniping
 * window also extends the auction end time in the same atomic update.
 * Responds with HTTP 201 and JSON { bid, auction, extended } so the frontend can refresh the
 * current price, bid count, and (possibly extended) end time immediately.
 */
export async function placeBid(req, res) {
  const { auctionId, amount } = req.body;

  const auction = await Auction.findById(auctionId);

  await ensureOpenAuction(auction, req.user);

  // Get previous top bid before making changes
  const previousTopBid = await Bid.find({ auctionId }).sort({ amount: -1 }).limit(1).select('userId');

  // Prevent user from outbidding themselves - must wait for another user to bid first
  if (previousTopBid.length > 0) {
    const previousBidderId = previousTopBid[0].userId;
    if (previousBidderId && String(previousBidderId) === String(req.user._id)) {
      throw createError(400, 'You cannot outbid yourself. Please wait for another bidder to place a bid first.');
    }
  }

  const bidAmount = Number(amount);
  const minAllowed = minimumNextBid(auction.currentPrice || auction.startPrice);
  if (!Number.isFinite(bidAmount) || bidAmount < minAllowed) {
    throw createError(400, `Minimum bid is ${minAllowed}`);
  }

  // Anti-sniping: a valid bid inside the final window pushes the end time out.
  // Applied only after all validations so a rejected bid can never extend the auction.
  const now = new Date();
  const remainingMs = auction.endsAt.getTime() - now.getTime();
  const extendAuction = remainingMs > 0 && remainingMs <= ANTI_SNIPING_WINDOW_MS;

  const update = {
    $set: { currentPrice: bidAmount },
    $inc: { bidsCount: 1 },
  };
  if (extendAuction) {
    update.$set.endsAt = new Date(auction.endsAt.getTime() + ANTI_SNIPING_EXTENSION_MS);
    update.$set.antiSnipingLastTriggeredAt = now;
    update.$inc.antiSnipingExtensions = 1;
  }

  // Compare-and-swap: the update only applies if the auction still matches the
  // exact snapshot we validated against (price, end time, live, not suspended).
  // A concurrent bid or admin edit makes the filter miss, and the bidder gets a
  // clean 409 instead of a price/endsAt that silently goes backwards.
  const casFilter = {
    _id: auctionId,
    status: 'live',
    isSuspended: { $ne: true },
    endsAt: auction.endsAt,
    currentPrice: auction.currentPrice ?? null,
  };

  const updatedAuction = await Auction.findOneAndUpdate(casFilter, update, { new: true });

  if (!updatedAuction) {
    throw createError(409, 'Another bid was just placed. Refresh to see the latest price and try again.');
  }

  const bid = await Bid.create({
    auctionId,
    userId: req.user._id,
    amount: bidAmount,
  });

  invalidateCache('auctions:');
  res.status(201).json({
    bid,
    extended: extendAuction,
    auction: {
      _id: updatedAuction._id,
      currentPrice: updatedAuction.currentPrice,
      bidsCount: updatedAuction.bidsCount,
      endsAt: updatedAuction.endsAt,
    },
  });
}
