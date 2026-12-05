/**
 * The fee schedule and deadlines an administrator can change, stored under `money` in
 * the single system_config row. Whatever is missing or malformed there falls back to
 * the built-in value, so a half-written setting can never stop bidding.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DEFAULT_MONEY_SETTINGS, MAX_BID_AMOUNT, type MoneySettings } from '@shared';
import type { DbOrTx } from '../../db/client.ts';
import { systemConfig } from '../../db/schema.ts';

const shekels = z.number().int().min(0).max(MAX_BID_AMOUNT);
const commission = z
  .object({ rateBps: z.number().int().min(0).max(2_000), min: shekels, max: shekels })
  .refine((rule) => rule.max >= rule.min, 'max cannot be lower than min');

export const moneySettingsSchema = z.object({
  enabled: z.boolean(),
  depositTiers: z
    .array(z.object({ upTo: shekels.positive().nullable(), deposit: shekels.positive() }))
    .min(1)
    .max(12)
    .refine(
      (tiers) => tiers.filter((tier) => tier.upTo === null).length === 1,
      'exactly one tier must have no upper bound'
    ),
  buyerCommission: commission,
  sellerCommission: commission,
  dealDeadlineDays: z.number().int().min(1).max(60),
  secondChanceHours: z
    .number()
    .int()
    .min(1)
    .max(14 * 24),
  vatBps: z.number().int().min(0).max(5_000),
  featuredFee: shekels,
  dealerPlans: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(40),
        name: z.string().trim().min(1).max(60),
        monthlyFee: shekels.positive(),
        sellerCommission: commission,
        featuredPerMonth: z.number().int().min(0).max(100),
      })
    )
    .max(6)
    .refine((plans) => new Set(plans.map((plan) => plan.id)).size === plans.length, 'plan ids must be unique'),
});

/** Stored settings laid over the defaults, one key at a time. */
export function mergeMoneySettings(stored: unknown): MoneySettings {
  const given = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = { ...DEFAULT_MONEY_SETTINGS };
  for (const key of Object.keys(DEFAULT_MONEY_SETTINGS) as (keyof MoneySettings)[]) {
    const field = moneySettingsSchema.shape[key].safeParse(given[key]);
    if (field.success) merged[key] = field.data;
  }
  return merged as unknown as MoneySettings;
}

export async function loadMoneySettings(db: DbOrTx): Promise<MoneySettings> {
  const [row] = await db.select({ settings: systemConfig.settings }).from(systemConfig).where(eq(systemConfig.id, 1));
  return mergeMoneySettings(row?.settings?.money);
}

/** Replaces the stored settings. The caller has validated them. */
export async function saveMoneySettings(db: DbOrTx, settings: MoneySettings, updatedBy: string | null): Promise<void> {
  const [row] = await db.select({ settings: systemConfig.settings }).from(systemConfig).where(eq(systemConfig.id, 1));
  const next = { ...(row?.settings ?? {}), money: settings };
  await db
    .insert(systemConfig)
    .values({ id: 1, settings: next, updatedBy })
    .onConflictDoUpdate({ target: systemConfig.id, set: { settings: next, updatedBy } });
}
