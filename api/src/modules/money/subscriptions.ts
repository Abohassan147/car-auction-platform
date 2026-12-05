/**
 * Dealer plans: a monthly fee for a lower seller commission and a few featured
 * listings. The plans themselves are part of the fee schedule.
 *
 * A period is billed when it starts, like every other fee: the row is written in the
 * transaction that starts the period and collected by the settlement job. While that
 * fee is unpaid the plan gives nothing, and a plan whose period ends unpaid lapses.
 */
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { subscriptionPeriodEnd, type DealerPlan, type MoneySettings } from '@shared';
import type { Db, DbOrTx } from '../../db/client.ts';
import { fees, subscriptions, type Subscription, type User } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { loadMoneySettings } from './settings.ts';
import { defaultCard, hasUnpaidFees } from './standing.ts';

export interface ActivePlan {
  subscription: Subscription;
  plan: DealerPlan;
  /** Featured listings still included in this period. */
  featuredLeft: number;
}

/**
 * The plan whose benefits a user has right now: an active subscription inside its
 * period, to a plan that still exists, with nothing owed for it.
 */
export async function activePlan(
  db: DbOrTx,
  userId: string,
  now: Date = new Date(),
  settings?: MoneySettings
): Promise<ActivePlan | null> {
  const [subscription] = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.status, 'active')));
  if (!subscription || subscription.periodEnd <= now) return null;
  const plan = (settings ?? (await loadMoneySettings(db))).dealerPlans.find((p) => p.id === subscription.planId);
  if (!plan) return null;
  const [unpaid] = await db
    .select({ id: fees.id })
    .from(fees)
    .where(and(eq(fees.subscriptionId, subscription.id), inArray(fees.status, ['pending', 'failed'])))
    .limit(1);
  if (unpaid) return null;
  return { subscription, plan, featuredLeft: Math.max(0, plan.featuredPerMonth - subscription.featuredUsed) };
}

const billPeriod = (tx: DbOrTx, subscription: Subscription, plan: DealerPlan) =>
  tx
    .insert(fees)
    .values({
      userId: subscription.userId,
      kind: 'subscription',
      subscriptionId: subscription.id,
      periodStart: subscription.periodStart,
      amountAgorot: plan.monthlyFee * 100,
    })
    .onConflictDoNothing();

/**
 * Starts a plan for a verified dealer.
 * @throws AppError when subscriptions are off, the user is not a dealer, has no card,
 * owes a fee, or already has a plan.
 */
export async function subscribe(db: Db, user: User, planId: string, now: Date = new Date()): Promise<Subscription> {
  const settings = await loadMoneySettings(db);
  const plan = settings.dealerPlans.find((candidate) => candidate.id === planId);
  if (!settings.enabled || !plan) {
    throw new AppError(400, 'PLAN_NOT_AVAILABLE', 'This plan is not available at the moment.');
  }
  if (user.role !== 'dealer') {
    throw new AppError(403, 'DEALERS_ONLY', 'Plans are for verified dealers. Send in your trade licence first.');
  }
  if (await hasUnpaidFees(db, user.id)) {
    throw new AppError(403, 'OUTSTANDING_FEES', 'You have an unpaid fee. Pay it before taking a plan.');
  }
  if (!(await defaultCard(db, user.id))) {
    throw new AppError(402, 'PAYMENT_METHOD_REQUIRED', 'Add a payment card before taking a plan.');
  }
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(subscriptions)
        .values({ userId: user.id, planId: plan.id, periodStart: now, periodEnd: subscriptionPeriodEnd(now) })
        .returning();
      await billPeriod(tx, created!, plan);
      return created!;
    });
  } catch (error) {
    if (isUniqueViolation(error, 'subscriptions_one_active_per_user')) {
      throw new AppError(409, 'ALREADY_SUBSCRIBED', 'You already have a plan.');
    }
    throw error;
  }
}

/** Stops (or un-stops) the renewal. The plan runs to the end of the period that was paid for. */
export async function setRenewal(db: Db, userId: string, renew: boolean): Promise<Subscription> {
  const [updated] = await db
    .update(subscriptions)
    .set({ cancelAtPeriodEnd: !renew })
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.status, 'active')))
    .returning();
  if (!updated) throw new AppError(404, 'NO_SUBSCRIPTION', 'You have no plan.');
  return updated;
}

/**
 * Takes one featured listing from the plan's allowance, if there is one left. Called
 * inside the transaction that features the listing.
 */
export async function useIncludedFeature(tx: DbOrTx, userId: string, now: Date = new Date()): Promise<boolean> {
  const active = await activePlan(tx, userId, now);
  if (!active || active.featuredLeft <= 0) return false;
  const taken = await tx
    .update(subscriptions)
    .set({ featuredUsed: sql`${subscriptions.featuredUsed} + 1` })
    .where(
      and(
        eq(subscriptions.id, active.subscription.id),
        sql`${subscriptions.featuredUsed} < ${active.plan.featuredPerMonth}`
      )
    )
    .returning({ id: subscriptions.id });
  return taken.length > 0;
}

/**
 * At the end of each period: a plan the dealer stopped ends, one that was not paid
 * for (or whose plan no longer exists, or whose owner is no longer a dealer) lapses,
 * and the rest start a new period and are billed for it.
 */
export async function renewSubscriptions(
  db: Db,
  now: Date = new Date()
): Promise<{ renewed: number; ended: number; lapsed: number }> {
  const result = { renewed: 0, ended: 0, lapsed: 0 };
  const settings = await loadMoneySettings(db);
  const due = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.status, 'active'), lte(subscriptions.periodEnd, now)))
    .limit(200);
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      const [subscription] = await tx
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.id, id), eq(subscriptions.status, 'active'), lte(subscriptions.periodEnd, now)))
        .for('update', { skipLocked: true });
      if (!subscription) return;
      if (subscription.cancelAtPeriodEnd) {
        await tx.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.id, id));
        result.ended += 1;
        return;
      }
      const plan = settings.dealerPlans.find((candidate) => candidate.id === subscription.planId);
      const [owner] = await tx.execute<{ role: string; deleted: boolean }>(
        sql`select role, deleted_at is not null as deleted from users where id = ${subscription.userId}`
      );
      const [unpaid] = await tx
        .select({ id: fees.id })
        .from(fees)
        .where(and(eq(fees.subscriptionId, id), inArray(fees.status, ['pending', 'failed'])))
        .limit(1);
      if (!settings.enabled || !plan || unpaid || owner?.role !== 'dealer' || owner.deleted) {
        await tx.update(subscriptions).set({ status: 'lapsed' }).where(eq(subscriptions.id, id));
        result.lapsed += 1;
        return;
      }
      // The new period starts where the old one ended, so no day is billed twice or skipped.
      const [next] = await tx
        .update(subscriptions)
        .set({
          periodStart: subscription.periodEnd,
          periodEnd: subscriptionPeriodEnd(subscription.periodEnd),
          featuredUsed: 0,
        })
        .where(eq(subscriptions.id, id))
        .returning();
      await billPeriod(tx, next!, plan);
      result.renewed += 1;
    });
  }
  return result;
}
