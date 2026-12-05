import createError from 'http-errors';
import Car from '../models/Car.js';
import Auction from '../models/Auction.js';
import { MAX_LISTING_IMAGES, OWNER_AUCTION_SELF_CANCEL_WINDOW_MS } from '../constants/auctionPolicy.js';

/**
 * Returns true if the given user has the admin role.
 * @param {object} user - The user document to check.
 * @returns {boolean} Whether the user is an admin.
 */
export function isAdmin(user) {
  return Boolean(user && user.role === 'admin');
}

/**
 * Express middleware that resolves a car id from the route params or body, validates
 * its ObjectId format, loads the Car document, and attaches it to req.car.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>} Forwards 400 if the id is missing/invalid, 404 if not found.
 */
export async function loadCar(req, _res, next) {
  const rawId = req.params.id || req.body.carId || req.body._id;
  // Validate that ID exists and is not the string "undefined"
  const carId = rawId && String(rawId).trim() && String(rawId) !== 'undefined' ? String(rawId).trim() : null;
  if (!carId) {
    console.error(`[loadCar] Car ID missing or invalid: params=${req.params.id}, body.carId=${req.body.carId}, body._id=${req.body._id}`);
    return next(createError(400, 'Car id is required'));
  }
  // Validate ObjectId format
  if (!/^[0-9a-fA-F]{24}$/.test(carId)) {
    console.error(`[loadCar] Invalid Car ID format: ${carId}`);
    return next(createError(400, 'Invalid car id format'));
  }
  const car = await Car.findById(carId);
  if (!car) {
    console.error(`[loadCar] Car not found: ${carId}`);
    return next(createError(404, 'Car not found'));
  }
  req.car = car;
  return next();
}

/**
 * Express middleware that resolves an auction id from the route params or body,
 * validates its ObjectId format, loads the Auction (with its car populated), and
 * attaches it to req.auction.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>} Forwards 400 if the id is missing/invalid, 404 if not found.
 */
export async function loadAuction(req, _res, next) {
  const rawId = req.params.id || req.body.auctionId;
  // Validate that ID exists and is not the string "undefined"
  const auctionId = rawId && String(rawId).trim() && String(rawId) !== 'undefined' ? String(rawId).trim() : null;
  if (!auctionId) {
    console.error(`[loadAuction] Auction ID missing or invalid: params=${req.params.id}, body.auctionId=${req.body.auctionId}`);
    return next(createError(400, 'Auction id is required'));
  }
  // Validate ObjectId format
  if (!/^[0-9a-fA-F]{24}$/.test(auctionId)) {
    console.error(`[loadAuction] Invalid Auction ID format: ${auctionId}`);
    return next(createError(400, 'Invalid auction id format'));
  }
  const auction = await Auction.findById(auctionId).populate('carId');
  if (!auction) {
    console.error(`[loadAuction] Auction not found: ${auctionId}`);
    return next(createError(404, 'Auction not found'));
  }
  req.auction = auction;
  return next();
}

/**
 * Express middleware (requires req.car) that authorizes editing a car listing.
 * Admins may edit anything; the owner may only modify the description and images
 * (max 10). Anyone else, or attempts to change other fields, are rejected.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function enforceCarEditPermissions(req, _res, next) {
  const car = req.car;
  const user = req.user;
  if (!car) return next(createError(404, 'Car not found'));
  if (isAdmin(user)) return next();
  if (!user || String(car.createdBy) !== String(user._id)) {
    return next(createError(403, 'You are not allowed to edit this car'));
  }

  const allowedFields = ['description', 'images'];
  const forbiddenFields = Object.keys(req.body || {}).filter((key) => !allowedFields.includes(key));
  if (forbiddenFields.length) {
    return next(createError(403, `You cannot edit these fields: ${forbiddenFields.join(', ')}`));
  }
  const images = req.body.images;
  if (images && Array.isArray(images) && images.length > MAX_LISTING_IMAGES) {
    return next(createError(400, `You can attach up to ${MAX_LISTING_IMAGES} images`));
  }
  return next();
}

/**
 * Express middleware (requires req.car) that authorizes deleting a car listing.
 * Admins may always delete; the owner may delete only within the self-cancel time
 * window, after which they must open a service ticket.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function enforceCarDeleteWindow(req, _res, next) {
  const car = req.car;
  const user = req.user;
  if (!car) return next(createError(404, 'Car not found'));
  if (isAdmin(user)) return next();
  if (!user || String(car.createdBy) !== String(user._id)) {
    return next(createError(403, 'You are not allowed to remove this car'));
  }
  const createdAt = new Date(car.createdAt).getTime();
  const now = Date.now();
  const withinWindow = now - createdAt <= OWNER_AUCTION_SELF_CANCEL_WINDOW_MS;
  if (!withinWindow) {
    return next(createError(403, 'Removal window expired. Please open a service ticket.'));
  }
  return next();
}

/**
 * Owner self-cancel via POST /auctions/:id/cancel (not admin override).
 * Matches cancelAuction controller checks for non-admin callers: verifies ownership,
 * the cancellation time window, and that the auction is still cancellable.
 * @param {object} auction - The auction document (with car populated).
 * @param {object} user - The requesting user.
 * @throws {HttpError} 403/400/404 when cancellation is not allowed.
 */
export function assertOwnerSelfAuctionCancellationAllowed(auction, user) {
  if (!auction) throw createError(404, 'Auction not found');
  const carOwnerId = auction.carId?.createdBy ? String(auction.carId.createdBy) : null;
  if (!user || !carOwnerId || String(user._id) !== carOwnerId) {
    throw createError(403, 'You are not allowed to cancel this auction');
  }
  const createdAt = new Date(auction.createdAt).getTime();
  if (Date.now() - createdAt > OWNER_AUCTION_SELF_CANCEL_WINDOW_MS) {
    throw createError(403, 'Cancellation window expired. Please open a service ticket.');
  }
  if (auction.status === 'ended' || auction.status === 'sold') {
    throw createError(400, 'Auction already ended');
  }
  if (auction.status === 'cancelled') {
    throw createError(400, 'Auction cannot be cancelled. Current status: cancelled');
  }
  const endMs = new Date(auction.endsAt).getTime();
  if (Number.isFinite(endMs) && Date.now() >= endMs) {
    throw createError(400, 'Auction has already ended');
  }
}

/**
 * Express middleware (requires req.auction) that authorizes auction cancellation.
 * Admins always pass; otherwise delegates to assertOwnerSelfAuctionCancellationAllowed.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function enforceAuctionCancellationWindow(req, _res, next) {
  const auction = req.auction;
  const user = req.user;
  if (!auction) return next(createError(404, 'Auction not found'));
  if (isAdmin(user)) return next();
  try {
    assertOwnerSelfAuctionCancellationAllowed(auction, user);
    next();
  } catch (err) {
    next(err);
  }
}
