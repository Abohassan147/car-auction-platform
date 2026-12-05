/**
 * Reference data the client needs before anyone signs in: the policy numbers, the
 * list of categories, and the vehicle-registry lookup behind the "sell" form.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ANTI_SNIPING_EXTENSION_MS,
  ANTI_SNIPING_WINDOW_MS,
  DEFAULT_AUCTION_DURATION_MS,
  MAX_ANTI_SNIPING_EXTENSIONS,
  MAX_AUCTION_DURATION_MS,
  MAX_BID_AMOUNT,
  MAX_LISTING_IMAGES,
  MIN_BID_INCREMENT_RATIO,
  OWNER_AUCTION_SELF_CANCEL_WINDOW_MS,
} from '@shared';
import { categories, type Category } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { limit, requireRole } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import type { MarketContext } from '../context.ts';

/** The numbers the client shows as hints. The server enforces every one of them itself. */
export const PUBLIC_POLICY = Object.freeze({
  minBidIncrementRatio: MIN_BID_INCREMENT_RATIO,
  maxBidAmount: MAX_BID_AMOUNT,
  ownerSelfCancelWindowMs: OWNER_AUCTION_SELF_CANCEL_WINDOW_MS,
  antiSnipingWindowMs: ANTI_SNIPING_WINDOW_MS,
  antiSnipingExtensionMs: ANTI_SNIPING_EXTENSION_MS,
  maxAntiSnipingExtensions: MAX_ANTI_SNIPING_EXTENSIONS,
  defaultAuctionDurationMs: DEFAULT_AUCTION_DURATION_MS,
  maxAuctionDurationMs: MAX_AUCTION_DURATION_MS,
  maxListingImages: MAX_LISTING_IMAGES,
});

const presentCategory = (category: Category) => ({
  _id: category.id,
  id: category.id,
  name: category.name,
  slug: category.slug,
  description: category.description ?? '',
});

const shortText = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((value) => value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1).max(max));
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may contain lowercase letters, digits and single hyphens')
  .max(120);
const categoryBody = z.object({ name: shortText(120), slug, description: z.string().max(1000).default('') });
const categoryUpdateBody = categoryBody.partial();
const params = z.object({ id: uuid });

const slugTaken = (error: unknown): never => {
  if (isUniqueViolation(error, 'categories_slug_key')) throw new AppError(409, 'SLUG_IN_USE', 'Slug already exists');
  throw error;
};

/** Routes under /api: /policy, /categories and /integration/plate/verify. */
export function catalogRoutes(ctx: MarketContext) {
  const { db } = ctx;
  return async function routes(app: FastifyInstance): Promise<void> {
    app.get('/policy', async (_request, reply) => {
      void reply.header('cache-control', 'public, max-age=600');
      return {
        ...PUBLIC_POLICY,
        // Whether the sign-in and registration forms must carry a Turnstile token.
        captchaRequired: Boolean(ctx.env.TURNSTILE_SECRET_KEY),
        termsVersion: ctx.env.TERMS_VERSION,
      };
    });

    app.get('/categories', async () => {
      const rows = await db.select().from(categories).orderBy(asc(categories.name));
      // The catch-all goes last, wherever its name sorts.
      const isOther = (category: Category) => category.slug === 'other';
      return [...rows.filter((c) => !isOther(c)), ...rows.filter(isOther)].map(presentCategory);
    });

    app.post('/categories', async (request, reply) => {
      requireRole(request, 'admin');
      const [category] = await db
        .insert(categories)
        .values(parse(categoryBody, request.body))
        .returning()
        .catch(slugTaken);
      await recordAdminAction(db, request, {
        action: 'create_category',
        targetType: 'Category',
        targetId: category!.id,
      });
      return reply.status(201).send(presentCategory(category!));
    });

    app.put('/categories/:id', async (request) => {
      requireRole(request, 'admin');
      const { id } = parse(params, request.params);
      const [category] = await db
        .update(categories)
        .set(parse(categoryUpdateBody, request.body))
        .where(eq(categories.id, id))
        .returning()
        .catch(slugTaken);
      if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found');
      await recordAdminAction(db, request, { action: 'update_category', targetType: 'Category', targetId: id });
      return presentCategory(category);
    });

    app.delete('/categories/:id', async (request) => {
      requireRole(request, 'admin');
      const { id } = parse(params, request.params);
      const deleted = await db
        .delete(categories)
        .where(eq(categories.id, id))
        .returning()
        .catch((error: unknown) => {
          // Cars are filed under it; removing it would leave them without a category.
          if (
            (error as { cause?: { code?: string } }).cause?.code === '23503' ||
            (error as { code?: string }).code === '23503'
          ) {
            throw new AppError(409, 'CATEGORY_IN_USE', 'This category still has cars in it');
          }
          throw error;
        });
      if (deleted.length === 0) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found');
      await recordAdminAction(db, request, {
        action: 'delete_category',
        targetType: 'Category',
        targetId: id,
        metadata: { slug: deleted[0]!.slug },
      });
      return { ok: true };
    });

    // A plate the registry does not know is a successful lookup with found:false (200).
    // 400 is for input that cannot be a plate, 503 for a registry that did not answer.
    app.post('/integration/plate/verify', limit(10), async (request, reply) => {
      const plateNumber = (request.body as { plateNumber?: unknown } | undefined)?.plateNumber;
      const result = await ctx.plates.verify(plateNumber);
      if (result.found) return result;
      const status = result.reason === 'invalid_format' ? 400 : result.reason === 'upstream_error' ? 503 : 200;
      return reply.status(status).send(result);
    });
  };
}
