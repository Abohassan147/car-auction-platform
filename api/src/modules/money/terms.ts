/**
 * The fee rules a sale was made under.
 *
 * They are written onto the deal when it is opened and read from there when it is
 * settled. Without that, changing the fee settings reached back into sales already
 * made: switching fees on charged a commission on deals opened while the site was
 * free, and raising a rate raised it for buyers who had bid under the old one.
 */
import type { MoneySettings } from '@shared';
import type { DbOrTx } from '../../db/client.ts';
import type { Deal, DealTerms } from '../../db/schema.ts';
import { activePlan } from './subscriptions.ts';

/** The rules in force now for a sale by this seller: a dealer on a plan pays the plan's rate. */
export async function currentTerms(
  db: DbOrTx,
  sellerUserId: string,
  settings: MoneySettings,
  now: Date
): Promise<DealTerms> {
  const plan = await activePlan(db, sellerUserId, now, settings);
  return {
    enabled: settings.enabled,
    buyerCommission: settings.buyerCommission,
    sellerCommission: plan?.plan.sellerCommission ?? settings.sellerCommission,
    depositTiers: settings.depositTiers,
  };
}

/**
 * The rules this deal is settled under: the ones recorded on it, or today's for a deal
 * opened before they were recorded.
 */
export async function termsOf(db: DbOrTx, deal: Deal, settings: MoneySettings, now: Date): Promise<DealTerms> {
  return deal.terms ?? (await currentTerms(db, deal.sellerUserId, settings, now));
}

/**
 * Whether money changes hands for this deal. The recorded rules can only say no: when
 * an administrator has switched fees off, nothing is charged whatever was recorded.
 */
export const chargesApply = (terms: DealTerms, settings: MoneySettings): boolean => terms.enabled && settings.enabled;
