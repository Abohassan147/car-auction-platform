/**
 * The deal: what happens between an auction's hammer and the car changing hands.
 *
 * The buyer pays the seller directly; the marketplace only records how far the sale
 * got. Either side says "done" and the deal completes when both have. Either side may
 * back out, which costs them a fee and a strike, or report the other, which hands the
 * decision to an administrator. When a deadline passes with one side having said
 * "done" and the other silent, the deal counts as done: the silent side had the whole
 * period to object. With both silent it lapses and nobody is charged.
 *
 * When the buyer is the one who backed out, the next-highest bidder is offered the
 * car at their own bid.
 *
 * Every change here is made holding the deal's row lock, and changes to the auction
 * are made holding the auction's lock taken after it.
 */
import { and, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import {
  STRIKE_LIMIT,
  STRIKE_WINDOW_MS,
  agorotToShekels,
  commissionFor,
  dealDeadline,
  depositFor,
  secondChanceDeadline,
  type MoneySettings,
} from '@shared';
import type { Db, Tx } from '../../db/client.ts';
import {
  adminAuditLog,
  auctions,
  bids,
  cars,
  deals,
  depositHolds,
  outbox,
  strikes,
  users,
  type Auction,
  type Deal,
  type DealOutcome,
  type User,
} from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import type { PaymentProvider } from '../../services/payments.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import { addFee } from './fees.ts';
import { authorizeHold } from './holds.ts';
import { dealEvent } from './openDeal.ts';
import { loadMoneySettings } from './settings.ts';
import { chargesApply, termsOf } from './terms.ts';
import { hasUnpaidFees } from './standing.ts';

/** Written to `users.status_reason` when strikes, not a person, put the account on hold. */
export const STRIKES_REASON = 'STRIKES';

/** Which side a failed deal is charged to, by how it ended. */
const AT_FAULT: Partial<Record<DealOutcome, 'buyer' | 'seller'>> = {
  buyer_cancelled: 'buyer',
  buyer_fault: 'buyer',
  seller_cancelled: 'seller',
  seller_fault: 'seller',
};

export type DealSide = 'buyer' | 'seller';

export function sideOf(deal: Deal, userId: string): DealSide | null {
  if (deal.buyerUserId === userId) return 'buyer';
  if (deal.sellerUserId === userId) return 'seller';
  return null;
}

async function lockDeal(tx: Tx, dealId: string): Promise<Deal> {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId)).for('update');
  if (!deal) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
  return deal;
}

/** The deal, locked, for one of its two sides. Anyone else is told it does not exist. */
async function lockOwnDeal(tx: Tx, dealId: string, userId: string): Promise<{ deal: Deal; side: DealSide }> {
  const deal = await lockDeal(tx, dealId);
  const side = sideOf(deal, userId);
  if (!side) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
  return { deal, side };
}

async function announce(tx: Tx, deal: Deal): Promise<void> {
  await tx.insert(outbox).values({ topic: 'deal.updated', payload: dealEvent(deal) });
}

async function mustLockAuction(tx: Tx, auctionId: string): Promise<Auction> {
  const auction = await lockAuction(tx, auctionId);
  if (!auction) throw new Error(`Auction ${auctionId} of a deal is missing`);
  return auction;
}

/* ---------- strikes ---------- */

/**
 * Records that a sale fell through because of this user. At STRIKE_LIMIT strikes within
 * the window the account is held for an administrator to look at.
 */
async function addStrike(tx: Tx, userId: string, deal: Deal, reason: DealOutcome, now: Date): Promise<void> {
  const inserted = await tx
    .insert(strikes)
    .values({ userId, dealId: deal.id, reason })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) return;

  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(strikes)
    .where(and(eq(strikes.userId, userId), gte(strikes.createdAt, new Date(now.getTime() - STRIKE_WINDOW_MS))));
  if (total < STRIKE_LIMIT) return;

  const [user] = await tx.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, userId));
  if (!user || user.role === 'admin' || !['ACTIVE', 'LIMITED'].includes(user.status)) return;
  await tx.update(users).set({ status: 'UNDER_REVIEW', statusReason: STRIKES_REASON }).where(eq(users.id, userId));
  await tx.insert(adminAuditLog).values({
    actorId: null,
    action: 'strike_status_changed',
    targetType: 'User',
    targetId: userId,
    metadata: { from: user.status, to: 'UNDER_REVIEW', strikes: total, dealId: deal.id },
  });
}

/* ---------- closing ---------- */

interface Decision {
  resolvedBy?: string;
  resolutionNote?: string | null;
}

/** The car changed hands. Charges both commissions and marks the car sold. */
async function completeDeal(
  tx: Tx,
  deal: Deal,
  outcome: DealOutcome,
  now: Date,
  decision: Decision = {}
): Promise<Deal> {
  const [closed] = await tx
    .update(deals)
    .set({ state: 'completed', outcome, closedAt: now, ...decision })
    .where(eq(deals.id, deal.id))
    .returning();
  if (!closed) throw new Error(`Deal ${deal.id} disappeared while locked`);

  const auction = await mustLockAuction(tx, deal.auctionId);
  await tx.update(auctions).set({ dealStatus: 'completed' }).where(eq(auctions.id, auction.id));
  await tx.update(cars).set({ status: 'sold' }).where(eq(cars.id, auction.carId));

  const settings = await loadMoneySettings(tx);
  // The rates the two sides bid and listed under, not whatever the settings say today.
  const terms = await termsOf(tx, deal, settings, now);
  if (chargesApply(terms, settings)) {
    await addFee(tx, {
      userId: deal.buyerUserId,
      kind: 'buyer_commission',
      dealId: deal.id,
      auctionId: deal.auctionId,
      amountAgorot: commissionFor(deal.priceAgorot, terms.buyerCommission),
      holdId: deal.depositHoldId,
    });
    await addFee(tx, {
      userId: deal.sellerUserId,
      kind: 'seller_commission',
      dealId: deal.id,
      auctionId: deal.auctionId,
      // Recorded with the seller's dealer plan already applied.
      amountAgorot: commissionFor(deal.priceAgorot, terms.sellerCommission),
    });
  }
  await announce(tx, closed);
  return closed;
}

/** The auction ends without a sale after all: it shows as ended and the car can be listed again. */
async function markAuctionUnsold(tx: Tx, auction: Auction): Promise<void> {
  const [updated] = await tx
    .update(auctions)
    .set({ status: 'ended', winnerBidId: null, winnerUserId: null, dealStatus: 'failed' })
    .where(eq(auctions.id, auction.id))
    .returning();
  if (!updated) return;
  await tx.insert(outbox).values({
    topic: 'auction.closed',
    payload: {
      auctionId: updated.id,
      status: updated.status,
      winnerUserId: null,
      sellerUserId: updated.sellerUserId,
      finalPriceAgorot: null,
      bidsCount: updated.bidsCount,
      endsAt: updated.endsAt.toISOString(),
      dealFailed: true,
    },
  });
}

/**
 * Offers the car to the highest bidder who has not already had a deal on this auction,
 * at their own highest bid.
 * @returns the offer, or undefined when there is nobody to offer it to.
 */
async function offerSecondChance(
  tx: Tx,
  failed: Deal,
  auction: Auction,
  settings: MoneySettings,
  now: Date
): Promise<Deal | undefined> {
  // A car bought outright never had its bidding finished, so the last bid says little.
  if (failed.bidId) {
    const [winning] = await tx.select({ source: bids.source }).from(bids).where(eq(bids.id, failed.bidId));
    if (winning?.source === 'buy_now') return undefined;
  }
  const [next] = await tx.execute<{ user_id: string; bid_id: string; amount: string | number }>(sql`
    select b.user_id, b.id as bid_id, b.amount_agorot as amount
    from bids b
    join users u on u.id = b.user_id
    where b.auction_id = ${auction.id}::uuid
      and u.status = 'ACTIVE'
      and u.deleted_at is null
      and b.user_id <> ${auction.sellerUserId}::uuid
      and b.user_id not in (select d.buyer_user_id from deals d where d.auction_id = ${auction.id}::uuid)
    order by b.amount_agorot desc
    limit 1
  `);
  if (!next) return undefined;
  const priceAgorot = Number(next.amount);
  if (auction.reservePriceAgorot !== null && priceAgorot < auction.reservePriceAgorot) return undefined;

  const [offer] = await tx
    .insert(deals)
    .values({
      auctionId: auction.id,
      sellerUserId: auction.sellerUserId,
      buyerUserId: next.user_id,
      bidId: next.bid_id,
      priceAgorot,
      state: 'offered',
      secondChance: true,
      deadlineAt: secondChanceDeadline(now, settings),
      // The same sale, so the same rules as the deal that fell through.
      terms: failed.terms,
    })
    .returning();
  if (offer) await announce(tx, offer);
  return offer;
}

/**
 * The sale did not happen. The side at fault, if any, pays a cancellation fee and gets
 * a strike. When that side is the buyer the next bidder is offered the car; otherwise
 * the auction ends unsold.
 */
async function failDeal(tx: Tx, deal: Deal, outcome: DealOutcome, now: Date, decision: Decision = {}): Promise<Deal> {
  const [closed] = await tx
    .update(deals)
    .set({ state: 'cancelled', outcome, closedAt: now, ...decision })
    .where(eq(deals.id, deal.id))
    .returning();
  if (!closed) throw new Error(`Deal ${deal.id} disappeared while locked`);

  const auction = await mustLockAuction(tx, deal.auctionId);
  const settings = await loadMoneySettings(tx);
  const terms = await termsOf(tx, deal, settings, now);
  const charges = chargesApply(terms, settings);
  const fault = AT_FAULT[outcome];

  if (fault === 'buyer') {
    if (charges && deal.depositHoldId) {
      // The deposit is what the buyer agreed to lose by backing out.
      const [hold] = await tx.select().from(depositHolds).where(eq(depositHolds.id, deal.depositHoldId));
      if (hold?.status === 'held') {
        await addFee(tx, {
          userId: deal.buyerUserId,
          kind: 'buyer_cancellation',
          dealId: deal.id,
          auctionId: deal.auctionId,
          amountAgorot: hold.amountAgorot,
          holdId: hold.id,
        });
      }
    }
    await addStrike(tx, deal.buyerUserId, deal, outcome, now);
  } else if (fault === 'seller') {
    if (charges) {
      await addFee(tx, {
        userId: deal.sellerUserId,
        kind: 'seller_cancellation',
        dealId: deal.id,
        auctionId: deal.auctionId,
        amountAgorot: depositFor(agorotToShekels(deal.priceAgorot), terms.depositTiers),
      });
    }
    await addStrike(tx, deal.sellerUserId, deal, outcome, now);
  }

  const offer = fault === 'buyer' ? await offerSecondChance(tx, closed, auction, settings, now) : undefined;
  if (!offer) await markAuctionUnsold(tx, auction);
  await announce(tx, closed);
  return closed;
}

/** An offer nobody took: the auction ends unsold. Nobody is charged. */
async function closeOffer(tx: Tx, deal: Deal, outcome: 'offer_declined' | 'offer_expired', now: Date): Promise<Deal> {
  const [closed] = await tx
    .update(deals)
    .set({ state: 'declined', outcome, closedAt: now })
    .where(eq(deals.id, deal.id))
    .returning();
  if (!closed) throw new Error(`Deal ${deal.id} disappeared while locked`);
  await markAuctionUnsold(tx, await mustLockAuction(tx, deal.auctionId));
  await announce(tx, closed);
  return closed;
}

/* ---------- what the two sides do ---------- */

function assertPending(deal: Deal): void {
  if (deal.state !== 'pending') {
    throw new AppError(409, 'DEAL_NOT_OPEN', 'This deal is no longer waiting for the two sides.');
  }
}

/** One side says the car changed hands. The deal completes once both have. */
export async function confirmDeal(db: Db, dealId: string, userId: string, now: Date = new Date()): Promise<Deal> {
  return db.transaction(async (tx) => {
    const { deal, side } = await lockOwnDeal(tx, dealId, userId);
    if (deal.state === 'completed') return deal;
    assertPending(deal);
    const already = side === 'buyer' ? deal.buyerConfirmedAt : deal.sellerConfirmedAt;
    if (already) return deal;

    const [confirmed] = await tx
      .update(deals)
      .set(side === 'buyer' ? { buyerConfirmedAt: now } : { sellerConfirmedAt: now })
      .where(eq(deals.id, deal.id))
      .returning();
    if (!confirmed) throw new Error(`Deal ${deal.id} disappeared while locked`);
    if (confirmed.buyerConfirmedAt && confirmed.sellerConfirmedAt) {
      return completeDeal(tx, confirmed, 'confirmed', now);
    }
    await announce(tx, confirmed);
    return confirmed;
  });
}

/** One side backs out. It costs them the cancellation fee and a strike. */
export async function cancelDeal(db: Db, dealId: string, userId: string, now: Date = new Date()): Promise<Deal> {
  return db.transaction(async (tx) => {
    const { deal, side } = await lockOwnDeal(tx, dealId, userId);
    assertPending(deal);
    if (side === 'buyer' ? deal.buyerConfirmedAt : deal.sellerConfirmedAt) {
      throw new AppError(409, 'ALREADY_CONFIRMED', 'You already confirmed this sale as completed.');
    }
    return failDeal(tx, deal, side === 'buyer' ? 'buyer_cancelled' : 'seller_cancelled', now);
  });
}

/** One side says the other is not going through with it. An administrator decides. */
export async function reportDeal(
  db: Db,
  dealId: string,
  userId: string,
  reason: string,
  now: Date = new Date()
): Promise<Deal> {
  return db.transaction(async (tx) => {
    const { deal } = await lockOwnDeal(tx, dealId, userId);
    assertPending(deal);
    const [reported] = await tx
      .update(deals)
      .set({ state: 'disputed', reportedBy: userId, reportReason: reason, reportedAt: now })
      .where(eq(deals.id, deal.id))
      .returning();
    if (!reported) throw new Error(`Deal ${deal.id} disappeared while locked`);
    await announce(tx, reported);
    return reported;
  });
}

export const ADMIN_OUTCOMES = ['completed', 'buyer_fault', 'seller_fault', 'no_fault'] as const;
export type AdminOutcome = (typeof ADMIN_OUTCOMES)[number];

/** An administrator settles a deal: a reported one, or one still waiting. */
export async function resolveDeal(
  db: Db,
  dealId: string,
  admin: { id: string },
  outcome: AdminOutcome,
  note: string | null,
  now: Date = new Date()
): Promise<{ before: Deal; deal: Deal }> {
  return db.transaction(async (tx) => {
    const before = await lockDeal(tx, dealId);
    if (before.state !== 'disputed' && before.state !== 'pending') {
      throw new AppError(409, 'DEAL_NOT_OPEN', 'This deal is already closed.');
    }
    const decision = { resolvedBy: admin.id, resolutionNote: note };
    const deal =
      outcome === 'completed'
        ? await completeDeal(tx, before, 'admin_completed', now, decision)
        : await failDeal(tx, before, outcome, now, decision);
    return { before, deal };
  });
}

/* ---------- the second chance ---------- */

/**
 * The next bidder takes the car. With deposits on, theirs is blocked first; the card
 * is asked before any lock is taken, and let go again if the offer went away meanwhile.
 */
export async function acceptOffer(
  db: Db,
  payments: PaymentProvider | null,
  dealId: string,
  user: User,
  now: Date = new Date()
): Promise<Deal> {
  const [offer] = await db.select().from(deals).where(eq(deals.id, dealId));
  if (!offer || offer.buyerUserId !== user.id) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
  if (offer.state !== 'offered' || offer.deadlineAt <= now) {
    throw new AppError(409, 'OFFER_CLOSED', 'This offer is no longer open.');
  }
  const settings = await loadMoneySettings(db);
  let holdId: string | null = null;
  if (settings.enabled) {
    if (await hasUnpaidFees(db, user.id)) {
      throw new AppError(403, 'OUTSTANDING_FEES', 'You have an unpaid fee. Pay it before accepting.');
    }
    const hold = await authorizeHold(db, payments, {
      auctionId: offer.auctionId,
      userId: user.id,
      amountAgorot: depositFor(agorotToShekels(offer.priceAgorot), settings.depositTiers),
    });
    holdId = hold.id;
  }

  return db.transaction(async (tx) => {
    const deal = await lockDeal(tx, dealId);
    if (deal.state !== 'offered' || deal.deadlineAt <= now) {
      // The deposit just placed secures nothing; the release job lets it go.
      throw new AppError(409, 'OFFER_CLOSED', 'This offer is no longer open.');
    }
    const [accepted] = await tx
      .update(deals)
      .set({ state: 'pending', depositHoldId: holdId, deadlineAt: dealDeadline(now, settings) })
      .where(eq(deals.id, deal.id))
      .returning();
    if (!accepted) throw new Error(`Deal ${deal.id} disappeared while locked`);
    const auction = await mustLockAuction(tx, deal.auctionId);
    await tx
      .update(auctions)
      .set({
        status: 'sold',
        winnerUserId: deal.buyerUserId,
        winnerBidId: deal.bidId,
        currentPriceAgorot: deal.priceAgorot,
        dealStatus: 'pending',
      })
      .where(eq(auctions.id, auction.id));
    await announce(tx, accepted);
    return accepted;
  });
}

export async function declineOffer(db: Db, dealId: string, userId: string, now: Date = new Date()): Promise<Deal> {
  return db.transaction(async (tx) => {
    const deal = await lockDeal(tx, dealId);
    if (deal.buyerUserId !== userId) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
    if (deal.state === 'declined') return deal;
    if (deal.state !== 'offered') throw new AppError(409, 'OFFER_CLOSED', 'This offer is no longer open.');
    return closeOffer(tx, deal, 'offer_declined', now);
  });
}

/* ---------- deadlines ---------- */

/**
 * Settles every deal and offer whose time is up. Run periodically.
 * @returns how many of each it settled.
 */
export async function runDealDeadlines(
  db: Db,
  now: Date = new Date()
): Promise<{ completed: number; lapsed: number; offersLapsed: number }> {
  const due = await db
    .select({ id: deals.id })
    .from(deals)
    .where(and(inArray(deals.state, ['pending', 'offered']), lte(deals.deadlineAt, now)))
    .orderBy(desc(deals.deadlineAt))
    .limit(200);

  const result = { completed: 0, lapsed: 0, offersLapsed: 0 };
  for (const { id } of due) {
    const settled = await settleDealDeadline(db, id, now);
    if (settled) result[settled] += 1;
  }
  return result;
}

/**
 * Settles one deal if its time is up, in a transaction of its own so that a failure
 * on one does not hold up the rest.
 *
 * The deal is read again under its lock: between being listed as due and being locked
 * it may have moved on. An offer accepted in that moment is now a deal with a week
 * ahead of it, and must not be closed as if nobody had answered.
 * @returns what was done, or null when nothing was.
 */
export async function settleDealDeadline(
  db: Db,
  dealId: string,
  now: Date = new Date()
): Promise<'completed' | 'lapsed' | 'offersLapsed' | null> {
  return db.transaction(async (tx) => {
    const deal = await lockDeal(tx, dealId);
    if (deal.deadlineAt > now) return null;
    if (deal.state === 'offered') {
      await closeOffer(tx, deal, 'offer_expired', now);
      return 'offersLapsed';
    }
    if (deal.state !== 'pending') return null;
    if (deal.buyerConfirmedAt || deal.sellerConfirmedAt) {
      await completeDeal(tx, deal, 'confirmed_by_deadline', now);
      return 'completed';
    }
    await failDeal(tx, deal, 'expired', now);
    return 'lapsed';
  });
}
