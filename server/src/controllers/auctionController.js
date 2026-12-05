import createError from 'http-errors';
import Auction from '../models/Auction.js';
import Car from '../models/Car.js';
import Bid from '../models/Bid.js';
import User from '../models/User.js';
import { recordAdminAction } from '../services/audit.js';
import { getPagination, paginate } from '../utils/pagination.js';
import { safeUserRegex } from '../utils/regex.js';
import {
  hydrateAuctionMedia,
  hydrateCarImages,
  normalizeMediaPayload,
  refreshSignedMedia,
} from '../services/media.js';
import { resolveSellerId } from '../services/auctionParties.js';
import { buildAuctionListQuery } from '../services/auctionQuery.js';
import {
  AUCTION_FINAL_STATUSES,
  DEFAULT_AUCTION_DURATION_MS,
  MAX_AUCTION_DURATION_MS,
} from '../constants/auctionPolicy.js';
import { AUCTION_LIST_FIELDS, CAR_LIST_FIELDS } from '../constants/auctionProjections.js';
import { isAdmin } from '../middlewares/ownership.js';
import { refreshAuctionLifecycle } from '../services/auctionFinalization.js';
import { invalidateCache, withCache } from '../utils/responseCache.js';
import { stableQuery, withDbTiming } from '../utils/observability.js';

const AUCTIONS_CACHE_TTL_MS = 3000;


/**
 * Express handler for GET /auctions. The validated query (status, q, sort, category,
 * minPrice, maxPrice, page, limit) is turned into a query plan by
 * services/auctionQuery.js; this handler only runs it: resolves the car sub-filter to
 * ids, pages the auctions, signs the car images and drops rows whose car was deleted.
 * Responds with JSON { items, total, page, pages }, cached for a few seconds per query.
 */
export async function listAuctions(req, res) {
  const payload = await withCache(`auctions:${stableQuery(req.query)}`, AUCTIONS_CACHE_TTL_MS, async () => {
    const { filter, carFilter, sort } = buildAuctionListQuery(req.query, { makeRegex: safeUserRegex });
    const { limit, skip, page } = getPagination(req.query);

    if (carFilter) {
      const matchingCarIds = await withDbTiming(req, 'car.search', () => Car.find(carFilter).distinct('_id'));
      if (!matchingCarIds.length) return paginate([], 0, { page, limit });
      filter.carId = { $in: matchingCarIds };
    }

    const listQuery = Auction.find(filter)
      .select(AUCTION_LIST_FIELDS)
      .populate({ path: 'carId', select: CAR_LIST_FIELDS })
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean();

    const [items, total] = await Promise.all([
      withDbTiming(req, 'auction.list', () => listQuery),
      withDbTiming(req, 'auction.count', () => Auction.countDocuments(filter)),
    ]);

    // Attach fresh signed URLs for car images (stored as CDN keys) without mutating DB.
    // Rows whose car was deleted (carId null after populate) are dropped; the total
    // stays the collection-wide count so pagination remains correct.
    const withImages = await Promise.all(
      items
        .filter((item) => item.carId)
        .map(async (item) => {
          if (Array.isArray(item.carId.images) && item.carId.images.length) {
            item.carId.images = await hydrateCarImages(item.carId.images);
          }
          return item;
        })
    );

    return paginate(withImages, total, { page, limit });
  });

  res.json(payload);
}

/**
 * Builds the stable anonymous display label for a bidder on the public auction
 * page, e.g. "Bidder #4F2A". Derived from the bidder id so the same bidder keeps
 * the same label across bids without revealing their identity.
 * @param {string|object} userId - The bidder's user id.
 * @returns {string} The anonymous bidder label suffix (hex tag).
 */
function anonymousBidderTag(userId) {
  const id = String(userId || '');
  return id.slice(-4).toUpperCase() || '????';
}

/**
 * Express handler for GET /auctions/:id (public, with optional auth). Reads the
 * auction id from req.params.id, refreshes its lifecycle and signed media/car
 * images, and loads its bids. Bidder identity is anonymized server-side: each bid
 * carries only an anonymous "bidderTag" plus an isOwn marker for the requester's
 * own bids. Admins receive real bidder names; the winner's display name is
 * included only for the seller, the winner themselves, or an admin after the
 * auction has finished. Responds with JSON { auction, bids } or throws 404.
 */
export async function getAuction(req, res) {
  const auction = await withDbTiming(req, 'auction.get', () => Auction.findById(req.params.id)
    .select('carId startsAt endsAt startPrice currentPrice status bidsCount winnerBidId winnerUserId sellerUserId createdAt media isSuspended suspensionReason')
    .populate({
      path: 'carId',
      select: 'make model year mileage plateNumber images description governmentalMeta isDamaged createdBy color fuelType hand vin kinuyMishari',
      populate: { path: 'createdBy', select: 'name' },
    }));
  if (!auction) throw createError(404, 'Auction not found');
  if (!auction.carId) {
    throw createError(404, 'Auction car not found - car may have been deleted');
  }

  await refreshAuctionLifecycle(auction);
  await hydrateAuctionMedia(auction);
  if (auction.carId?.images?.length) {
    auction.carId.images = await hydrateCarImages(auction.carId.images);
  }
  const rawBids = await withDbTiming(req, 'bid.list', () => Bid.find({ auctionId: auction._id })
    .select('amount createdAt userId')
    .populate({ path: 'userId', select: 'name' })
    .sort({ createdAt: -1 })
    .lean());

  const requesterId = req.user?._id ? String(req.user._id) : null;
  const requesterIsAdmin = isAdmin(req.user);

  // Anonymize bidder identity for everyone except admins.
  const bids = rawBids.map((bid) => {
    const bidderId = bid.userId?._id || bid.userId;
    const base = {
      _id: bid._id,
      amount: bid.amount,
      createdAt: bid.createdAt,
      bidderTag: anonymousBidderTag(bidderId),
      isOwn: Boolean(requesterId && bidderId && String(bidderId) === requesterId),
    };
    if (requesterIsAdmin) {
      base.bidderName = bid.userId?.name;
      base.userId = bidderId;
    }
    return base;
  });

  const payload = { auction: auction.toObject(), bids };

  // Reveal the winner's name only where the post-sale flow legitimately needs it:
  // the seller, the winner themselves, or an admin, once the auction is finished.
  const finished = auction.status === 'sold' || auction.status === 'ended';
  const sellerId = resolveSellerId(auction);
  const requesterIsSeller = requesterId && sellerId && String(sellerId) === requesterId;
  const requesterIsWinner = requesterId && auction.winnerUserId && String(auction.winnerUserId) === requesterId;
  if (finished && auction.winnerUserId && (requesterIsAdmin || requesterIsSeller || requesterIsWinner)) {
    const winner = await User.findById(auction.winnerUserId).select('name').lean();
    if (winner?.name) payload.winnerDisplayName = winner.name;
  }

  res.json(payload);
}

/**
 * Express handler for POST /auctions. Reads carId, startsAt, endsAt, startPrice and
 * media from the validated body, checks the car belongs to the caller and is
 * government-verified and has no active auction, enforces timing/price/duration
 * rules, and creates the auction. Responds with 201 and the created auction.
 */
export async function createAuction(req, res) {
  const { carId, startsAt, endsAt, startPrice } = req.body;
  const car = await Car.findById(carId).select('make model year createdBy governmentVerified');
  if (!car) throw createError(400, 'Car missing');
  if (String(car.createdBy) !== String(req.user._id) && !isAdmin(req.user)) {
    throw createError(403, 'You can only create auctions for your own cars');
  }
  if (!car.governmentVerified) {
    throw createError(400, 'Car plate must be government-verified before creating an auction');
  }
  // Only one non-final auction per car.
  const existingActiveAuction = await Auction.findOne({ carId, status: { $nin: AUCTION_FINAL_STATUSES } });
  if (existingActiveAuction) {
    throw createError(409, `This car already has an active auction (status: ${existingActiveAuction.status}). Please cancel or end it first.`);
  }

  const starts = startsAt ? new Date(startsAt) : new Date();
  const ends = endsAt ? new Date(endsAt) : new Date(Date.now() + DEFAULT_AUCTION_DURATION_MS);
  if (ends <= starts) throw createError(400, 'Auction end time must be after the start time');
  if (ends.getTime() - starts.getTime() > MAX_AUCTION_DURATION_MS) {
    throw createError(400, 'Auction duration cannot exceed 30 days');
  }

  const normalizedStart = Number(startPrice);
  if (!Number.isFinite(normalizedStart) || normalizedStart <= 0) throw createError(400, 'Start price is required');
  const status = starts <= new Date() ? 'live' : 'upcoming';
  const normalizedMedia = normalizeMediaPayload(req.body.media);
  const { media: mediaWithUrls } = await refreshSignedMedia(normalizedMedia);
  const auction = await Auction.create({
    carId,
    sellerUserId: car.createdBy,
    startsAt: starts,
    endsAt: ends,
    startPrice: normalizedStart,
    currentPrice: normalizedStart,
    status,
    media: mediaWithUrls,
  });
  invalidateCache('auctions:');
  res.status(201).json(auction);
}

/**
 * Express handler for DELETE /auctions/:id (admin only). Reads the auction id from
 * req.params.id and permanently removes the auction together with its dependent
 * data: all bids on it are deleted and it is pulled from every user's watchlist,
 * so no dangling references remain. Post-sale chat messages are kept as user
 * message history. Records an admin audit entry and invalidates the auctions
 * cache. Responds with JSON { ok: true, deletedBids } or throws 404 if not found.
 */
export async function deleteAuction(req, res) {
  const auction = await Auction.findById(req.params.id);
  if (!auction) throw createError(404, 'Auction not found');

  const { deletedCount: deletedBids } = await Bid.deleteMany({ auctionId: auction._id });
  await User.updateMany({ watchlist: auction._id }, { $pull: { watchlist: auction._id } });
  await auction.deleteOne();

  await recordAdminAction({
    actorId: req.user?._id,
    action: 'delete_auction',
    targetType: 'Auction',
    targetId: String(auction._id),
    metadata: { deletedBids },
    ip: req.ip,
  });
  invalidateCache('auctions:');
  res.json({ ok: true, deletedBids });
}

/**
 * Express handler for POST /auctions/:id/cancel and POST /admin/auctions/:id/cancel.
 * loadAuction (and, for owners, enforceAuctionCancellationWindow) already ran, so
 * req.auction exists and a non-admin caller passed the ownership/window checks.
 * Admins skip those, so the final-state guard stays here. Sets the status to
 * 'cancelled' and responds with JSON { ok: true, auction }.
 */
export async function cancelAuction(req, res) {
  const auction = req.auction;
  if (!auction) throw createError(404, 'Auction not found');
  if (isAdmin(req.user) && AUCTION_FINAL_STATUSES.includes(auction.status)) {
    throw createError(400, `Auction cannot be cancelled. Current status: ${auction.status}`);
  }

  auction.status = 'cancelled';
  await auction.save();
  await hydrateAuctionMedia(auction);
  invalidateCache('auctions:');
  res.json({ ok: true, auction });
}
