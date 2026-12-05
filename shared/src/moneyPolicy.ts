/**
 * What the marketplace charges and when: the deposit a bidder puts down, the
 * commissions on a completed sale, and the deadlines of the deal that follows an
 * auction. Pure: no database.
 *
 * The car's price never passes through the marketplace. The buyer pays the seller
 * directly; the marketplace only holds a deposit on the bidder's card and collects
 * its own fees.
 *
 * Amounts in the settings are whole shekels, like every price on the wire. The
 * helpers return agorot, which is what gets stored and charged.
 */
import { shekelsToAgorot } from './auctionPolicy.ts';

/** The deposit for a car priced up to `upTo` shekels; `upTo: null` is "anything above". */
export interface DepositTier {
  upTo: number | null;
  deposit: number;
}

/** A percentage of the sale price, in basis points (150 = 1.5%), kept between two bounds. */
export interface CommissionRule {
  rateBps: number;
  min: number;
  max: number;
}

/** A monthly plan a verified dealer can take. */
export interface DealerPlan {
  /** Stable name of the plan: "dealer", "dealer-plus". */
  id: string;
  name: string;
  /** Shekels per period, VAT included. */
  monthlyFee: number;
  /** The seller commission a subscriber pays instead of the general one. */
  sellerCommission: CommissionRule;
  /** Featured listings included in each period. */
  featuredPerMonth: number;
}

export interface MoneySettings {
  /**
   * Off: bidding needs no deposit, listing needs no card and nothing is charged. The
   * deal room and its confirmations work either way.
   */
  enabled: boolean;
  depositTiers: DepositTier[];
  buyerCommission: CommissionRule;
  sellerCommission: CommissionRule;
  /** Days the two sides have to complete the sale after the auction. */
  dealDeadlineDays: number;
  /** Hours the next bidder has to take the car when the winner backed out. */
  secondChanceHours: number;
  /** VAT in basis points. The fees above include it. */
  vatBps: number;
  /** Price of showing a listing ahead of the others; 0 turns the option off. */
  featuredFee: number;
  /** The plans dealers can subscribe to. An empty list turns subscriptions off. */
  dealerPlans: DealerPlan[];
}

/** Starting values. Every one of them can be changed by an administrator. */
export const DEFAULT_MONEY_SETTINGS: MoneySettings = {
  enabled: false,
  depositTiers: [
    { upTo: 20_000, deposit: 500 },
    { upTo: 50_000, deposit: 1_000 },
    { upTo: 150_000, deposit: 2_500 },
    { upTo: null, deposit: 5_000 },
  ],
  buyerCommission: { rateBps: 150, min: 250, max: 3_000 },
  sellerCommission: { rateBps: 100, min: 150, max: 2_000 },
  dealDeadlineDays: 7,
  secondChanceHours: 48,
  vatBps: 1_800,
  featuredFee: 99,
  dealerPlans: [
    {
      id: 'dealer',
      name: 'Dealer',
      monthlyFee: 299,
      sellerCommission: { rateBps: 50, min: 100, max: 1_000 },
      featuredPerMonth: 3,
    },
  ],
};

/** Length of one period of a dealer plan. */
export const SUBSCRIPTION_PERIOD_DAYS = 30;

/** Strikes within STRIKE_WINDOW_MS that put an account on hold for an administrator. */
export const STRIKE_LIMIT = 2;
export const STRIKE_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** The deposit, in agorot, held from someone bidding on a car at this price (shekels). */
export function depositFor(price: number, tiers: readonly DepositTier[]): number {
  const sorted = [...tiers].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  const tier = sorted.find((candidate) => candidate.upTo === null || price <= candidate.upTo) ?? sorted.at(-1);
  return shekelsToAgorot(tier?.deposit ?? 0);
}

/** A commission, in agorot, on a sale at this price (agorot). Whole shekels, rounded up. */
export function commissionFor(priceAgorot: number, rule: CommissionRule): number {
  if (rule.rateBps <= 0 && rule.min <= 0) return 0;
  const shekels = Math.ceil((priceAgorot * rule.rateBps) / 10_000 / 100);
  return shekelsToAgorot(Math.min(Math.max(shekels, rule.min), Math.max(rule.max, rule.min)));
}

/** The VAT inside an amount that includes it, in agorot. */
export function vatPartOf(totalAgorot: number, vatBps: number): number {
  return Math.round((totalAgorot * vatBps) / (10_000 + vatBps));
}

export function dealDeadline(from: Date, settings: Pick<MoneySettings, 'dealDeadlineDays'>): Date {
  return new Date(from.getTime() + settings.dealDeadlineDays * DAY_MS);
}

export function subscriptionPeriodEnd(from: Date): Date {
  return new Date(from.getTime() + SUBSCRIPTION_PERIOD_DAYS * DAY_MS);
}

export function secondChanceDeadline(from: Date, settings: Pick<MoneySettings, 'secondChanceHours'>): Date {
  return new Date(from.getTime() + settings.secondChanceHours * HOUR_MS);
}
