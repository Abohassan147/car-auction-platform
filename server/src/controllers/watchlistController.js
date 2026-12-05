import createError from 'http-errors';
import mongoose from 'mongoose';
import Auction from '../models/Auction.js';
import { refreshAuctionLifecycle } from '../services/auctionFinalization.js';
import { hydrateCarImages } from '../services/media.js';
import User from '../models/User.js';
import { withDbTiming } from '../utils/observability.js';
import { getPagination, paginate } from '../utils/pagination.js';
import { AUCTION_FINAL_STATUSES } from '../constants/auctionPolicy.js';
import { isAuctionOver } from '../services/auctionStatus.js';
import { AUCTION_LIST_FIELDS, CAR_LIST_FIELDS } from '../constants/auctionProjections.js';


// Final states: permanently pruned from the stored watchlist.
const WATCHLIST_FINAL_STATUSES = AUCTION_FINAL_STATUSES;

// Not addable/displayable. Includes temporary states (draft, paused)
// which are hidden from the list but kept in storage so they reappear when the
// auction becomes available again.
const WATCHLIST_BLOCKED_STATUSES = [...WATCHLIST_FINAL_STATUSES, 'draft', 'paused'];

/**
 * Loads a user's watchlist, returning only auctions that are still active
 * (not final, not under review/suspended, and not past their end time).
 * Hydrates car images with fresh signed CDN URLs. Only permanently-final or
 * deleted auctions are pruned from the stored watchlist (via $pull, so a
 * concurrent add is never clobbered); temporarily hidden auctions
 * (suspended/pending review/paused) stay stored and reappear later.
 *
 * @param {import('express').Request} req Express request, used for DB timing.
 * @param {string} userId The id of the user whose watchlist to load.
 * @returns {Promise<{items: object[], ids: object[]}>} Active auction items and their ids.
 */
async function loadWatchlist(req, userId) {
  const user = await withDbTiming(req, 'user.watchlist', () => User.findById(userId).select('watchlist').lean());
  if (!user) throw createError(404, 'User not found');
  const ids = (Array.isArray(user.watchlist) ? user.watchlist : []).filter((id) => mongoose.isValidObjectId(id));
  if (!ids.length) {
    return { items: [], ids: [] };
  }

  const now = new Date();
  const watched = await withDbTiming(req, 'auction.watchlist', () => Auction.find({
    _id: { $in: ids },
  })
        .select(AUCTION_LIST_FIELDS)
    .populate({ path: 'carId', select: CAR_LIST_FIELDS })
    .sort({ endsAt: 1 })
    .lean());

  const isPermanentlyGone = (auction) =>
    WATCHLIST_FINAL_STATUSES.includes(auction.status) || isAuctionOver(auction, now);
  const isVisible = (auction) =>
    !isPermanentlyGone(auction) &&
    !auction.isSuspended &&
    !WATCHLIST_BLOCKED_STATUSES.includes(auction.status);

  const visibleAuctions = watched.filter(isVisible);

  // Prune only auctions that can never come back: deleted or in a final state.
  const foundIds = new Set(watched.map((auction) => String(auction._id)));
  const goneIds = [
    ...ids.filter((id) => !foundIds.has(String(id))),
    ...watched.filter(isPermanentlyGone).map((auction) => auction._id),
  ];
  if (goneIds.length) {
    await withDbTiming(req, 'user.watchlist.update', () =>
      User.updateOne({ _id: userId }, { $pull: { watchlist: { $in: goneIds } } }));
  }

  // Attach fresh signed URLs for car images (stored as CDN keys) without mutating DB
  const hydratedAuctions = await Promise.all(
    visibleAuctions.map(async (auction) => {
      if (auction.carId?.images?.length) {
        auction.carId.images = await hydrateCarImages(auction.carId.images);
      }
      return auction;
    })
  );

  return { items: hydratedAuctions, ids: hydratedAuctions.map((auction) => auction._id) };
}

/**
 * Handles GET /api/watchlist — returns the authenticated user's watchlist.
 * Reads pagination params from req.query, loads the active watchlist items,
 * and responds with { items, total, page, pages }.
 */
export async function listMyWatchlist(req, res) {
  const { limit, skip, page } = getPagination(req.query);
  const { items, ids } = await loadWatchlist(req, req.user?._id);
  const total = ids.length;
  const paginatedItems = items.slice(skip, skip + limit);
    res.json(paginate(paginatedItems, total, { page, limit }));
}

/**
 * Handles POST /api/watchlist/:auctionId — adds an auction to the user's
 * watchlist. Reads auctionId from req.params, validates it, refreshes the
 * auction lifecycle, rejects ended/unavailable auctions, and responds with
 * the updated { items } list.
 */
export async function addToWatchlist(req, res) {
  const auctionId = req.params.auctionId;
  if (!mongoose.isValidObjectId(auctionId)) throw createError(400, 'Invalid auction id');
  const auction = await withDbTiming(req, 'auction.exists', () =>
    Auction.findById(auctionId).populate({ path: 'carId', select: 'createdBy' })
  );
  if (!auction) throw createError(404, 'Auction not found');
  await refreshAuctionLifecycle(auction);
  const blocked = WATCHLIST_BLOCKED_STATUSES.includes(auction.status);
  if (blocked || auction.isSuspended || isAuctionOver(auction)) {
    throw createError(400, 'Cannot add ended or unavailable auctions to watchlist');
  }
  await withDbTiming(req, 'user.watchlist.add', () => User.updateOne({ _id: req.user?._id }, { $addToSet: { watchlist: auction._id } }));
  const { items } = await loadWatchlist(req, req.user?._id);
  res.json({ items });
}

/**
 * Handles DELETE /api/watchlist/:auctionId — removes an auction from the
 * user's watchlist. Reads auctionId from req.params, validates it, pulls it
 * from the stored watchlist, and responds with the updated { items } list.
 */
export async function removeFromWatchlist(req, res) {
  const auctionId = req.params.auctionId;
  if (!mongoose.isValidObjectId(auctionId)) throw createError(400, 'Invalid auction id');
  await withDbTiming(req, 'user.watchlist.remove', () =>
    User.updateOne({ _id: req.user?._id }, { $pull: { watchlist: new mongoose.Types.ObjectId(auctionId) } }));
  const { items } = await loadWatchlist(req, req.user?._id);
  res.json({ items });
}
