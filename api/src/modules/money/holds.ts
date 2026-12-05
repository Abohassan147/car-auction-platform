/**
 * Deposits: the amount blocked on a bidder's card before they may bid on an auction.
 *
 * The provider is never called while an auction's row is locked. Placing a deposit is
 * a step of its own, before the bid; letting deposits go is done by a periodic job
 * that reads which ones are no longer needed. Both can be repeated safely.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { agorotToShekels, depositFor, isAuctionOver, type MoneySettings } from '@shared';
import type { Db, DbOrTx } from '../../db/client.ts';
import { auctions, cars, depositHolds, type Auction, type DepositHold, type User } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import type { PaymentProvider } from '../../services/payments.ts';
import { asAppError, requireProvider } from './cards.ts';
import { loadMoneySettings } from './settings.ts';
import { defaultCard, hasUnpaidFees } from './standing.ts';

/** A deposit request the provider never answered is given up after this long. */
export const ABANDONED_HOLD_MS = 2 * 60_000;

async function activeHold(db: DbOrTx, auctionId: string, userId: string): Promise<DepositHold | undefined> {
  const [row] = await db
    .select()
    .from(depositHolds)
    .where(
      and(
        eq(depositHolds.auctionId, auctionId),
        eq(depositHolds.userId, userId),
        inArray(depositHolds.status, ['pending', 'held'])
      )
    );
  return row;
}

/**
 * Blocks an amount on the user's card for an auction. Returns the deposit already in
 * place if there is one.
 * @throws AppError 402 when there is no card or the card refuses.
 */
export async function authorizeHold(
  db: Db,
  payments: PaymentProvider | null,
  input: { auctionId: string; userId: string; amountAgorot: number }
): Promise<DepositHold> {
  const provider = requireProvider(payments);
  const existing = await activeHold(db, input.auctionId, input.userId);
  if (existing?.status === 'held') return existing;
  if (existing)
    throw new AppError(409, 'DEPOSIT_IN_PROGRESS', 'Your deposit is being processed. Try again in a moment.');

  const card = await defaultCard(db, input.userId);
  if (!card) throw new AppError(402, 'PAYMENT_METHOD_REQUIRED', 'Add a payment card first.');

  let hold: DepositHold | undefined;
  try {
    [hold] = await db
      .insert(depositHolds)
      .values({ ...input, paymentMethodId: card.id, status: 'pending' })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error, 'deposit_holds_one_active')) {
      throw new AppError(409, 'DEPOSIT_IN_PROGRESS', 'Your deposit is being processed. Try again in a moment.');
    }
    throw error;
  }
  if (!hold) throw new Error('Deposit insert returned no row');

  try {
    const { holdRef } = await provider.hold({
      cardToken: card.token,
      amountAgorot: input.amountAgorot,
      reference: hold.id,
    });
    const [held] = await db
      .update(depositHolds)
      .set({ status: 'held', providerRef: holdRef })
      .where(eq(depositHolds.id, hold.id))
      .returning();
    return held ?? hold;
  } catch (error) {
    await db
      .update(depositHolds)
      .set({ status: 'failed', failureReason: error instanceof Error ? error.message.slice(0, 300) : 'failed' })
      .where(eq(depositHolds.id, hold.id));
    throw asAppError(error);
  }
}

const currentPrice = (auction: Auction): number =>
  agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot);

/** The deposit, in agorot, someone joining this auction now would put down. */
export function depositQuote(auction: Auction, settings: MoneySettings): number {
  return depositFor(currentPrice(auction), settings.depositTiers);
}

/** What the auction page shows a visitor about the deposit. Amounts in shekels. */
export async function depositState(db: DbOrTx, auction: Auction, userId: string | null, settings?: MoneySettings) {
  const money = settings ?? (await loadMoneySettings(db));
  if (!money.enabled) return { required: false, amount: 0, held: false, hasCard: false };
  const mine = userId ? await activeHold(db, auction.id, userId) : undefined;
  return {
    required: true,
    amount: agorotToShekels(mine?.status === 'held' ? mine.amountAgorot : depositQuote(auction, money)),
    held: mine?.status === 'held',
    /** Whether the viewer has a card on file to block it on; the page says what to do next. */
    hasCard: userId ? (await defaultCard(db, userId)) !== undefined : false,
  };
}

/**
 * A bidder puts down the deposit for one auction. The same rules as bidding decide who
 * may, so nobody's card is blocked for an auction they could not bid on anyway.
 */
export async function placeDeposit(
  db: Db,
  payments: PaymentProvider | null,
  user: User,
  auctionId: string,
  now: Date = new Date()
): Promise<DepositHold> {
  const settings = await loadMoneySettings(db);
  if (!settings.enabled) throw new AppError(400, 'DEPOSIT_NOT_REQUIRED', 'No deposit is needed to bid.');
  if (user.role === 'admin') throw new AppError(403, 'ADMIN_CANNOT_BID', 'Administrators cannot place bids');

  const [row] = await db
    .select({ auction: auctions, carDeletedAt: cars.deletedAt })
    .from(auctions)
    .innerJoin(cars, eq(cars.id, auctions.carId))
    .where(eq(auctions.id, auctionId));
  if (!row || row.carDeletedAt !== null || row.auction.status === 'draft') {
    throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
  }
  const { auction } = row;
  if (auction.sellerUserId === user.id) {
    throw new AppError(403, 'SELLER_CANNOT_BID', 'Sellers cannot bid on their own auctions');
  }
  const open = ['live', 'upcoming'].includes(auction.status) && !auction.isSuspended && !isAuctionOver(auction, now);
  if (!open) throw new AppError(400, 'AUCTION_NOT_AVAILABLE', 'Auction is not available for bidding');
  if (await hasUnpaidFees(db, user.id)) {
    throw new AppError(403, 'OUTSTANDING_FEES', 'You have an unpaid fee. Pay it before bidding.');
  }
  return authorizeHold(db, payments, {
    auctionId: auction.id,
    userId: user.id,
    amountAgorot: depositQuote(auction, settings),
  });
}

/**
 * Lets go of every deposit that is no longer securing anything: the auction is over
 * and neither a deal in progress nor a fee still being collected points at it. Also
 * gives up on deposit requests that were never answered.
 * @returns how many deposits were let go.
 */
export async function releaseFinishedHolds(
  db: Db,
  payments: PaymentProvider | null,
  now: Date = new Date()
): Promise<number> {
  if (!payments) return 0;
  let released = 0;

  await db.transaction(async (tx) => {
    const due = await tx.execute<{ id: string; provider_ref: string | null }>(sql`
      select h.id, h.provider_ref
      from deposit_holds h
      join auctions a on a.id = h.auction_id
      where h.status = 'held'
        and a.status in ('ended', 'sold', 'cancelled')
        and not exists (
          select 1 from deals d where d.deposit_hold_id = h.id and d.state in ('pending', 'disputed')
        )
        and not exists (select 1 from fees f where f.hold_id = h.id and f.status = 'pending')
      order by h.created_at
      limit 100
      for update of h skip locked
    `);
    for (const hold of due) {
      try {
        await payments.release({ holdRef: hold.provider_ref, reference: hold.id });
      } catch {
        // Left as it is; the next run tries again.
        continue;
      }
      await tx.update(depositHolds).set({ status: 'released' }).where(eq(depositHolds.id, hold.id));
      released += 1;
    }
  });

  const abandoned = await db
    .select({ id: depositHolds.id })
    .from(depositHolds)
    .where(
      and(eq(depositHolds.status, 'pending'), lt(depositHolds.createdAt, new Date(now.getTime() - ABANDONED_HOLD_MS)))
    );
  for (const hold of abandoned) {
    try {
      // The provider may have blocked the amount without our hearing of it.
      await payments.release({ holdRef: null, reference: hold.id });
    } catch {
      continue;
    }
    await db
      .update(depositHolds)
      .set({ status: 'failed', failureReason: 'No answer from the payment provider' })
      .where(and(eq(depositHolds.id, hold.id), eq(depositHolds.status, 'pending')));
  }
  return released;
}
