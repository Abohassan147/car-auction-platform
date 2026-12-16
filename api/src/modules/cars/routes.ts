import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CAR_STATUSES, MAX_LISTING_IMAGES } from '@shared';
import { AppError } from '../../http/errors.ts';
import {
  limit,
  requireActiveUser,
  requireCurrentTerms,
  requireUser,
  requireVerifiedTrader,
} from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { isStorableImageRef } from '../../services/media.ts';
import { presentCar } from '../auctions/present.ts';
import type { MarketContext } from '../context.ts';
import { toStoredRef } from '../media/uploads.ts';
import { createCar, deleteCar, updateCarAsAdmin, updateCarAsOwner } from './service.ts';

/** Free text typed by a seller. Angle brackets are removed so it can never carry markup. */
const label = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((value) => value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max));
const optionalLabel = (max: number) => label(max).optional();

const description = z
  .string()
  .max(5000)
  .transform((value) => value.replace(/[<>]/g, '').trim());

/** References to photos already in storage. A web address or inline image data is refused. */
export const imageList = z
  .array(
    z.string().trim().refine(isStorableImageRef, 'Images must be uploaded first; links to other sites are not accepted')
  )
  .max(MAX_LISTING_IMAGES, `You can attach up to ${MAX_LISTING_IMAGES} images`);

const year = z
  .number()
  .int()
  .min(1900)
  .refine((value) => value <= new Date().getFullYear() + 1, 'year is in the future');
const mileage = z.number().int().min(0).max(5_000_000);
/** How many owners the car has had. An empty form field means "not given". */
const hand = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z.number().int().min(0).max(99).optional()
);

const createBody = z.object({
  plateNumber: z.string().trim().min(1).max(20),
  categoryId: uuid,
  make: optionalLabel(80),
  model: optionalLabel(80),
  year: year.optional(),
  vin: optionalLabel(40),
  color: optionalLabel(40),
  fuelType: optionalLabel(40),
  kinuyMishari: optionalLabel(80),
  mileage: mileage.default(0),
  hand,
  description: description.default(''),
  isDamaged: z.boolean().default(false),
  images: imageList.default([]),
});

const ownerUpdateBody = z.strictObject({ description: description.optional(), images: imageList.optional() });

const adminUpdateBody = z.object({
  description: description.optional(),
  images: imageList.optional(),
  plateNumber: z.string().trim().min(1).max(20).optional(),
  categoryId: uuid.optional(),
  make: label(80).pipe(z.string().min(1)).optional(),
  model: label(80).pipe(z.string().min(1)).optional(),
  year: year.optional(),
  vin: optionalLabel(40),
  color: optionalLabel(40),
  fuelType: optionalLabel(40),
  kinuyMishari: optionalLabel(80),
  mileage: mileage.optional(),
  hand,
  isDamaged: z.boolean().optional(),
  status: z.enum(CAR_STATUSES).optional(),
});

const params = z.object({ id: uuid });

/** Routes under /api/cars. */
export function carRoutes(ctx: MarketContext) {
  /** A form filled from our own image addresses sends them back; they are stored as the keys they stand for. */
  function withStoredRefs(body: unknown): unknown {
    const images = (body as { images?: unknown } | null)?.images;
    if (!Array.isArray(images)) return body;
    return {
      ...(body as object),
      images: images.map((value: unknown) =>
        typeof value === 'string' ? toStoredRef(ctx.uploads.baseUrl, value.trim()) : value
      ),
    };
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.post('/', limit(10), async (request, reply) => {
      const user = requireVerifiedTrader(request);
      requireCurrentTerms(request, user);
      const car = await createCar(ctx, user, parse(createBody, withStoredRefs(request.body)));
      return reply.status(201).send(presentCar(car, ctx.media));
    });

    app.put('/:id', limit(10), async (request) => {
      // An account that may not list may not rewrite a listing either.
      const user = requireActiveUser(request);
      const { id } = parse(params, request.params);
      if (user.role === 'admin') {
        const update = parse(adminUpdateBody, withStoredRefs(request.body));
        const { before, car } = await updateCarAsAdmin(ctx, id, update, new Date(), user);
        await recordAdminAction(ctx.db, request, {
          action: 'update_car',
          targetType: 'Car',
          targetId: car.id,
          metadata: { plateBefore: before.plateNumber, plateAfter: car.plateNumber },
        });
        return presentCar(car, ctx.media);
      }
      // An owner may change the description and the photos, nothing else.
      const sent = withStoredRefs(request.body);
      const body = ownerUpdateBody.safeParse(sent);
      if (!body.success) {
        const unknown = body.error.issues.flatMap((issue) => (issue.code === 'unrecognized_keys' ? issue.keys : []));
        if (unknown.length > 0) {
          throw new AppError(403, 'FORBIDDEN', `You cannot edit these fields: ${unknown.join(', ')}`);
        }
      }
      return presentCar(await updateCarAsOwner(ctx, user, id, parse(ownerUpdateBody, sent)), ctx.media);
    });

    app.delete('/:id', limit(10), async (request) => {
      const user = requireUser(request);
      const { id } = parse(params, request.params);
      const { car, cancelledAuctions } = await deleteCar(ctx, user, id);
      if (user.role === 'admin') {
        await recordAdminAction(ctx.db, request, {
          action: 'delete_car',
          targetType: 'Car',
          targetId: car.id,
          metadata: { plateNumber: car.plateNumber, cancelledAuctions },
        });
      }
      return { ok: true };
    });
  };
}
