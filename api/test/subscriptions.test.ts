/**
 * Dealer plans: who can take one, what a period costs and gives, and what happens at
 * the end of each period.
 */
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_MONEY_SETTINGS, SUBSCRIPTION_PERIOD_DAYS, type MoneySettings } from '@shared';
import type { Database } from '../src/db/client.ts';
import { auctions, fees, invoices, paymentMethods, subscriptions, users } from '../src/db/schema.ts';
import type { Auction, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { confirmDeal } from '../src/modules/money/deals.ts';
import { collectDueFees } from '../src/modules/money/fees.ts';
import { placeDeposit } from '../src/modules/money/holds.ts';
import { mergeMoneySettings, moneySettingsSchema, saveMoneySettings } from '../src/modules/money/settings.ts';
import { activePlan, renewSubscriptions } from '../src/modules/money/subscriptions.ts';
import { createSandboxProvider, sandboxCardToken, type SandboxProvider } from '../src/services/payments.ts';
import { createHarness, makeAccount, signIn, testEnv, type Client, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

const OK = '4242424242424242';
const DECLINES = '4000000000000002';
const DAY = 24 * 60 * 60 * 1000;
const [PLAN] = DEFAULT_MONEY_SETTINGS.dealerPlans;

let database: Database;
let h: Harness;
let sandbox: SandboxProvider;
let dealer: User;
let buyer: User;
let asDealer: Client;

beforeAll(async () => {
  database = openTestDatabase(30);
  const env = testEnv();
  sandbox = createSandboxProvider(env.AUTH_SECRET);
  h = await createHarness(database.db, { env, payments: sandbox });
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});

const moneyOn = (overrides: Partial<MoneySettings> = {}) =>
  saveMoneySettings(database.db, { ...DEFAULT_MONEY_SETTINGS, enabled: true, ...overrides }, null);

async function giveCard(user: User, number = OK) {
  await database.db.insert(paymentMethods).values({
    userId: user.id,
    provider: 'sandbox',
    token: sandboxCardToken(number),
    brand: 'Visa',
    last4: number.slice(-4),
    expMonth: 12,
    expYear: new Date().getFullYear() + 2,
    isDefault: true,
  });
}

beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  sandbox.calls.length = 0;
  sandbox.outage = false;
  [dealer, buyer] = await Promise.all([makeAccount(db, { role: 'dealer' }), makeAccount(db)]);
  await moneyOn();
  await Promise.all([giveCard(dealer), giveCard(buyer)]);
  asDealer = await signIn(h, dealer);
});

const take = (client: Client = asDealer, planId = PLAN!.id) => client.post('/api/payments/subscription', { planId });
const subscriptionOf = async (user: User = dealer) =>
  (await database.db.select().from(subscriptions).where(eq(subscriptions.userId, user.id)))[0];
const planFees = (user: User = dealer) =>
  database.db
    .select()
    .from(fees)
    .where(and(eq(fees.userId, user.id), eq(fees.kind, 'subscription')))
    .orderBy(fees.createdAt);
const charges = () => sandbox.calls.filter((call) => call.op === 'charge');

describe('the plans in the fee schedule', () => {
  test('there is a default plan, and stored plans are validated', () => {
    expect(PLAN).toMatchObject({ id: 'dealer', monthlyFee: 299, featuredPerMonth: 3 });
    expect(PLAN!.sellerCommission.rateBps).toBeLessThan(DEFAULT_MONEY_SETTINGS.sellerCommission.rateBps);
    const valid = { ...DEFAULT_MONEY_SETTINGS, enabled: true };
    expect(moneySettingsSchema.safeParse(valid).success).toBe(true);
    const bad = (plans: unknown) => moneySettingsSchema.safeParse({ ...valid, dealerPlans: plans }).success;
    expect(bad([PLAN, PLAN])).toBe(false);
    expect(bad([{ ...PLAN, id: 'Has Spaces' }])).toBe(false);
    expect(bad([{ ...PLAN, monthlyFee: 0 }])).toBe(false);
    expect(bad([{ ...PLAN, featuredPerMonth: -1 }])).toBe(false);
    expect(bad([])).toBe(true);
    // A broken stored value falls back to the built-in plans.
    expect(mergeMoneySettings({ dealerPlans: 'nonsense' }).dealerPlans).toEqual(DEFAULT_MONEY_SETTINGS.dealerPlans);
    expect(mergeMoneySettings({ dealerPlans: [] }).dealerPlans).toEqual([]);
  });
});

describe('taking a plan', () => {
  test('a dealer is charged for the first period at once and gets the benefits', async () => {
    const now = Date.now();
    const res = await take();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      subscription: { planId: 'dealer', name: 'Dealer', monthlyFee: 299, renews: true, active: true, featuredLeft: 3 },
      fee: { kind: 'subscription', amount: 299, status: 'paid' },
    });
    const stored = (await subscriptionOf())!;
    expect(Math.abs(stored.periodEnd.getTime() - (now + SUBSCRIPTION_PERIOD_DAYS * DAY))).toBeLessThan(10_000);
    expect(charges()).toHaveLength(1);
    expect(charges()[0]).toMatchObject({ amountAgorot: 29_900, ok: true });
    const [receipt] = await database.db.select().from(invoices);
    expect(receipt).toMatchObject({ userId: dealer.id, totalAgorot: 29_900, description: 'Dealer plan' });
    expect(await activePlan(database.db, dealer.id)).toMatchObject({ featuredLeft: 3, plan: { id: 'dealer' } });

    const page = (await asDealer.get('/api/payments')).json();
    expect(page).toMatchObject({ canSubscribe: true, subscription: { active: true, planId: 'dealer' } });
    expect(page.terms.dealerPlans).toEqual(DEFAULT_MONEY_SETTINGS.dealerPlans);
  });

  test('is refused to anyone who is not a dealer, has no card, owes a fee, or already has one', async () => {
    const asBuyer = await signIn(h, buyer);
    const notDealer = await take(asBuyer);
    expect([notDealer.statusCode, notDealer.json().code]).toEqual([403, 'DEALERS_ONLY']);
    expect((await asBuyer.get('/api/payments')).json()).toMatchObject({ canSubscribe: false, subscription: null });
    expect((await take(h.client())).statusCode).toBe(401);
    expect((await take(asDealer, 'no-such-plan')).json().code).toBe('PLAN_NOT_AVAILABLE');

    const cardless = await makeAccount(database.db, { role: 'dealer' });
    expect((await take(await signIn(h, cardless))).json().code).toBe('PAYMENT_METHOD_REQUIRED');
    const debtor = await makeAccount(database.db, { role: 'dealer' });
    await giveCard(debtor);
    await database.db
      .insert(fees)
      .values({ userId: debtor.id, kind: 'featured_listing', amountAgorot: 9900, status: 'failed' });
    expect((await take(await signIn(h, debtor))).json().code).toBe('OUTSTANDING_FEES');

    expect((await take()).statusCode).toBe(201);
    const twice = await take();
    expect([twice.statusCode, twice.json().code]).toEqual([409, 'ALREADY_SUBSCRIBED']);
    expect(await database.db.select().from(subscriptions)).toHaveLength(1);
    expect(charges()).toHaveLength(1);

    await moneyOn({ enabled: false });
    const other = await makeAccount(database.db, { role: 'dealer' });
    await giveCard(other);
    expect((await take(await signIn(h, other))).json().code).toBe('PLAN_NOT_AVAILABLE');
  });

  test('a plan whose first charge is refused gives nothing until it is paid', async () => {
    await database.db
      .update(paymentMethods)
      .set({ token: sandboxCardToken(DECLINES) })
      .where(eq(paymentMethods.userId, dealer.id));
    const res = await take();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ subscription: { active: false, featuredLeft: 0 }, fee: { status: 'failed' } });
    expect(await activePlan(database.db, dealer.id)).toBeNull();

    // Paid with a card that works: the plan starts giving.
    await database.db
      .update(paymentMethods)
      .set({ token: sandboxCardToken(OK) })
      .where(eq(paymentMethods.userId, dealer.id));
    const [owed] = await planFees();
    expect((await asDealer.post(`/api/payments/fees/${owed!.id}/pay`)).json().fee.status).toBe('paid');
    expect(await activePlan(database.db, dealer.id)).not.toBeNull();
  });
});

describe('what a plan gives', () => {
  async function sellFor(price: number): Promise<Auction> {
    const auction = await makeAuction(database.db, await makeCar(database.db, dealer), { startPrice: 20_000 });
    await placeDeposit(database.db, sandbox, buyer, auction.id);
    const bid = await placeBid(database.db, {
      auctionId: auction.id,
      userId: buyer.id,
      amount: price,
      confirmedLarge: true,
    });
    if (!bid.ok) throw new Error(bid.code);
    await database.db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(database.db);
    return auction;
  }
  const sellerCommission = async () =>
    (
      await database.db
        .select()
        .from(fees)
        .where(and(eq(fees.userId, dealer.id), eq(fees.kind, 'seller_commission')))
    )[0];

  test('the seller commission follows the plan, and the deal page says so beforehand', async () => {
    await take();
    const auction = await sellFor(100_000);
    const [dealRow] = (await asDealer.get('/api/deals')).json().items;
    // 0.5% of 100,000 on the plan; it would be 1%, 1,000, without it.
    expect(dealRow.costs.commission).toBe(500);
    expect((await asDealer.get(`/api/deals/${dealRow.id}`)).json().deal.costs.commission).toBe(500);
    await confirmDeal(database.db, dealRow.id, buyer.id);
    await confirmDeal(database.db, dealRow.id, dealer.id);
    expect((await sellerCommission())!.amountAgorot).toBe(50_000);
    expect((await getAuction(database.db, auction.id)).dealStatus).toBe('completed');
  });

  test('without a plan, or with one that is not paid for, the general rate applies', async () => {
    await database.db
      .update(paymentMethods)
      .set({ token: sandboxCardToken(DECLINES) })
      .where(eq(paymentMethods.userId, dealer.id));
    await take();
    // The unpaid plan fee would stop a new listing; the car here was listed before.
    await sellFor(100_000);
    const [dealRow] = (await asDealer.get('/api/deals')).json().items;
    expect(dealRow.costs.commission).toBe(1000);
    await confirmDeal(database.db, dealRow.id, buyer.id);
    await confirmDeal(database.db, dealRow.id, dealer.id);
    expect((await sellerCommission())!.amountAgorot).toBe(100_000);
  });

  test('featured listings are included up to the allowance, then cost the usual fee', async () => {
    await take();
    const feature = async () => {
      const auction = await makeAuction(database.db, await makeCar(database.db, dealer));
      return { auction, res: await asDealer.post(`/api/auctions/${auction.id}/feature`) };
    };
    const offered = await makeAuction(database.db, await makeCar(database.db, dealer));
    // The seller is told beforehand that it costs nothing more; nobody else is told anything.
    expect((await asDealer.get(`/api/auctions/${offered.id}`)).json()).toMatchObject({
      featureFee: 99,
      featureIncluded: true,
    });
    expect((await (await signIn(h, buyer)).get(`/api/auctions/${offered.id}`)).json()).toMatchObject({
      featureFee: null,
      featureIncluded: false,
    });
    for (let i = 0; i < PLAN!.featuredPerMonth; i += 1) {
      const { auction, res } = await feature();
      expect(res.json(), `listing ${i}`).toEqual({ ok: true, featured: true, fee: null, included: true });
      expect((await getAuction(database.db, auction.id)).featuredAt).not.toBeNull();
    }
    expect((await subscriptionOf())!.featuredUsed).toBe(3);
    expect(await database.db.select().from(fees).where(eq(fees.kind, 'featured_listing'))).toHaveLength(0);
    expect((await asDealer.get('/api/payments')).json().subscription.featuredLeft).toBe(0);

    expect((await asDealer.get(`/api/auctions/${offered.id}`)).json().featureIncluded).toBe(false);
    const { res } = await feature();
    expect(res.json()).toMatchObject({ featured: true, fee: { kind: 'featured_listing', amount: 99, status: 'paid' } });
    expect((await subscriptionOf())!.featuredUsed).toBe(3);
  });
});

describe('at the end of a period', () => {
  const afterPeriods = (n: number) => new Date(Date.now() + n * SUBSCRIPTION_PERIOD_DAYS * DAY + 60_000);

  test('the plan renews: a new period that starts where the old one ended, billed once', async () => {
    await take();
    const first = (await subscriptionOf())!;
    await database.db.update(subscriptions).set({ featuredUsed: 2 }).where(eq(subscriptions.id, first.id));
    expect(await renewSubscriptions(database.db, new Date(Date.now() + 29 * DAY))).toEqual({
      renewed: 0,
      ended: 0,
      lapsed: 0,
    });

    const now = afterPeriods(1);
    // Past the end of what was paid for, the plan gives nothing even before the job runs.
    expect(await activePlan(database.db, dealer.id, now)).toBeNull();
    expect(await renewSubscriptions(database.db, now)).toEqual({ renewed: 1, ended: 0, lapsed: 0 });
    const second = (await subscriptionOf())!;
    expect(second.periodStart.getTime()).toBe(first.periodEnd.getTime());
    expect(second.periodEnd.getTime()).toBe(first.periodEnd.getTime() + SUBSCRIPTION_PERIOD_DAYS * DAY);
    expect(second.featuredUsed).toBe(0);
    // Running the job again in the same period bills nothing more.
    expect(await renewSubscriptions(database.db, now)).toEqual({ renewed: 0, ended: 0, lapsed: 0 });
    expect((await planFees()).map((fee) => fee.status)).toEqual(['paid', 'pending']);
    // Until the new period is paid for, the plan gives nothing.
    expect(await activePlan(database.db, dealer.id, now)).toBeNull();
    await collectDueFees(database.db, sandbox, now);
    expect((await planFees()).map((fee) => fee.status)).toEqual(['paid', 'paid']);
    expect(await activePlan(database.db, dealer.id, now)).toMatchObject({ featuredLeft: 3 });
    expect(charges()).toHaveLength(2);
  });

  test('a plan the dealer stopped runs to the end of what was paid for, then ends', async () => {
    await take();
    const stopped = await asDealer.post('/api/payments/subscription/renewal', { renew: false });
    expect(stopped.json().subscription).toMatchObject({ renews: false, active: true });
    expect(await activePlan(database.db, dealer.id)).not.toBeNull();
    // Changing their mind before the end keeps it going.
    expect(
      (await asDealer.post('/api/payments/subscription/renewal', { renew: true })).json().subscription.renews
    ).toBe(true);
    await asDealer.post('/api/payments/subscription/renewal', { renew: false });

    expect(await renewSubscriptions(database.db, afterPeriods(1))).toEqual({ renewed: 0, ended: 1, lapsed: 0 });
    expect((await subscriptionOf())!.status).toBe('cancelled');
    expect(await planFees()).toHaveLength(1);
    expect((await asDealer.get('/api/payments')).json().subscription).toBeNull();
    expect((await asDealer.post('/api/payments/subscription/renewal', { renew: true })).statusCode).toBe(404);
    // A new plan can be taken afterwards.
    expect((await take()).statusCode).toBe(201);
  });

  test('a plan that was not paid for lapses instead of renewing', async () => {
    await take();
    const now = afterPeriods(1);
    await renewSubscriptions(database.db, now);
    await database.db
      .update(paymentMethods)
      .set({ token: sandboxCardToken(DECLINES) })
      .where(eq(paymentMethods.userId, dealer.id));
    await collectDueFees(database.db, sandbox, now);
    expect((await planFees()).map((fee) => fee.status)).toEqual(['paid', 'failed']);

    expect(await renewSubscriptions(database.db, afterPeriods(2))).toEqual({ renewed: 0, ended: 0, lapsed: 1 });
    expect((await subscriptionOf())!.status).toBe('lapsed');
    expect(await planFees()).toHaveLength(2);
  });

  test('a plan lapses when its owner is no longer a dealer or the plan was withdrawn', async () => {
    await take();
    const second = await makeAccount(database.db, { role: 'dealer' });
    await giveCard(second);
    await take(await signIn(h, second));
    await database.db.update(users).set({ role: 'user' }).where(eq(users.id, dealer.id));
    expect(await renewSubscriptions(database.db, afterPeriods(1))).toEqual({ renewed: 1, ended: 0, lapsed: 1 });
    expect((await subscriptionOf(dealer))!.status).toBe('lapsed');

    await moneyOn({ dealerPlans: [] });
    expect(await activePlan(database.db, second.id, afterPeriods(1))).toBeNull();
    expect(await renewSubscriptions(database.db, afterPeriods(2))).toEqual({ renewed: 0, ended: 0, lapsed: 1 });
  });
});
