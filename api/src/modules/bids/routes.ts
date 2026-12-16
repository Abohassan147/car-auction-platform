import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agorotToShekels } from '@shared';
import type { Db } from '../../db/client.ts';
import { limit, requireCurrentTerms, requireUser } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { placeBid } from './placeBid.ts';

const body = z
  .object({
    auctionId: uuid,
    /** The bid to place now, in whole shekels. */
    amount: z.number().optional(),
    /** The most the bidder will pay. The system keeps bidding for them up to it. */
    maxAmount: z.number().optional(),
    /** Sent after the bidder confirmed an amount far above the current price. */
    confirmLarge: z.boolean().optional(),
  })
  .refine((value) => value.amount !== undefined || value.maxAmount !== undefined, 'amount or maxAmount is required');

/** Sent by the client so a retried request cannot place the same bid twice. */
export const idempotencyKeyHeader = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, 'Idempotency-Key must be 8-128 letters, digits, "-" or "_"')
  .optional();
/** An id the client app keeps per browser. Recorded with each attempt; ignored when malformed. */
export const deviceIdHeader = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/)
  .optional()
  .catch(undefined);

export function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Routes under /api/bids. */
export function bidRoutes(db: Db) {
  return async function routes(app: FastifyInstance): Promise<void> {
    // The account's standing (status, verification, seller of this auction) is checked
    // inside the bid transaction, under the auction lock, and every refusal is audited.
    app.post('/', limit(30), async (request, reply) => {
      const user = requireUser(request);
      requireCurrentTerms(request, user);
      const input = parse(body, request.body);
      const result = await placeBid(db, {
        auctionId: input.auctionId,
        userId: user.id,
        amount: input.amount,
        maxAmount: input.maxAmount,
        confirmedLarge: input.confirmLarge,
        idempotencyKey: parse(idempotencyKeyHeader, header(request.headers['idempotency-key'])),
        ip: request.ip,
        userAgent: header(request.headers['user-agent']),
        deviceId: deviceIdHeader.parse(header(request.headers['x-device-id'])),
      });

      if (!result.ok) {
        const { status, code, message, minimumBid, deposit } = result;
        return reply.status(status).send({
          message,
          code,
          ...(minimumBid === undefined ? {} : { minimumBid }),
          ...(deposit === undefined ? {} : { deposit }),
        });
      }
      const { bid, auction, extended, replayed, leading, maxOnly, maxAmount } = result;
      // Only a new bid is a 201. A retry gets the original result, and a leader moving
      // their ceiling placed nothing.
      return reply.status(replayed || maxOnly ? 200 : 201).send({
        bid: {
          _id: bid.id,
          id: bid.id,
          auctionId: bid.auctionId,
          userId: bid.userId,
          amount: agorotToShekels(bid.amountAgorot),
          createdAt: bid.createdAt,
        },
        auction,
        extended,
        replayed,
        /** False when another bidder's maximum answered at once and they still lead. */
        leading,
        maxAmount,
      });
    });
  };
}
