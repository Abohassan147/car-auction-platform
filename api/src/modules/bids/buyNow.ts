/**
 * Buying a car outright at the seller's buy-now price, which ends the auction on the
 * spot. Same lock, same eligibility rules and same audit trail as a bid.
 *
 * The option exists only while the bidding is still below the buy-now price. Once
 * bidders have pushed the price to it or past it, the auction runs to its end like
 * any other.
 */
import { and, desc, eq } from 'drizzle-orm';
import { agorotToShekels } from '@shared';
import type { Db, Tx } from '../../db/client.ts';
import { auctions, bids, outbox, type Bid } from '../../db/schema.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import { openDeal } from '../money/openDeal.ts';
import {
  UUID_PATTERN,
  checkEligibility,
  recordAttempt,
  reject,
  summarize,
  type AuctionSummary,
  type BidRejected,
  type RequestOrigin,
} from './eligibility.ts';

export interface BuyNowInput extends RequestOrigin {
  auctionId: string;
  userId: string;
  /** Client-generated key; a retry with the same key returns the original purchase. */
  idempotencyKey?: string;
  /** Overridable for tests. */
  now?: Date;
}

export interface BuyNowAccepted {
  ok: true;
  replayed: boolean;
  bid: Bid;
  auction: AuctionSummary;
}

export type BuyNowResult = BuyNowAccepted | BidRejected;

async function decide(tx: Tx, input: BuyNowInput, now: Date): Promise<BuyNowResult> {
  const { auctionId, userId } = input;

  const locked = await lockAuction(tx, auctionId);
  if (!locked) return reject(404, 'AUCTION_NOT_FOUND', 'Auction not found');

  if (input.idempotencyKey) {
    const [existing] = await tx
      .select()
      .from(bids)
      .where(and(eq(bids.userId, userId), eq(bids.idempotencyKey, input.idempotencyKey)));
    if (existing) {
      if (existing.auctionId !== auctionId || existing.source !== 'buy_now') {
        return reject(400, 'INVALID_AMOUNT', 'This idempotency key was already used for a different bid');
      }
      return { ok: true, replayed: true, bid: existing, auction: summarize(locked) };
    }
  }

  const eligible = await checkEligibility(tx, locked, userId, now);
  if ('ok' in eligible) return eligible;
  const auction = eligible;

  const price = auction.buyNowPriceAgorot;
  const current = auction.currentPriceAgorot ?? auction.startPriceAgorot;
  if (price === null || (auction.bidsCount > 0 && current >= price)) {
    return reject(400, 'BUY_NOW_NOT_AVAILABLE', 'This auction cannot be bought outright');
  }

  const [top] = await tx
    .select({ userId: bids.userId })
    .from(bids)
    .where(eq(bids.auctionId, auction.id))
    .orderBy(desc(bids.amountAgorot))
    .limit(1);

  const [bid] = await tx
    .insert(bids)
    .values({
      auctionId: auction.id,
      userId,
      amountAgorot: price,
      source: 'buy_now',
      idempotencyKey: input.idempotencyKey ?? null,
    })
    .returning();
  if (!bid) throw new Error('Bid insert returned no row');

  // The end time moves to now, but never to or before the start (a table constraint).
  const endedAt = new Date(Math.max(now.getTime(), auction.startsAt.getTime() + 1));
  const [sold] = await tx
    .update(auctions)
    .set({
      status: 'sold',
      winnerBidId: bid.id,
      winnerUserId: userId,
      currentPriceAgorot: price,
      bidsCount: auction.bidsCount + 1,
      endsAt: endedAt,
      dealStatus: 'pending',
    })
    .where(eq(auctions.id, auction.id))
    .returning();
  if (!sold) throw new Error(`Auction ${auction.id} disappeared while locked`);
  await openDeal(tx, sold, now);

  const bidders = await tx.selectDistinct({ userId: bids.userId }).from(bids).where(eq(bids.auctionId, auction.id));

  await tx.insert(outbox).values({
    topic: 'auction.closed',
    payload: {
      auctionId: sold.id,
      status: sold.status,
      winnerUserId: userId,
      sellerUserId: sold.sellerUserId,
      loserUserIds: bidders.map((b) => b.userId).filter((id) => id !== userId),
      // Whoever was leading lost the car without being outbid in the usual way.
      previousBidderUserId: top?.userId ?? null,
      finalPriceAgorot: price,
      reserveMet: true,
      buyNow: true,
      bidsCount: sold.bidsCount,
      endsAt: sold.endsAt.toISOString(),
      bid: {
        id: bid.id,
        userId: bid.userId,
        amountAgorot: bid.amountAgorot,
        source: bid.source,
        createdAt: bid.createdAt.toISOString(),
      },
    },
  });

  return { ok: true, replayed: false, bid, auction: summarize(sold) };
}

export async function buyNow(db: Db, input: BuyNowInput): Promise<BuyNowResult> {
  const now = input.now ?? new Date();
  if (!UUID_PATTERN.test(input.auctionId)) return reject(404, 'AUCTION_NOT_FOUND', 'Auction not found');
  if (!UUID_PATTERN.test(input.userId)) return reject(401, 'UNAUTHORIZED', 'Unauthorized');

  return db.transaction(async (tx) => {
    const result = await decide(tx, input, now);
    if (!(result.ok && result.replayed)) {
      await recordAttempt(tx, {
        auctionId: input.auctionId,
        userId: input.userId,
        bidId: result.ok ? result.bid.id : null,
        amountAgorot: result.ok ? result.bid.amountAgorot : null,
        outcome: result.ok ? 'accepted' : 'rejected',
        reason: result.ok ? 'BUY_NOW' : result.code,
        ip: input.ip,
        userAgent: input.userAgent,
        deviceId: input.deviceId,
      });
    }
    return result;
  });
}

/** The buy-now price a visitor can still use, in shekels, or null. */
export function availableBuyNowPrice(auction: {
  status: string;
  isSuspended: boolean;
  bidsCount: number;
  buyNowPriceAgorot: number | null;
  currentPriceAgorot: number | null;
  startPriceAgorot: number;
}): number | null {
  if (auction.buyNowPriceAgorot === null) return null;
  if (auction.isSuspended || !['live', 'upcoming'].includes(auction.status)) return null;
  const current = auction.currentPriceAgorot ?? auction.startPriceAgorot;
  if (auction.bidsCount > 0 && current >= auction.buyNowPriceAgorot) return null;
  return agorotToShekels(auction.buyNowPriceAgorot);
}
