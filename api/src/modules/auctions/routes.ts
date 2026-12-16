import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AUCTION_STATUSES, MAX_BID_AMOUNT, MAX_LISTING_IMAGES, agorotToShekels } from '@shared';
import {
  limit,
  requireCurrentTerms,
  requireOwner,
  requireRole,
  requireUser,
  requireVerifiedTrader,
} from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { isStorableImageRef } from '../../services/media.ts';
import { buyNow } from '../bids/buyNow.ts';
import { deviceIdHeader, header, idempotencyKeyHeader } from '../bids/routes.ts';
import type { MarketContext } from '../context.ts';
import { presentAuction, presentMedia } from './present.ts';
import { AUCTION_SORT_VALUES } from './query.ts';
import { cancelAuction, createAuction, deleteAuction, getAuctionDetail, listAuctions, toViewer } from './service.ts';

/** A value from the query string: "" means "not given". */
const fromQuery = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const listQuery = z.object({
  status: fromQuery(z.enum(AUCTION_STATUSES)),
  q: fromQuery(z.string().max(100)),
  sort: fromQuery(z.enum(AUCTION_SORT_VALUES)),
  category: fromQuery(uuid),
  minPrice: fromQuery(z.coerce.number().min(0).max(MAX_BID_AMOUNT)),
  maxPrice: fromQuery(z.coerce.number().min(0).max(MAX_BID_AMOUNT)),
  page: fromQuery(z.coerce.number().int().min(1).max(100_000)),
  limit: fromQuery(z.coerce.number().int().min(1).max(100)),
});

/** A price in whole shekels. */
const price = z.number().int('Prices must be whole shekels').positive().max(MAX_BID_AMOUNT);
const optionalPrice = z.preprocess((value) => (value === '' ? null : value), price.nullish());

const createBody = z.object({
  carId: uuid,
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  startPrice: price,
  /** Kept secret. Below it the auction ends without a sale. */
  reservePrice: optionalPrice,
  /** A price at which a buyer can end the auction on the spot. */
  buyNowPrice: optionalPrice,
  media: z
    .array(
      z.object({
        type: z.enum(['image', 'video']).default('image'),
        key: z.string().trim().refine(isStorableImageRef, 'Invalid media key'),
        cover: z.boolean().default(false),
      })
    )
    .max(MAX_LISTING_IMAGES)
    .optional(),
});

const params = z.object({ id: uuid });

/** Cancels an auction for its seller or an administrator, whichever the caller is. */
function cancelHandler(ctx: MarketContext, adminOnly: boolean) {
  return async function cancel(request: FastifyRequest) {
    const user = adminOnly ? requireRole(request, 'admin') : requireUser(request);
    const { id } = parse(params, request.params);
    const { before, auction } = await cancelAuction(ctx, user, id);
    if (user.role === 'admin') {
      await recordAdminAction(ctx.db, request, {
        action: 'cancel_auction',
        targetType: 'Auction',
        targetId: auction.id,
        metadata: { statusBefore: before.status, bidsCount: before.bidsCount },
      });
    }
    return {
      ok: true,
      auction: {
        ...presentAuction(auction, toViewer(user)),
        carId: auction.carId,
        media: presentMedia(auction, ctx.media),
      },
    };
  };
}

/** Routes under /api/auctions. */
export function auctionRoutes(ctx: MarketContext) {
  return async function routes(app: FastifyInstance): Promise<void> {
    // Generous enough for a page that refreshes every few seconds, tight enough to slow a scraper.
    app.get('/', limit(300), async (request) =>
      listAuctions(ctx, parse(listQuery, request.query), toViewer(request.auth?.user))
    );

    app.get('/:id', limit(300), async (request) => {
      const { id } = parse(params, request.params);
      return getAuctionDetail(ctx, id, toViewer(request.auth?.user));
    });

    app.post('/', limit(10), async (request, reply) => {
      const user = requireVerifiedTrader(request);
      requireCurrentTerms(request, user);
      const auction = await createAuction(ctx, user, parse(createBody, request.body));
      return reply.status(201).send(auction);
    });

    app.post('/:id/cancel', limit(10), cancelHandler(ctx, false));

    app.post('/:id/buy-now', limit(10), async (request, reply) => {
      const user = requireUser(request);
      requireCurrentTerms(request, user);
      const { id } = parse(params, request.params);
      const result = await buyNow(ctx.db, {
        auctionId: id,
        userId: user.id,
        idempotencyKey: parse(idempotencyKeyHeader, header(request.headers['idempotency-key'])),
        ip: request.ip,
        userAgent: header(request.headers['user-agent']),
        deviceId: deviceIdHeader.parse(header(request.headers['x-device-id'])),
      });
      if (!result.ok) {
        return reply.status(result.status).send({
          message: result.message,
          code: result.code,
          ...(result.deposit === undefined ? {} : { deposit: result.deposit }),
        });
      }
      const { bid, auction, replayed } = result;
      return reply.status(replayed ? 200 : 201).send({
        bid: {
          _id: bid.id,
          id: bid.id,
          auctionId: bid.auctionId,
          userId: bid.userId,
          amount: agorotToShekels(bid.amountAgorot),
          createdAt: bid.createdAt,
        },
        auction,
        replayed,
      });
    });

    app.delete('/:id', limit(10), async (request) => {
      // Removing an auction for good, bids and all, is not daily work.
      requireOwner(request);
      const { id } = parse(params, request.params);
      const auction = await deleteAuction(ctx, id);
      await recordAdminAction(ctx.db, request, {
        action: 'delete_auction',
        targetType: 'Auction',
        targetId: auction.id,
        metadata: { status: auction.status, carId: auction.carId },
      });
      return { ok: true, deletedBids: 0 };
    });
  };
}

/** POST /api/admin/auctions/:id/cancel: the path the admin screens call. */
export function adminAuctionRoutes(ctx: MarketContext) {
  return async function routes(app: FastifyInstance): Promise<void> {
    app.post('/:id/cancel', limit(10), cancelHandler(ctx, true));
  };
}
