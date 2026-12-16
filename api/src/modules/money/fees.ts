/**
 * Fees: what a user owes the marketplace, and collecting it.
 *
 * A fee is written in the same transaction as the event that causes it (a deal
 * completing, a buyer backing out), as a row that says "pending". Collecting is a
 * separate step that talks to the payment provider and can be repeated: the provider
 * is asked with the fee's own id, so asking twice charges once.
 *
 * A fee tied to a deposit is taken from the deposit first; the card is charged only
 * for what the deposit does not cover.
 */
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { vatPartOf } from '@shared';
import type { Db, Tx } from '../../db/client.ts';
import { depositHolds, fees, invoices, outbox, type Fee, type FeeKind } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { PaymentError, type PaymentProvider } from '../../services/payments.ts';
import { requireProvider } from './cards.ts';
import { loadMoneySettings } from './settings.ts';
import { defaultCard } from './standing.ts';

/** An outage is retried this many times, with growing pauses, before the fee is marked unpaid. */
export const MAX_FEE_ATTEMPTS = 10;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;

export const FEE_DESCRIPTIONS: Record<FeeKind, string> = {
  buyer_commission: 'Buyer commission',
  seller_commission: 'Seller commission',
  buyer_cancellation: 'Cancellation fee (buyer)',
  seller_cancellation: 'Cancellation fee (seller)',
  featured_listing: 'Featured listing',
  subscription: 'Dealer plan',
};

export interface NewFee {
  userId: string;
  kind: FeeKind;
  amountAgorot: number;
  dealId?: string | null;
  auctionId?: string | null;
  holdId?: string | null;
}

/** Records a fee. Does nothing for a zero amount or a fee that deal already has. */
export async function addFee(tx: Tx, fee: NewFee): Promise<Fee | undefined> {
  if (fee.amountAgorot <= 0) return undefined;
  const [row] = await tx.insert(fees).values(fee).onConflictDoNothing().returning();
  return row;
}

function retryPause(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

/**
 * Tries to collect one pending fee.
 * @returns the fee as it now stands, or undefined when it does not exist, is not
 *   pending, or another instance is collecting it right now.
 */
export async function collectFee(
  db: Db,
  payments: PaymentProvider | null,
  feeId: string,
  now: Date = new Date()
): Promise<Fee | undefined> {
  const provider = requireProvider(payments);
  return db.transaction(async (tx) => {
    const [fee] = await tx.select().from(fees).where(eq(fees.id, feeId)).for('update', { skipLocked: true });
    if (!fee || fee.status !== 'pending') return undefined;

    let collected = fee.collectedAgorot;
    let refusal: string | null = null;
    let outage = false;

    try {
      // From the deposit first.
      if (fee.holdId && collected < fee.amountAgorot) {
        const [hold] = await tx.select().from(depositHolds).where(eq(depositHolds.id, fee.holdId)).for('update');
        if (hold?.status === 'held' && hold.providerRef) {
          const take = Math.min(fee.amountAgorot - collected, hold.amountAgorot);
          try {
            await provider.capture({ holdRef: hold.providerRef, amountAgorot: take, reference: fee.id });
            await tx
              .update(depositHolds)
              .set({ status: 'captured', capturedAgorot: take })
              .where(eq(depositHolds.id, hold.id));
            collected += take;
          } catch (error) {
            // A deposit that lapsed at the bank is not the end: the card is charged instead.
            if (!(error instanceof PaymentError) || error.retryable) throw error;
          }
        }
      }
      // The card for the rest.
      if (collected < fee.amountAgorot) {
        const card = await defaultCard(tx, fee.userId);
        if (!card) throw new PaymentError('CARD_DECLINED', 'No payment card on file');
        await provider.charge({
          cardToken: card.token,
          amountAgorot: fee.amountAgorot - collected,
          reference: `${fee.id}:card`,
          description: FEE_DESCRIPTIONS[fee.kind],
        });
        collected = fee.amountAgorot;
      }
    } catch (error) {
      if (!(error instanceof PaymentError)) throw error;
      refusal = error.message;
      outage = error.retryable;
    }

    const attempts = fee.attempts + 1;
    const paid = collected >= fee.amountAgorot;
    const giveUp = !paid && (!outage || attempts >= MAX_FEE_ATTEMPTS);
    const [updated] = await tx
      .update(fees)
      .set({
        collectedAgorot: collected,
        attempts,
        lastError: paid ? null : refusal,
        status: paid ? 'paid' : giveUp ? 'failed' : 'pending',
        paidAt: paid ? now : null,
        nextAttemptAt: paid || giveUp ? fee.nextAttemptAt : new Date(now.getTime() + retryPause(attempts)),
      })
      .where(eq(fees.id, fee.id))
      .returning();

    // An unpaid fee stops the account from bidding and listing; its owner is told,
    // instead of finding out at the next bid.
    if (giveUp) {
      await tx.insert(outbox).values({ topic: 'fee.failed', payload: { feeId: fee.id, userId: fee.userId } });
    }

    if (paid) {
      const { vatBps } = await loadMoneySettings(tx);
      const vatAgorot = vatPartOf(fee.amountAgorot, vatBps);
      await tx
        .insert(invoices)
        .values({
          feeId: fee.id,
          userId: fee.userId,
          description: FEE_DESCRIPTIONS[fee.kind],
          netAgorot: fee.amountAgorot - vatAgorot,
          vatAgorot,
          totalAgorot: fee.amountAgorot,
          vatBps,
        })
        .onConflictDoNothing();
    }
    return updated;
  });
}

/** Collects the pending fees that are due. @returns how many were paid in this run. */
export async function collectDueFees(
  db: Db,
  payments: PaymentProvider | null,
  now: Date = new Date()
): Promise<number> {
  if (!payments) return 0;
  const due = await db
    .select({ id: fees.id })
    .from(fees)
    .where(and(eq(fees.status, 'pending'), lte(fees.nextAttemptAt, now)))
    .orderBy(asc(fees.createdAt))
    .limit(50);
  let paid = 0;
  for (const { id } of due) {
    const fee = await collectFee(db, payments, id, now);
    if (fee?.status === 'paid') paid += 1;
  }
  return paid;
}

/**
 * The user asks for an unpaid fee to be tried again, typically after changing their card.
 * @throws AppError 402 when the card refuses again.
 */
export async function payFee(
  db: Db,
  payments: PaymentProvider | null,
  userId: string,
  feeId: string,
  now: Date = new Date()
): Promise<Fee> {
  requireProvider(payments);
  const [reopened] = await db
    .update(fees)
    .set({ status: 'pending', attempts: 0, nextAttemptAt: now })
    .where(and(eq(fees.id, feeId), eq(fees.userId, userId), sql`${fees.status} in ('failed', 'pending')`))
    .returning();
  if (!reopened) throw new AppError(404, 'FEE_NOT_FOUND', 'Nothing to pay');
  const fee = await collectFee(db, payments, feeId, now);
  if (!fee) throw new AppError(409, 'FEE_IN_PROGRESS', 'This payment is being processed. Try again in a moment.');
  if (fee.status === 'paid') return fee;
  if (fee.status === 'pending') {
    throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Payments are temporarily unavailable. It will be tried again.');
  }
  throw new AppError(402, 'CARD_DECLINED', fee.lastError ?? 'The card was declined');
}
