/**
 * Small questions about where a user stands with money, asked from inside other
 * modules' transactions (bidding, listing). Reads only.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { depositHolds, fees, paymentMethods, type PaymentMethod } from '../../db/schema.ts';

/** True when the user's deposit for this auction is in place. */
export async function hasActiveHold(db: DbOrTx, auctionId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: depositHolds.id })
    .from(depositHolds)
    .where(
      and(eq(depositHolds.auctionId, auctionId), eq(depositHolds.userId, userId), eq(depositHolds.status, 'held'))
    );
  return row !== undefined;
}

/** True when a fee could not be collected from the user and is still owed. */
export async function hasUnpaidFees(db: DbOrTx, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: fees.id })
    .from(fees)
    .where(and(eq(fees.userId, userId), eq(fees.status, 'failed')))
    .limit(1);
  return row !== undefined;
}

/** The card fees and deposits go to, if the user has one on file. */
export async function defaultCard(db: DbOrTx, userId: string): Promise<PaymentMethod | undefined> {
  const [row] = await db
    .select()
    .from(paymentMethods)
    .where(
      and(eq(paymentMethods.userId, userId), eq(paymentMethods.isDefault, true), isNull(paymentMethods.removedAt))
    );
  return row;
}
