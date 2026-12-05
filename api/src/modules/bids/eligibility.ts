/**
 * What bidding and buying outright have in common: who may do it, on which auctions,
 * how a refusal is shaped, and the audit row every attempt leaves behind.
 */
import { eq } from 'drizzle-orm';
import { agorotToShekels, depositFor, isAuctionOver, isDueToGoLive } from '@shared';
import type { Tx } from '../../db/client.ts';
import { auctions, bidEvents, outbox, users, type Auction } from '../../db/schema.ts';
import { finalizeLockedAuction, isMarketplacePaused } from '../auctions/lifecycle.ts';
import { loadMoneySettings } from '../money/settings.ts';
import { hasActiveHold, hasUnpaidFees } from '../money/standing.ts';

export type BidRejectionCode =
  | 'AUCTION_NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'ADMIN_CANNOT_BID'
  | 'ACCOUNT_RESTRICTED'
  | 'ACCOUNT_NOT_VERIFIED'
  | 'MARKETPLACE_PAUSED'
  | 'AUCTION_SUSPENDED'
  | 'AUCTION_NOT_AVAILABLE'
  | 'AUCTION_ENDED'
  | 'AUCTION_NOT_LIVE'
  | 'SELLER_CANNOT_BID'
  | 'ALREADY_HIGHEST_BIDDER'
  | 'INVALID_AMOUNT'
  | 'BID_TOO_LOW'
  | 'BID_TOO_HIGH'
  | 'LARGE_BID_UNCONFIRMED'
  | 'BUY_NOW_NOT_AVAILABLE'
  | 'OUTSTANDING_FEES'
  | 'DEPOSIT_REQUIRED';

export interface BidRejected {
  ok: false;
  status: number;
  code: BidRejectionCode;
  message: string;
  /** Smallest bid, in shekels, that would currently be accepted (BID_TOO_LOW only). */
  minimumBid?: number;
  /** The deposit, in shekels, to put down before bidding (DEPOSIT_REQUIRED only). */
  deposit?: number;
}

export const reject = (
  status: number,
  code: BidRejectionCode,
  message: string,
  minimumBid?: number,
  deposit?: number
): BidRejected => ({
  ok: false,
  status,
  code,
  message,
  ...(minimumBid === undefined ? {} : { minimumBid }),
  ...(deposit === undefined ? {} : { deposit }),
});

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a request came from, recorded on its audit row. */
export interface RequestOrigin {
  ip?: string;
  userAgent?: string;
  deviceId?: string;
}

export interface AuctionSummary {
  id: string;
  status: Auction['status'];
  /** Shekels. The start price until the first bid. */
  currentPrice: number;
  bidsCount: number;
  endsAt: Date;
}

export function summarize(auction: Auction): AuctionSummary {
  return {
    id: auction.id,
    status: auction.status,
    currentPrice: agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot),
    bidsCount: auction.bidsCount,
    endsAt: auction.endsAt,
  };
}

/**
 * Decides whether this user may bid on this auction right now, whatever the amount.
 * The caller holds the auction's row lock. Two state changes can happen on the way and
 * are kept even when the answer is a refusal: an auction whose end time passed is
 * closed, and one whose start time passed is opened.
 *
 * @returns the refusal, or the auction as it now stands.
 */
export async function checkEligibility(
  tx: Tx,
  auction: Auction,
  userId: string,
  now: Date
): Promise<BidRejected | Auction> {
  const [user] = await tx
    .select({
      role: users.role,
      status: users.status,
      isEmailVerified: users.isEmailVerified,
      isPhoneVerified: users.isPhoneVerified,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!user || user.deletedAt) return reject(401, 'UNAUTHORIZED', 'Unauthorized');
  // Admins moderate auctions and can list on behalf of sellers; bidding would be
  // self-dealing on a market they control.
  if (user.role === 'admin') return reject(403, 'ADMIN_CANNOT_BID', 'Administrators cannot place bids');
  if (user.status !== 'ACTIVE') {
    return reject(403, 'ACCOUNT_RESTRICTED', 'Your account is not allowed to bid at the moment');
  }
  if (!user.isEmailVerified || !user.isPhoneVerified) {
    return reject(403, 'ACCOUNT_NOT_VERIFIED', 'Verify your email and phone number before bidding');
  }

  if (await isMarketplacePaused(tx)) {
    return reject(503, 'MARKETPLACE_PAUSED', 'Auctions are paused by an administrator');
  }
  if (auction.isSuspended) {
    return reject(403, 'AUCTION_SUSPENDED', 'This auction is suspended by an administrator');
  }
  if (auction.status === 'cancelled') {
    return reject(400, 'AUCTION_NOT_AVAILABLE', 'Auction is not available for bidding');
  }
  if (isAuctionOver(auction, now)) {
    // Close it here, under the lock, so the caller's next read shows the outcome.
    await finalizeLockedAuction(tx, auction, now);
    return reject(400, 'AUCTION_ENDED', 'Auction ended');
  }

  let current = auction;
  if (isDueToGoLive(auction, now)) {
    const [opened] = await tx.update(auctions).set({ status: 'live' }).where(eq(auctions.id, auction.id)).returning();
    if (!opened) throw new Error(`Auction ${auction.id} disappeared while locked`);
    await tx.insert(outbox).values({
      topic: 'auction.live',
      payload: { auctionId: auction.id, endsAt: auction.endsAt.toISOString() },
    });
    current = opened;
  }
  if (current.status !== 'live') return reject(400, 'AUCTION_NOT_LIVE', 'Auction not live yet');

  if (current.sellerUserId === userId) {
    return reject(403, 'SELLER_CANNOT_BID', 'Sellers cannot bid on their own auctions');
  }

  // Money last, so that someone who could not bid anyway is never sent to put down a deposit.
  const money = await loadMoneySettings(tx);
  if (money.enabled) {
    if (await hasUnpaidFees(tx, userId)) {
      return reject(403, 'OUTSTANDING_FEES', 'You have an unpaid fee. Pay it before bidding.');
    }
    if (!(await hasActiveHold(tx, current.id, userId))) {
      const price = agorotToShekels(current.currentPriceAgorot ?? current.startPriceAgorot);
      const deposit = agorotToShekels(depositFor(price, money.depositTiers));
      return reject(
        402,
        'DEPOSIT_REQUIRED',
        `A refundable deposit of ${deposit} is needed to bid.`,
        undefined,
        deposit
      );
    }
  }
  return current;
}

export interface AttemptRecord extends RequestOrigin {
  auctionId: string;
  userId: string;
  bidId: string | null;
  amountAgorot: number | null;
  outcome: 'accepted' | 'rejected';
  reason: string | null;
}

/** Writes the audit row for one attempt. */
export async function recordAttempt(tx: Tx, attempt: AttemptRecord): Promise<void> {
  await tx.insert(bidEvents).values({
    auctionId: attempt.auctionId,
    userId: attempt.userId,
    bidId: attempt.bidId,
    amountAgorot: attempt.amountAgorot,
    outcome: attempt.outcome,
    reason: attempt.reason,
    ip: attempt.ip ?? null,
    userAgent: attempt.userAgent?.slice(0, 512) ?? null,
    deviceId: attempt.deviceId?.slice(0, 128) ?? null,
  });
}
