/**
 * Placing a bid.
 *
 * The whole operation is one database transaction that starts by locking the auction
 * row. Bids on the same auction therefore run one after another, each seeing the
 * price the previous one left. The price update, the bid rows, the audit row and the
 * realtime event are written together or not at all. The old server updated the
 * auction and created the bid as two separate writes with a compare-and-swap in
 * between, so a crash between them moved the price without recording a bid.
 *
 * Refusals are returned, not thrown, so that state changes made on the way (closing
 * an auction that turned out to be over, opening one whose start time passed) and
 * the audit row for the refused attempt are committed.
 *
 * Automatic bidding. A bidder may give a ceiling (`maxAmount`) instead of, or along
 * with, a bid. The ceiling stays secret. When someone else bids below it, the system
 * answers for the ceiling's owner in the same transaction, so the outcome is settled
 * at once:
 *   - the higher ceiling leads, at one increment above the other ceiling (or at its
 *     own ceiling if that is lower);
 *   - on equal ceilings the earlier one keeps the lead.
 * Every step is a real row in `bids`, marked `proxy`, so the history shows how the
 * price got where it is.
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  ANTI_SNIPING_EXTENSION_MS,
  ANTI_SNIPING_WINDOW_MS,
  MAX_ANTI_SNIPING_EXTENSIONS,
  MAX_BID_AMOUNT,
  agorotToShekels,
  isLargeBid,
  minimumNextBid,
  shekelsToAgorot,
} from '@shared';
import type { Db, Tx } from '../../db/client.ts';
import { auctions, bids, outbox, proxyBids, users, type Auction, type Bid, type BidSource } from '../../db/schema.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import { isReserveMet } from '../auctions/present.ts';
import { availableBuyNowPrice } from './buyNow.ts';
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

export type { BidRejected, BidRejectionCode } from './eligibility.ts';

export interface PlaceBidInput extends RequestOrigin {
  auctionId: string;
  userId: string;
  /** Whole shekels. Left out when only a ceiling is given: the smallest acceptable bid is placed. */
  amount?: number;
  /** Whole shekels. The most the bidder will pay; the system bids for them up to it. */
  maxAmount?: number;
  /** Client-generated key; a retry with the same key returns the original bid. */
  idempotencyKey?: string;
  /** The bidder was shown that this amount is far above the price and said to go ahead. */
  confirmedLarge?: boolean;
  /** Overridable for tests. */
  now?: Date;
}

export interface BidAccepted {
  ok: true;
  /** True when this is the stored result of an earlier request with the same key. */
  replayed: boolean;
  /** True when the bid pushed the end time out (anti-sniping). */
  extended: boolean;
  /** The bid this request placed. For a ceiling change by the leader, their standing bid. */
  bid: Bid;
  /** False when another bidder's ceiling answered at once and still leads. */
  leading: boolean;
  /** True when nothing was bid: the current leader only changed their ceiling. */
  maxOnly: boolean;
  /** The caller's ceiling in shekels, if they gave one. */
  maxAmount: number | null;
  auction: AuctionSummary;
}

export type PlaceBidResult = BidAccepted | BidRejected;

interface PlannedBid {
  userId: string;
  /** Shekels. */
  amount: number;
  source: BidSource;
  /** The row returned to the caller and tied to their idempotency key. */
  own?: boolean;
}

const isWholeShekels = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

async function setCeiling(tx: Tx, auctionId: string, userId: string, maxAmount: number): Promise<void> {
  const maxAmountAgorot = shekelsToAgorot(maxAmount);
  await tx
    .insert(proxyBids)
    .values({ auctionId, userId, maxAmountAgorot })
    .onConflictDoUpdate({ target: [proxyBids.auctionId, proxyBids.userId], set: { maxAmountAgorot } });
}

/**
 * A ceiling still above its owner's visible bid, in shekels; null when there is none
 * left. A ceiling stops working the moment its owner's account is restricted: nobody
 * should be bid for after an administrator stopped them from bidding.
 */
async function liveCeiling(tx: Tx, auctionId: string, userId: string, visibleBid: number): Promise<number | null> {
  const [row] = await tx
    .select({ max: proxyBids.maxAmountAgorot })
    .from(proxyBids)
    .innerJoin(users, eq(users.id, proxyBids.userId))
    .where(
      and(
        eq(proxyBids.auctionId, auctionId),
        eq(proxyBids.userId, userId),
        eq(users.status, 'ACTIVE'),
        isNull(users.deletedAt)
      )
    );
  if (!row) return null;
  const max = agorotToShekels(row.max);
  return max > visibleBid ? max : null;
}

/**
 * Works out the bids one request causes, lowest first.
 *
 * @param opening the newcomer's visible bid; `ceiling` the most they will pay (>= opening)
 * @param leader the current high bidder and what is left of their ceiling, if anything
 * @returns the rows to insert and who leads afterwards. When the newcomer's bid merely
 *   equals a ceiling that was there first, there is no room for a row of theirs:
 *   `refused` is set and the earlier bidder's ceiling is spent to hold the lead.
 */
export function planBids(
  newcomer: string,
  opening: number,
  ceiling: number,
  leader: { userId: string; ceiling: number } | null
): { rows: PlannedBid[]; leaderUserId: string; refused: boolean } {
  if (!leader || leader.ceiling < opening) {
    return {
      rows: [{ userId: newcomer, amount: opening, source: 'manual', own: true }],
      leaderUserId: newcomer,
      refused: false,
    };
  }

  if (ceiling > leader.ceiling) {
    // The newcomer goes higher. The earlier ceiling is spent in full, and the
    // newcomer pays one step above it, or their own ceiling if that is less.
    const winning = Math.min(ceiling, minimumNextBid(leader.ceiling));
    const rows: PlannedBid[] = [];
    const opened = opening < leader.ceiling;
    if (opened) rows.push({ userId: newcomer, amount: opening, source: 'manual', own: true });
    rows.push({ userId: leader.userId, amount: leader.ceiling, source: 'proxy' });
    rows.push({ userId: newcomer, amount: winning, source: opened ? 'proxy' : 'manual', own: !opened });
    return { rows, leaderUserId: newcomer, refused: false };
  }

  // The earlier ceiling is at least as high, so its owner keeps the lead.
  if (opening === leader.ceiling) {
    return {
      rows: [{ userId: leader.userId, amount: leader.ceiling, source: 'proxy' }],
      leaderUserId: leader.userId,
      refused: true,
    };
  }
  const rows: PlannedBid[] = [{ userId: newcomer, amount: opening, source: 'manual', own: true }];
  if (ceiling > opening && ceiling < leader.ceiling) {
    rows.push({ userId: newcomer, amount: ceiling, source: 'proxy' });
  }
  const answer = ceiling === leader.ceiling ? leader.ceiling : Math.min(leader.ceiling, minimumNextBid(ceiling));
  rows.push({ userId: leader.userId, amount: answer, source: 'proxy' });
  return { rows, leaderUserId: leader.userId, refused: false };
}

async function decide(tx: Tx, input: PlaceBidInput, now: Date): Promise<PlaceBidResult> {
  const { auctionId, userId, amount, maxAmount } = input;

  const locked = await lockAuction(tx, auctionId);
  if (!locked) return reject(404, 'AUCTION_NOT_FOUND', 'Auction not found');

  const topBid = async () => {
    const [row] = await tx
      .select()
      .from(bids)
      .where(eq(bids.auctionId, auctionId))
      .orderBy(desc(bids.amountAgorot))
      .limit(1);
    return row;
  };

  // A retry of a request that already succeeded gets the original answer. Checked
  // under the lock so two copies of the same request cannot both pass.
  if (input.idempotencyKey) {
    const [existing] = await tx
      .select()
      .from(bids)
      .where(and(eq(bids.userId, userId), eq(bids.idempotencyKey, input.idempotencyKey)));
    if (existing) {
      // The same key on a different bid is a client bug, not a retry.
      const sameAmount = amount === undefined || existing.amountAgorot === shekelsToAgorot(amount);
      if (existing.auctionId !== auctionId || existing.source === 'buy_now' || !sameAmount) {
        return reject(400, 'INVALID_AMOUNT', 'This idempotency key was already used for a different bid');
      }
      return {
        ok: true,
        replayed: true,
        extended: false,
        bid: existing,
        leading: (await topBid())?.userId === userId,
        maxOnly: false,
        maxAmount: maxAmount ?? null,
        auction: summarize(locked),
      };
    }
  }

  const eligible = await checkEligibility(tx, locked, userId, now);
  if ('ok' in eligible) return eligible;
  const auction: Auction = eligible;

  if (amount === undefined && maxAmount === undefined) {
    return reject(400, 'INVALID_AMOUNT', 'A bid amount or a maximum is required');
  }
  for (const value of [amount, maxAmount]) {
    if (value === undefined) continue;
    if (!isWholeShekels(value)) {
      return reject(400, 'INVALID_AMOUNT', 'Bid amount must be a whole number of shekels');
    }
    if (value > MAX_BID_AMOUNT) return reject(400, 'BID_TOO_HIGH', `Maximum bid is ${MAX_BID_AMOUNT}`);
  }
  if (amount !== undefined && maxAmount !== undefined && maxAmount < amount) {
    return reject(400, 'INVALID_AMOUNT', 'Your maximum cannot be lower than your bid');
  }

  const top = await topBid();
  const currentPrice = agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot);

  // A bid cannot be taken back, so one that looks like a typo (an extra zero) is not
  // placed until the bidder has confirmed it.
  if (!input.confirmedLarge && isLargeBid(Math.max(amount ?? 0, maxAmount ?? 0), currentPrice)) {
    return reject(
      409,
      'LARGE_BID_UNCONFIRMED',
      `This is far above the current price of ${currentPrice}. Confirm that you mean it.`
    );
  }

  if (top?.userId === userId) {
    if (maxAmount === undefined) {
      return reject(
        400,
        'ALREADY_HIGHEST_BIDDER',
        'You cannot outbid yourself. Please wait for another bidder to place a bid first.'
      );
    }
    // The leader may move their ceiling. Nothing is bid and the price does not change.
    if (maxAmount < currentPrice) {
      return reject(400, 'INVALID_AMOUNT', 'Your maximum cannot be lower than your current bid');
    }
    await setCeiling(tx, auction.id, userId, maxAmount);
    return {
      ok: true,
      replayed: false,
      extended: false,
      bid: top,
      leading: true,
      maxOnly: true,
      maxAmount,
      auction: summarize(auction),
    };
  }

  const minimum = minimumNextBid(currentPrice);
  const opening = amount ?? minimum;
  const ceiling = maxAmount ?? opening;
  if (opening < minimum || ceiling < minimum) {
    return reject(400, 'BID_TOO_LOW', `Minimum bid is ${minimum}`, minimum);
  }

  const leaderCeiling = top ? await liveCeiling(tx, auction.id, top.userId, agorotToShekels(top.amountAgorot)) : null;
  const plan = planBids(
    userId,
    opening,
    ceiling,
    top && leaderCeiling !== null ? { userId: top.userId, ceiling: leaderCeiling } : null
  );

  let own: Bid | undefined;
  let last: Bid | undefined;
  const placed: Bid[] = [];
  for (const row of plan.rows) {
    const [inserted] = await tx
      .insert(bids)
      .values({
        auctionId: auction.id,
        userId: row.userId,
        amountAgorot: shekelsToAgorot(row.amount),
        source: row.source,
        idempotencyKey: row.own ? (input.idempotencyKey ?? null) : null,
      })
      .returning();
    if (!inserted) throw new Error('Bid insert returned no row');
    if (row.own) own = inserted;
    last = inserted;
    placed.push(inserted);
  }
  if (!last) throw new Error('A bid plan cannot be empty');

  if (!plan.refused) {
    if (maxAmount === undefined) {
      // A plain bid replaces whatever ceiling this bidder had set earlier.
      await tx.delete(proxyBids).where(and(eq(proxyBids.auctionId, auction.id), eq(proxyBids.userId, userId)));
    } else {
      await setCeiling(tx, auction.id, userId, maxAmount);
    }
  }

  // Anti-sniping: decided only once a bid is going in, so a refusal that changes
  // nothing never extends.
  const remainingMs = auction.endsAt.getTime() - now.getTime();
  const extended = remainingMs <= ANTI_SNIPING_WINDOW_MS && auction.antiSnipingExtensions < MAX_ANTI_SNIPING_EXTENSIONS;

  const [updated] = await tx
    .update(auctions)
    .set({
      currentPriceAgorot: last.amountAgorot,
      bidsCount: auction.bidsCount + plan.rows.length,
      ...(extended
        ? {
            endsAt: new Date(auction.endsAt.getTime() + ANTI_SNIPING_EXTENSION_MS),
            antiSnipingExtensions: auction.antiSnipingExtensions + 1,
            antiSnipingLastTriggeredAt: now,
          }
        : {}),
    })
    .where(eq(auctions.id, auction.id))
    .returning();
  if (!updated) throw new Error(`Auction ${auction.id} disappeared while locked`);

  await tx.insert(outbox).values({
    topic: 'bid.placed',
    payload: {
      auctionId: updated.id,
      bidId: (own ?? last).id,
      bidderUserId: userId,
      // Lets the publisher tell whoever lost the lead that they were outbid.
      previousBidderUserId: top?.userId ?? null,
      leaderUserId: plan.leaderUserId,
      amountAgorot: last.amountAgorot,
      bidsCount: updated.bidsCount,
      automaticBids: plan.rows.filter((row) => row.source === 'proxy').length,
      // The rows themselves, so the watching pages can add them without asking again.
      bids: placed.map((bid) => ({
        id: bid.id,
        userId: bid.userId,
        amountAgorot: bid.amountAgorot,
        source: bid.source,
        createdAt: bid.createdAt.toISOString(),
      })),
      reserveMet: isReserveMet(updated),
      buyNowPrice: availableBuyNowPrice(updated),
      endsAt: updated.endsAt.toISOString(),
      extended,
      serverTime: now.toISOString(),
    },
  });

  if (plan.refused || !own) {
    // An earlier ceiling already covered this exact amount. Its owner now stands at
    // it, and the newcomer has to go one step higher.
    const next = minimumNextBid(agorotToShekels(last.amountAgorot));
    return reject(400, 'BID_TOO_LOW', `Minimum bid is ${next}`, next);
  }

  return {
    ok: true,
    replayed: false,
    extended,
    bid: own,
    leading: plan.leaderUserId === userId,
    maxOnly: false,
    maxAmount: maxAmount ?? null,
    auction: summarize(updated),
  };
}

export async function placeBid(db: Db, input: PlaceBidInput): Promise<PlaceBidResult> {
  const now = input.now ?? new Date();

  // Reject malformed ids before they reach a uuid column and raise a database error.
  if (!UUID_PATTERN.test(input.auctionId)) return reject(404, 'AUCTION_NOT_FOUND', 'Auction not found');
  if (!UUID_PATTERN.test(input.userId)) return reject(401, 'UNAUTHORIZED', 'Unauthorized');

  return db.transaction(async (tx) => {
    const result = await decide(tx, input, now);
    if (!(result.ok && result.replayed)) {
      const asked = input.amount ?? input.maxAmount;
      await recordAttempt(tx, {
        auctionId: input.auctionId,
        userId: input.userId,
        bidId: result.ok && !result.maxOnly ? result.bid.id : null,
        amountAgorot:
          result.ok && !result.maxOnly
            ? result.bid.amountAgorot
            : asked !== undefined && Number.isSafeInteger(asked)
              ? shekelsToAgorot(asked)
              : null,
        outcome: result.ok ? 'accepted' : 'rejected',
        reason: result.ok ? (result.maxOnly ? 'MAX_UPDATED' : null) : result.code,
        ip: input.ip,
        userAgent: input.userAgent,
        deviceId: input.deviceId,
      });
    }
    return result;
  });
}
