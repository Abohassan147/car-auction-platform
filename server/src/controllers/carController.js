import createError from 'http-errors';
import Car from '../models/Car.js';
import Category from '../models/Category.js';
import Auction from '../models/Auction.js';
import { isAdmin } from '../middlewares/ownership.js';
import { verifyPlate } from '../services/plateLookup.js';
import { classifyImageRef } from '../services/media.js';
import { AUCTION_FINAL_STATUSES } from '../constants/auctionPolicy.js';

/**
 * Normalizes image references before persistence: CDN keys and absolute URLs are kept
 * (signed URLs reduced to their key), base64/blob previews and unknown values dropped.
 * @param {unknown[]} refs - Raw image references from the request body.
 * @returns {string[]}
 */
function normalizeImageRefs(refs) {
  return refs
    .filter((ref) => typeof ref === 'string' && ref.trim())
    .map((ref) => {
      const { kind, key } = classifyImageRef(ref);
      if (kind === 'local' || kind === 'key') return key;
      if (kind === 'external') return ref.trim();
      if (kind === 'signed_url' && key) return key;
      return null;
    })
    .filter(Boolean);
}

/**
 * Verifies a plate against the government registry, or throws the status the client
 * can act on: 400 for a plate that is not registered, 503 when the registry itself
 * could not be reached (not the seller's fault).
 * @param {string} plateNumber
 * @returns {Promise<object>} The successful verification result.
 */
async function verifyPlateOrThrow(plateNumber) {
  const verification = await verifyPlate(plateNumber);
  if (!verification.found) {
    throw createError(
      verification.reason === 'upstream_error' ? 503 : 400,
      verification.error || 'Plate number not found in government database'
    );
  }
  return verification;
}

/**
 * The car fields a successful plate verification sets. Shared by create and update
 * so both write the same verification record.
 * @param {object} verification - Result of verifyPlateOrThrow.
 * @param {object} [fallbackMeta] - governmentalMeta sent by the client, used when the registry lacks a value.
 * @returns {object}
 */
function verifiedCarFields(verification, fallbackMeta = {}) {
  const meta = verification.governmentMeta || {};
  return {
    plateNumber: verification.normalizedPlate,
    governmentVerified: true,
    governmentVerifiedAt: new Date(),
    governmentalMeta: {
      ownership: meta.ownership ?? fallbackMeta?.ownership ?? '',
      licenseValidUntil: meta.licenseValidUntil ?? fallbackMeta?.licenseValidUntil ?? '',
    },
  };
}

/**
 * Makes an already-registered plate available for a new listing, or refuses.
 * Plate numbers are public (they appear on every auction page), so this is the one
 * place that decides who may replace an existing car document:
 * - a car that belongs to another seller is never touched (409), otherwise anyone
 *   could delete a competitor's listing just by typing their plate;
 * - a car with a non-final auction (draft/upcoming/live/paused) blocks reuse (409);
 * - a car that was sold is preserved as the sale record, matching deleteCar (409);
 * - only the owner (or an admin) may replace a car whose auctions all ended without
 *   a sale or were cancelled; the stale car is then removed.
 * Finished auctions are never rewritten to 'cancelled'.
 * @param {string} normalizedPlate - The government-normalized plate number.
 * @param {object} user - The authenticated user creating the listing.
 * @returns {Promise<void>}
 * @throws {HttpError} 409 when the plate cannot be reused by this user.
 */
async function releasePlateForReuse(normalizedPlate, user) {
  const existingCar = await Car.findOne({ plateNumber: normalizedPlate });
  if (!existingCar) return;

  const ownsCar = Boolean(
    user && existingCar.createdBy && String(existingCar.createdBy) === String(user._id)
  );
  if (!ownsCar && !isAdmin(user)) {
    throw createError(409, 'This plate number is already registered to another seller.');
  }

  const activeAuction = await Auction.findOne({
    carId: existingCar._id,
    status: { $nin: AUCTION_FINAL_STATUSES },
  }).select('status');
  if (activeAuction) {
    throw createError(
      409,
      `This plate number is already in use for another listing with an active auction (status: ${activeAuction.status}). Please cancel or end the auction first.`
    );
  }

  const soldAuction = await Auction.exists({ carId: existingCar._id, status: 'sold' });
  if (soldAuction) {
    throw createError(
      409,
      'This plate number belongs to a car that was sold in an auction. Sale records are preserved; please open a service ticket.'
    );
  }

  // Only ended-without-sale or cancelled auctions remain: the old listing is stale
  // and its owner is replacing it, so the car document can go. Those auctions keep
  // their final status as history.
  await existingCar.deleteOne();
}

/**
 * POST /cars — creates a new car listing from the validated body.
 * Validates the category, verifies the plate number against the government database,
 * and lets the owner (or an admin) replace their own stale listing for the same plate
 * (see releasePlateForReuse). Normalizes image references before persistence and
 * handles duplicate-key races by retrying creation once.
 * Responds with the created car JSON and HTTP 201, or throws 400/409/503.
 */
export async function createCar(req, res) {
  const payload = req.body;
  if (!(await Category.exists({ _id: payload.categoryId }))) throw createError(400, 'Invalid category');

  const verification = await verifyPlateOrThrow(payload.plateNumber);
  const normalizedPlate = verification.normalizedPlate;
  if (await Car.exists({ plateNumber: normalizedPlate })) {
    await releasePlateForReuse(normalizedPlate, req.user);
  }

  if (Array.isArray(payload.images)) payload.images = normalizeImageRefs(payload.images);

  const buildCarDocument = () => ({
    ...payload,
    ...verifiedCarFields(verification, payload.governmentalMeta),
    createdBy: req.user?._id,
  });

  let car;
  try {
    car = await Car.create(buildCarDocument());
  } catch (err) {
    if (err.code !== 11000 || !err.keyPattern?.plateNumber) throw err;
    // Lost a race with a concurrent insert of the same plate. Apply the same
    // ownership rules to whichever document won, then retry exactly once.
    await releasePlateForReuse(normalizedPlate, req.user);
    car = await Car.create(buildCarDocument());
  }
  res.status(201).json(car);
}

/**
 * PUT /cars/:id — updates an existing car. loadCar + enforceCarEditPermissions ran
 * first: req.car exists and the caller is the owner (body already limited to
 * description/images) or an admin, who may edit every validated field and whose plate
 * change is re-verified against the registry.
 * Responds with the updated car JSON.
 */
export async function updateCar(req, res) {
  const car = req.car;
  if (!car) throw createError(404, 'Car not found');
  const updates = { ...req.body };
  if (Array.isArray(updates.images)) updates.images = normalizeImageRefs(updates.images);

  if (isAdmin(req.user)) {
    const digits = (s) => String(s || '').replace(/\D/g, '');
    if (updates.plateNumber !== undefined && digits(updates.plateNumber) !== digits(car.plateNumber)) {
      const verification = await verifyPlateOrThrow(updates.plateNumber);
      Object.assign(updates, verifiedCarFields(verification));
    } else {
      delete updates.plateNumber;
    }
    Object.assign(car, updates);
  } else {
    Object.assign(car, {
      description: updates.description ?? car.description,
      images: updates.images ?? car.images,
    });
  }

  await car.save();
  res.json(car);
}

/**
 * DELETE /cars/:id — removes a car listing. loadCar + enforceCarDeleteWindow ran
 * first: req.car exists and a non-admin caller is the owner inside the removal
 * window. The auction-state checks stay here: a sold car is kept as the sale record,
 * an owner cannot delete a car with an active auction, and every remaining auction of
 * the car is cancelled before the document goes.
 * Responds with JSON { ok: true }, or throws 403/404.
 */
export async function deleteCar(req, res) {
  const car = req.car;
  if (!car) throw createError(404, 'Car not found');

  if (await Auction.exists({ carId: car._id, status: 'sold' })) {
    throw createError(403, 'Cannot remove a car that has been sold in an auction. Records must be preserved.');
  }

  if (!isAdmin(req.user)) {
    const activeAuction = await Auction.findOne({ carId: car._id, status: { $nin: AUCTION_FINAL_STATUSES } }).select('status');
    if (activeAuction) {
      throw createError(403, 'Cannot remove a car with an active auction. Please cancel first.');
    }
  }

  // Only auctions still running are cancelled; ended and sold ones keep their final
  // status as history, exactly as releasePlateForReuse does.
  await Auction.updateMany({ carId: car._id, status: { $nin: AUCTION_FINAL_STATUSES } }, { status: 'cancelled' });
  await car.deleteOne();
  res.json({ ok: true });
}
