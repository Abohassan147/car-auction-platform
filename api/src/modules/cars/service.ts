/**
 * Car listings: creating one from a registry-verified plate, editing it, removing it.
 * Ported from server/src/controllers/carController.js and middlewares/ownership.js.
 */
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { AUCTION_FINAL_STATUSES, OWNER_AUCTION_SELF_CANCEL_WINDOW_MS, type AuctionStatus } from '@shared';
import type { DbOrTx, Tx } from '../../db/client.ts';
import { auctions, cars, categories, outbox, uploads, type Car, type User } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import type { GovernmentMeta, PlateRegistry } from '../../services/plateRegistry.ts';
import { findActiveAuction } from '../auctions/service.ts';
import type { MarketContext } from '../context.ts';
import { claimUploads, deleteUploads } from '../media/uploads.ts';
import { assertMayList } from '../verification/routes.ts';

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];

export interface CarInput {
  plateNumber: string;
  categoryId: string;
  make?: string;
  model?: string;
  year?: number;
  vin?: string;
  color?: string;
  fuelType?: string;
  kinuyMishari?: string;
  mileage: number;
  hand?: number;
  description: string;
  isDamaged: boolean;
  images: string[];
}

/** The fields an owner may change after listing. Everything else needs an administrator. */
export interface OwnerCarUpdate {
  description?: string;
  images?: string[];
}

export interface AdminCarUpdate extends OwnerCarUpdate {
  plateNumber?: string;
  categoryId?: string;
  make?: string;
  model?: string;
  year?: number;
  vin?: string;
  color?: string;
  fuelType?: string;
  kinuyMishari?: string;
  mileage?: number;
  hand?: number;
  isDamaged?: boolean;
  status?: Car['status'];
}

/**
 * Looks a plate up, or throws the status the client can act on: 400 for a plate the
 * registry does not know, 503 when the registry could not be asked.
 */
async function verifyPlateOrThrow(plates: PlateRegistry, plateNumber: string) {
  const verification = await plates.verify(plateNumber);
  if (verification.found) return verification;
  if (verification.reason === 'upstream_error') throw new AppError(503, 'REGISTRY_UNAVAILABLE', verification.error);
  throw new AppError(
    400,
    verification.reason === 'invalid_format' ? 'INVALID_PLATE' : 'PLATE_NOT_FOUND',
    verification.error
  );
}

/** What a successful lookup writes on the car. Used by create and by an admin's plate change. */
function registryFields(normalizedPlate: string, meta: GovernmentMeta, now: Date) {
  return {
    plateNumber: normalizedPlate,
    governmentVerified: true,
    governmentVerifiedAt: now,
    govOwnership: meta.ownership || null,
    govLicenseValidUntil: meta.licenseValidUntil || null,
  };
}

async function assertCategoryExists(tx: Tx | MarketContext['db'], categoryId: string): Promise<void> {
  const [category] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, categoryId));
  if (!category) throw new AppError(400, 'INVALID_CATEGORY', 'Invalid category');
}

/**
 * Makes an already-listed plate available for a new listing, or refuses.
 *
 * Plate numbers are public (every auction page shows one), so this decides who may
 * replace an existing listing:
 * - a car listed by someone else is never touched, or anyone could take down a
 *   competitor's listing by typing its plate;
 * - a car with an auction still open blocks reuse;
 * - a car that was sold stays as the record of that sale;
 * - otherwise the owner (or an administrator) is replacing their own stale listing,
 *   and the old one is removed.
 */
async function releasePlateForReuse(tx: Tx, plateNumber: string, user: User, now: Date): Promise<void> {
  const [existing] = await tx
    .select()
    .from(cars)
    .where(and(eq(cars.plateNumber, plateNumber), isNull(cars.deletedAt)))
    .for('update');
  if (!existing) return;

  if (existing.createdBy !== user.id && user.role !== 'admin') {
    throw new AppError(409, 'PLATE_IN_USE', 'This plate number is already registered to another seller.');
  }
  const active = await findActiveAuction(tx, existing.id);
  if (active) {
    throw new AppError(
      409,
      'PLATE_IN_USE',
      `This plate number is already in use for another listing with an active auction (status: ${active.status}). Please cancel or end the auction first.`
    );
  }
  const [sold] = await tx
    .select({ id: auctions.id })
    .from(auctions)
    .where(and(eq(auctions.carId, existing.id), eq(auctions.status, 'sold')))
    .limit(1);
  if (sold || existing.status === 'sold') {
    throw new AppError(
      409,
      'PLATE_IN_USE',
      'This plate number belongs to a car that was sold in an auction. Sale records are preserved; please open a service ticket.'
    );
  }
  await tx.update(cars).set({ deletedAt: now }).where(eq(cars.id, existing.id));
}

/**
 * A listing's photos are files its owner uploaded for that, or the app's own demo
 * paths. References already on the car are left alone.
 */
async function claimCarImages(
  tx: DbOrTx,
  user: User,
  images: readonly string[],
  already: readonly string[] = []
): Promise<void> {
  const fresh = images.filter((reference) => !reference.startsWith('/') && !already.includes(reference));
  await claimUploads(tx, user, 'car_image', fresh);
}

/** Deletes the files of photos taken off a car, unless one of its auctions still shows them. */
async function deleteRemovedImages(ctx: MarketContext, car: Car, kept: readonly string[]): Promise<void> {
  const removed = car.images.filter((reference) => !reference.startsWith('/') && !kept.includes(reference));
  if (removed.length === 0) return;
  const shown = await ctx.db.select({ media: auctions.media }).from(auctions).where(eq(auctions.carId, car.id));
  const inUse = new Set(shown.flatMap((row) => row.media.map((item) => item.key)));
  const gone = removed.filter((reference) => !inUse.has(reference));
  if (gone.length === 0) return;
  const rows = await ctx.db
    .select({ id: uploads.id, key: uploads.key })
    .from(uploads)
    .where(inArray(uploads.key, gone));
  await deleteUploads(ctx.uploads, rows);
}

export async function createCar(ctx: MarketContext, user: User, input: CarInput, now: Date = new Date()): Promise<Car> {
  await assertMayList(ctx.db, user);
  await assertCategoryExists(ctx.db, input.categoryId);
  const { normalizedPlate, governmentMeta: meta } = await verifyPlateOrThrow(ctx.plates, input.plateNumber);

  // What the registry knows about the vehicle wins over what the seller typed; the
  // form only fills the gaps the registry leaves.
  const make = meta.make || input.make;
  const model = meta.model || input.model;
  const year = meta.year ?? input.year;
  if (!make || !model || !year) {
    throw new AppError(400, 'VALIDATION_ERROR', 'make, model and year are required for this vehicle');
  }

  try {
    return await ctx.db.transaction(async (tx) => {
      await releasePlateForReuse(tx, normalizedPlate, user, now);
      await claimCarImages(tx, user, input.images);
      const [car] = await tx
        .insert(cars)
        .values({
          ...registryFields(normalizedPlate, meta, now),
          make,
          model,
          year,
          vin: meta.vin || input.vin || null,
          color: meta.color || input.color || null,
          fuelType: meta.fuelType || input.fuelType || null,
          kinuyMishari: meta.kinuyMishari || input.kinuyMishari || null,
          mileage: input.mileage,
          hand: input.hand ?? null,
          description: input.description,
          isDamaged: input.isDamaged,
          images: input.images,
          categoryId: input.categoryId,
          createdBy: user.id,
        })
        .returning();
      if (!car) throw new Error('Car insert returned no row');
      return car;
    });
  } catch (error) {
    // Two requests listing the same plate at once: the index lets one through.
    if (isUniqueViolation(error, 'cars_plate_number_key')) {
      throw new AppError(409, 'PLATE_IN_USE', 'This plate number is already listed.');
    }
    throw error;
  }
}

async function loadCar(ctx: MarketContext, carId: string): Promise<Car> {
  const [car] = await ctx.db
    .select()
    .from(cars)
    .where(and(eq(cars.id, carId), isNull(cars.deletedAt)));
  if (!car) throw new AppError(404, 'CAR_NOT_FOUND', 'Car not found');
  return car;
}

export async function updateCarAsOwner(ctx: MarketContext, user: User, carId: string, update: OwnerCarUpdate) {
  const car = await loadCar(ctx, carId);
  if (car.createdBy !== user.id) throw new AppError(403, 'FORBIDDEN', 'You are not allowed to edit this car');
  // Bids are binding, and they were made on the listing as it read then.
  const running = await findActiveAuction(ctx.db, car.id);
  if (running && running.bidsCount > 0) {
    throw new AppError(
      409,
      'LISTING_LOCKED',
      'This listing has bids and can no longer be edited. Open a support ticket if something needs correcting.'
    );
  }
  const images = update.images ?? car.images;
  const updated = await ctx.db.transaction(async (tx) => {
    await claimCarImages(tx, user, images, car.images);
    const [row] = await tx
      .update(cars)
      .set({ description: update.description ?? car.description, images })
      .where(eq(cars.id, car.id))
      .returning();
    return row!;
  });
  await deleteRemovedImages(ctx, car, images);
  return updated;
}

export async function updateCarAsAdmin(
  ctx: MarketContext,
  carId: string,
  update: AdminCarUpdate,
  now: Date = new Date(),
  actor?: User
) {
  const car = await loadCar(ctx, carId);
  if (actor && update.images) await claimCarImages(ctx.db, actor, update.images, car.images);
  const { plateNumber, ...fields } = update;
  if (fields.categoryId) await assertCategoryExists(ctx.db, fields.categoryId);

  let registry = {};
  const digits = (value: string) => value.replace(/\D/g, '');
  if (plateNumber !== undefined && digits(plateNumber) !== digits(car.plateNumber)) {
    const verification = await verifyPlateOrThrow(ctx.plates, plateNumber);
    registry = registryFields(verification.normalizedPlate, verification.governmentMeta, now);
  }

  try {
    const [updated] = await ctx.db
      .update(cars)
      .set({ ...fields, ...registry })
      .where(eq(cars.id, car.id))
      .returning();
    return { before: car, car: updated! };
  } catch (error) {
    if (isUniqueViolation(error, 'cars_plate_number_key')) {
      throw new AppError(409, 'PLATE_IN_USE', 'This plate number is already listed.');
    }
    throw error;
  }
}

/**
 * Removes a listing. The owner may do it shortly after creating it and only while no
 * auction of the car is open; an administrator always may, and any open auction is
 * cancelled with it. A car that was sold is never removed.
 * @returns the removed car and how many auctions were cancelled with it.
 */
export async function deleteCar(ctx: MarketContext, user: User, carId: string, now: Date = new Date()) {
  return ctx.db.transaction(async (tx) => {
    const [car] = await tx
      .select()
      .from(cars)
      .where(and(eq(cars.id, carId), isNull(cars.deletedAt)))
      .for('update');
    if (!car) throw new AppError(404, 'CAR_NOT_FOUND', 'Car not found');

    const isAdmin = user.role === 'admin';
    if (!isAdmin) {
      if (car.createdBy !== user.id) throw new AppError(403, 'FORBIDDEN', 'You are not allowed to remove this car');
      if (now.getTime() - car.createdAt.getTime() > OWNER_AUCTION_SELF_CANCEL_WINDOW_MS) {
        throw new AppError(403, 'REMOVE_WINDOW_EXPIRED', 'Removal window expired. Please open a service ticket.');
      }
    }

    const [sold] = await tx
      .select({ id: auctions.id })
      .from(auctions)
      .where(and(eq(auctions.carId, car.id), eq(auctions.status, 'sold')))
      .limit(1);
    if (sold || car.status === 'sold') {
      throw new AppError(
        403,
        'CAR_SOLD',
        'Cannot remove a car that has been sold in an auction. Records must be preserved.'
      );
    }
    if (!isAdmin && (await findActiveAuction(tx, car.id))) {
      throw new AppError(
        403,
        'CAR_HAS_ACTIVE_AUCTION',
        'Cannot remove a car with an active auction. Please cancel first.'
      );
    }

    // Only auctions still open are cancelled; finished ones keep their outcome.
    const cancelled = await tx
      .update(auctions)
      .set({ status: 'cancelled' })
      .where(and(eq(auctions.carId, car.id), notInArray(auctions.status, finalStatuses)))
      .returning({ id: auctions.id, sellerUserId: auctions.sellerUserId, bidsCount: auctions.bidsCount });
    if (cancelled.length > 0) {
      await tx.insert(outbox).values(
        cancelled.map((auction) => ({
          topic: 'auction.cancelled',
          payload: { auctionId: auction.id, sellerUserId: auction.sellerUserId, bidsCount: auction.bidsCount },
        }))
      );
    }
    await tx.update(cars).set({ deletedAt: now }).where(eq(cars.id, car.id));
    return { car, cancelledAuctions: cancelled.length };
  });
}
