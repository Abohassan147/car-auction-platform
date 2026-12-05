/**
 * The cards a user has on file.
 */
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.ts';
import { auctions, deals, depositHolds, fees, paymentMethods, type PaymentMethod } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { PaymentError, type PaymentProvider } from '../../services/payments.ts';

export const MAX_CARDS_PER_USER = 5;

/** A provider failure in the words and status the caller should get. */
export function asAppError(error: unknown): unknown {
  if (!(error instanceof PaymentError)) return error;
  switch (error.code) {
    case 'PROVIDER_UNAVAILABLE':
      return new AppError(
        503,
        'PAYMENTS_UNAVAILABLE',
        'Payments are temporarily unavailable. Please try again shortly.'
      );
    case 'INVALID_CARD':
    case 'INVALID_SETUP_TOKEN':
      return new AppError(400, error.code, error.message);
    default:
      return new AppError(402, error.code, error.message);
  }
}

/** @throws AppError 503 when the marketplace runs without a payment provider. */
export function requireProvider(payments: PaymentProvider | null): PaymentProvider {
  if (!payments) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Payments are not available at the moment.');
  return payments;
}

export function presentCard(card: PaymentMethod) {
  return {
    id: card.id,
    brand: card.brand,
    last4: card.last4,
    expMonth: card.expMonth,
    expYear: card.expYear,
    isDefault: card.isDefault,
    createdAt: card.createdAt,
  };
}

export async function listCards(db: DbOrTx, userId: string): Promise<PaymentMethod[]> {
  return db
    .select()
    .from(paymentMethods)
    .where(and(eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)))
    .orderBy(asc(paymentMethods.createdAt));
}

/** Puts a card on file. The first one becomes the card deposits and fees go to. */
export async function addCard(
  db: Db,
  payments: PaymentProvider | null,
  userId: string,
  setupToken: string
): Promise<PaymentMethod> {
  const provider = requireProvider(payments);
  if ((await listCards(db, userId)).length >= MAX_CARDS_PER_USER) {
    throw new AppError(409, 'TOO_MANY_CARDS', `You can keep up to ${MAX_CARDS_PER_USER} cards. Remove one first.`);
  }
  const saved = await provider.saveCard(setupToken).catch((error: unknown) => {
    throw asAppError(error);
  });
  try {
    return await db.transaction(async (tx) => {
      const existing = await listCards(tx, userId);
      const [card] = await tx
        .insert(paymentMethods)
        .values({ userId, provider: provider.name, ...saved, isDefault: existing.length === 0 })
        .returning();
      if (!card) throw new Error('Card insert returned no row');
      return card;
    });
  } catch (error) {
    // Two cards added at the same moment both saw "no card yet".
    if (isUniqueViolation(error, 'payment_methods_one_default_per_user')) {
      const [card] = await db
        .insert(paymentMethods)
        .values({ userId, provider: provider.name, ...saved, isDefault: false })
        .returning();
      if (card) return card;
    }
    throw error;
  }
}

async function ownCard(tx: DbOrTx, userId: string, cardId: string): Promise<PaymentMethod> {
  const [card] = await tx
    .select()
    .from(paymentMethods)
    .where(and(eq(paymentMethods.id, cardId), eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)))
    .for('update');
  if (!card) throw new AppError(404, 'CARD_NOT_FOUND', 'Card not found');
  return card;
}

export async function setDefaultCard(db: Db, userId: string, cardId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const card = await ownCard(tx, userId, cardId);
    if (card.isDefault) return;
    await tx.update(paymentMethods).set({ isDefault: false }).where(eq(paymentMethods.userId, userId));
    await tx.update(paymentMethods).set({ isDefault: true }).where(eq(paymentMethods.id, card.id));
  });
}

/** True while the user has something a card may still be needed for. */
async function hasOpenObligations(tx: DbOrTx, userId: string): Promise<boolean> {
  const [[hold], [deal], [fee], [listing]] = await Promise.all([
    tx
      .select({ id: depositHolds.id })
      .from(depositHolds)
      .where(and(eq(depositHolds.userId, userId), inArray(depositHolds.status, ['pending', 'held'])))
      .limit(1),
    tx
      .select({ id: deals.id })
      .from(deals)
      .where(
        and(
          or(eq(deals.buyerUserId, userId), eq(deals.sellerUserId, userId)),
          inArray(deals.state, ['pending', 'disputed'])
        )
      )
      .limit(1),
    tx
      .select({ id: fees.id })
      .from(fees)
      .where(and(eq(fees.userId, userId), inArray(fees.status, ['pending', 'failed'])))
      .limit(1),
    tx
      .select({ id: auctions.id })
      .from(auctions)
      .where(and(eq(auctions.sellerUserId, userId), inArray(auctions.status, ['live', 'upcoming', 'paused', 'draft'])))
      .limit(1),
  ]);
  return Boolean(hold ?? deal ?? fee ?? listing);
}

/**
 * Takes a card off file. Refused for a card with a deposit on it, and for the last
 * card of someone who still has deposits, listings, deals or fees open.
 */
export async function removeCard(db: Db, userId: string, cardId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const card = await ownCard(tx, userId, cardId);
    const [held] = await tx
      .select({ id: depositHolds.id })
      .from(depositHolds)
      .where(and(eq(depositHolds.paymentMethodId, card.id), inArray(depositHolds.status, ['pending', 'held'])))
      .limit(1);
    const others = (await listCards(tx, userId)).filter((other) => other.id !== card.id);
    if (held || (others.length === 0 && (await hasOpenObligations(tx, userId)))) {
      throw new AppError(
        409,
        'CARD_IN_USE',
        'This card is securing a deposit, a listing or a deal in progress. Add another card first, or wait until they are finished.'
      );
    }
    await tx
      .update(paymentMethods)
      .set({ removedAt: new Date(), isDefault: false })
      .where(eq(paymentMethods.id, card.id));
    if (card.isDefault && others[0]) {
      await tx.update(paymentMethods).set({ isDefault: true }).where(eq(paymentMethods.id, others[0].id));
    }
  });
}
