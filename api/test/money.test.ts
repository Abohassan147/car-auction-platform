/**
 * Cards, deposits, the deal after an auction, and the fees that follow from how it
 * ends, against a real database and the stand-in payment provider.
 */
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_MONEY_SETTINGS, STRIKE_LIMIT, type MoneySettings } from '@shared';
import type { Database } from '../src/db/client.ts';
import {
  adminAuditLog,
  auctions,
  bidEvents,
  bids,
  cars,
  deals,
  depositHolds,
  fees,
  invoices,
  outbox,
  paymentMethods,
  strikes,
  users,
} from '../src/db/schema.ts';
import type { Auction, Car, Deal, DepositHold, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { buyNow } from '../src/modules/bids/buyNow.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import {
  STRIKES_REASON,
  acceptOffer,
  cancelDeal,
  confirmDeal,
  declineOffer,
  reportDeal,
  resolveDeal,
  runDealDeadlines,
  settleDealDeadline,
} from '../src/modules/money/deals.ts';
import { MAX_FEE_ATTEMPTS, collectDueFees } from '../src/modules/money/fees.ts';
import { ABANDONED_HOLD_MS, placeDeposit, releaseFinishedHolds } from '../src/modules/money/holds.ts';
import { loadMoneySettings, saveMoneySettings } from '../src/modules/money/settings.ts';
import { recomputeRisk } from '../src/modules/risk/score.ts';
import { createSandboxProvider, sandboxCardToken, type SandboxProvider } from '../src/services/payments.ts';
import { createHarness, makeAccount, signIn, testEnv, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

const OK = '4242424242424242';
const OK_TOO = '5555555555554444';
const DECLINES = '4000000000000002';
const NO_CHARGE = '4000000000009995';
const EXPIRY = { expMonth: 12, expYear: new Date().getFullYear() + 2 };

let database: Database;
let h: Harness;
let sandbox: SandboxProvider;
let seller: User;
let alice: User;
let bob: User;
let admin: User;
let car: Car;
let auction: Auction;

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
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  sandbox.calls.length = 0;
  sandbox.outage = false;
  [seller, alice, bob, admin] = await Promise.all([
    makeAccount(db),
    makeAccount(db),
    makeAccount(db),
    makeAccount(db, { role: 'admin' }),
  ]);
  car = await makeCar(db, seller);
  auction = await makeAuction(db, car, { startPrice: 20_000 });
});

/* ---------- helpers ---------- */

const moneyOn = (overrides: Partial<MoneySettings> = {}) =>
  saveMoneySettings(database.db, { ...DEFAULT_MONEY_SETTINGS, enabled: true, ...overrides }, null);

/** Puts a card on file directly, as if the user had added it. */
async function giveCard(user: User, number = OK, isDefault = true) {
  const [card] = await database.db
    .insert(paymentMethods)
    .values({
      userId: user.id,
      provider: 'sandbox',
      token: sandboxCardToken(number),
      brand: 'Visa',
      last4: number.slice(-4),
      ...EXPIRY,
      isDefault,
    })
    .returning();
  return card!;
}

const deposit = (user: User, target: Auction = auction) => placeDeposit(database.db, sandbox, user, target.id);

async function bid(user: User, amount: number, target: Auction = auction) {
  const result = await placeBid(database.db, { auctionId: target.id, userId: user.id, amount, confirmedLarge: true });
  if (!result.ok) throw new Error(`Bid refused: ${result.code}`);
  return result;
}

/** Moves the auction's end into the past and lets the closer run. */
async function close(target: Auction = auction) {
  await database.db
    .update(auctions)
    .set({ endsAt: new Date(Date.now() - 1000) })
    .where(eq(auctions.id, target.id));
  await closeDueAuctions(database.db);
}

/** What the periodic job does after deals change: collect fees, let finished deposits go. */
async function settle(now = new Date()) {
  await collectDueFees(database.db, sandbox, now);
  await releaseFinishedHolds(database.db, sandbox, now);
}

async function dealOf(target: Auction = auction, state?: Deal['state']): Promise<Deal> {
  const rows = await database.db
    .select()
    .from(deals)
    .where(and(eq(deals.auctionId, target.id), state ? eq(deals.state, state) : undefined))
    .orderBy(deals.createdAt);
  const deal = rows.at(-1);
  if (!deal) throw new Error('No deal');
  return deal;
}

const feesOf = (user: User) => database.db.select().from(fees).where(eq(fees.userId, user.id)).orderBy(fees.createdAt);
const holdOf = async (user: User, target: Auction = auction): Promise<DepositHold | undefined> =>
  (
    await database.db
      .select()
      .from(depositHolds)
      .where(and(eq(depositHolds.userId, user.id), eq(depositHolds.auctionId, target.id)))
      .orderBy(depositHolds.createdAt)
  ).at(-1);
const userNow = async (user: User) => (await database.db.select().from(users).where(eq(users.id, user.id)))[0]!;
const calls = (op: string) => sandbox.calls.filter((call) => call.op === op);

/**
 * Fees on, everyone has a card, alice bids 21,000 and bob wins at 30,000, and the
 * auction is closed. @returns the deal between the seller and bob.
 */
async function soldToBob(winning = 30_000): Promise<Deal> {
  await moneyOn();
  await Promise.all([giveCard(seller), giveCard(alice), giveCard(bob)]);
  await deposit(alice);
  await deposit(bob);
  await bid(alice, 21_000);
  await bid(bob, winning);
  await close();
  return dealOf();
}

/* ---------- cards ---------- */

describe('cards on file', () => {
  test('a card is added through the provider page and only its last digits are kept', async () => {
    const client = await signIn(h, alice);
    const page = await client.post('/api/payments/sandbox/tokenize', { number: '4242 4242 4242 4242', ...EXPIRY });
    expect(page.statusCode).toBe(200);
    const added = await client.post('/api/payments/methods', { setupToken: page.json().setupToken });
    expect(added.statusCode).toBe(201);
    expect(added.json().method).toMatchObject({ brand: 'Visa', last4: '4242', isDefault: true, ...EXPIRY });

    const second = await client.post('/api/payments/sandbox/tokenize', { number: OK_TOO, ...EXPIRY });
    await client.post('/api/payments/methods', { setupToken: second.json().setupToken });

    const billing = await client.get('/api/payments');
    expect(billing.json().methods.map((m: { last4: string; isDefault: boolean }) => [m.last4, m.isDefault])).toEqual([
      ['4242', true],
      ['4444', false],
    ]);
    // Neither the number nor the provider's token is ever sent back.
    const [stored] = await database.db.select().from(paymentMethods).where(eq(paymentMethods.userId, alice.id));
    for (const response of [added.body, JSON.stringify(billing.json().methods)]) {
      expect(response).not.toContain(stored!.token);
      expect(response).not.toContain('424242424242');
    }
    expect(billing.json().provider).toBe('sandbox');
    expect(billing.json().testCards.map((c: { number: string }) => c.number)).toContain(OK);
  });

  test('a number that is not a test card, an expired card and a made-up token are refused', async () => {
    const client = await signIn(h, alice);
    const real = await client.post('/api/payments/sandbox/tokenize', { number: '4111111111111111', ...EXPIRY });
    expect(real.statusCode).toBe(400);
    expect(real.json().code).toBe('INVALID_CARD');
    const expired = await client.post('/api/payments/sandbox/tokenize', { number: OK, expMonth: 1, expYear: 2020 });
    expect(expired.statusCode).toBe(400);
    const forged = await client.post('/api/payments/methods', { setupToken: 'sbx_setup_forged.token' });
    expect(forged.statusCode).toBe(400);
    expect(forged.json().code).toBe('INVALID_SETUP_TOKEN');
    expect(await database.db.select().from(paymentMethods)).toHaveLength(0);
    expect((await h.client().get('/api/payments')).statusCode).toBe(401);
  });

  test('a card belongs to its owner', async () => {
    const card = await giveCard(alice);
    const stranger = await signIn(h, bob);
    expect((await stranger.post(`/api/payments/methods/${card.id}/default`)).statusCode).toBe(404);
    expect((await stranger.delete(`/api/payments/methods/${card.id}`)).statusCode).toBe(404);
    expect((await stranger.get('/api/payments')).json().methods).toEqual([]);
  });

  test('choosing another card, and removing one', async () => {
    const first = await giveCard(alice);
    const second = await giveCard(alice, OK_TOO, false);
    const client = await signIn(h, alice);

    const switched = await client.post(`/api/payments/methods/${second.id}/default`);
    expect(switched.json().methods.map((m: { isDefault: boolean }) => m.isDefault)).toEqual([false, true]);

    // Removing the default card hands the role to the one that is left.
    const removed = await client.delete(`/api/payments/methods/${second.id}`);
    expect(removed.json().methods).toEqual([expect.objectContaining({ id: first.id, isDefault: true })]);
    expect((await client.delete(`/api/payments/methods/${second.id}`)).statusCode).toBe(404);
    expect((await client.delete(`/api/payments/methods/${first.id}`)).json().methods).toEqual([]);
  });

  test('a card that is securing something cannot be removed', async () => {
    await moneyOn();
    const card = await giveCard(alice);
    await deposit(alice);
    const client = await signIn(h, alice);

    const refused = await client.delete(`/api/payments/methods/${card.id}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('CARD_IN_USE');
    // Not even with another card on file: the deposit is on this one.
    await giveCard(alice, OK_TOO, false);
    expect((await client.delete(`/api/payments/methods/${card.id}`)).statusCode).toBe(409);

    // A seller with a running auction keeps at least one card.
    const sellerCard = await giveCard(seller);
    const sellerClient = await signIn(h, seller);
    expect((await sellerClient.delete(`/api/payments/methods/${sellerCard.id}`)).statusCode).toBe(409);
    const spare = await giveCard(seller, OK_TOO, false);
    expect((await sellerClient.delete(`/api/payments/methods/${sellerCard.id}`)).statusCode).toBe(200);
    expect((await sellerClient.delete(`/api/payments/methods/${spare.id}`)).statusCode).toBe(409);
  });

  test('at most five cards', async () => {
    const client = await signIn(h, alice);
    for (let i = 0; i < 5; i += 1) await giveCard(alice, OK, i === 0);
    const page = await client.post('/api/payments/sandbox/tokenize', { number: OK, ...EXPIRY });
    const sixth = await client.post('/api/payments/methods', { setupToken: page.json().setupToken });
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json().code).toBe('TOO_MANY_CARDS');
  });

  test('without a payment provider there is no card page and nothing can be added', async () => {
    const bare = await createHarness(database.db, { payments: null });
    try {
      const client = await signIn(bare, alice);
      expect((await client.post('/api/payments/sandbox/tokenize', { number: OK, ...EXPIRY })).statusCode).toBe(404);
      const added = await client.post('/api/payments/methods', {
        setupToken: sandbox.tokenize({ number: OK, ...EXPIRY }),
      });
      expect(added.statusCode).toBe(503);
      expect(added.json().code).toBe('PAYMENTS_UNAVAILABLE');
      expect((await client.get('/api/payments')).json()).toMatchObject({ provider: null, testCards: [] });
    } finally {
      await bare.app.close();
    }
  });
});

/* ---------- deposits ---------- */

describe('the deposit before bidding', () => {
  test('with fees switched off nobody needs one', async () => {
    expect((await loadMoneySettings(database.db)).enabled).toBe(false);
    await bid(alice, 21_000);
    const client = await signIn(h, bob);
    const refused = await client.post(`/api/auctions/${auction.id}/deposit`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('DEPOSIT_NOT_REQUIRED');
    expect((await client.get(`/api/auctions/${auction.id}`)).json().deposit).toMatchObject({
      required: false,
      amount: 0,
      held: false,
    });
    // And nothing stops a listing either.
    const other = await makeCar(database.db, seller);
    const listed = await (await signIn(h, seller)).post('/api/auctions', { carId: other.id, startPrice: 5000 });
    expect(listed.statusCode).toBe(201);
  });

  test('a bid without a deposit is refused and says how much the deposit is', async () => {
    await moneyOn();
    const client = await signIn(h, alice);
    const refused = await client.post('/api/bids', { auctionId: auction.id, amount: 21_000 });
    expect(refused.statusCode).toBe(402);
    expect(refused.json()).toMatchObject({ code: 'DEPOSIT_REQUIRED', deposit: 500 });
    expect((await getAuction(database.db, auction.id)).bidsCount).toBe(0);
    // The refused attempt is on the record like any other.
    const [attempt] = await database.db.select().from(bidEvents).where(eq(bidEvents.userId, alice.id));
    expect(attempt).toMatchObject({ outcome: 'rejected', reason: 'DEPOSIT_REQUIRED' });

    expect((await client.get(`/api/auctions/${auction.id}`)).json().deposit).toMatchObject({
      required: true,
      amount: 500,
      held: false,
    });
  });

  test('card, deposit, bid', async () => {
    await moneyOn();
    const client = await signIn(h, alice);
    const noCard = await client.post(`/api/auctions/${auction.id}/deposit`);
    expect(noCard.statusCode).toBe(402);
    expect(noCard.json().code).toBe('PAYMENT_METHOD_REQUIRED');

    await giveCard(alice);
    const placed = await client.post(`/api/auctions/${auction.id}/deposit`);
    expect(placed.statusCode).toBe(201);
    expect(placed.json().deposit).toEqual({ required: true, amount: 500, held: true, hasCard: true });
    expect(calls('hold')).toEqual([expect.objectContaining({ amountAgorot: 50_000, ok: true })]);

    const accepted = await client.post('/api/bids', { auctionId: auction.id, amount: 21_000 });
    expect(accepted.statusCode).toBe(201);
    expect((await client.get(`/api/auctions/${auction.id}`)).json().deposit.held).toBe(true);
    // Someone else's deposit is not this visitor's, on the page or at the bid.
    await giveCard(bob);
    const other = await placeBid(database.db, { auctionId: auction.id, userId: bob.id, amount: 30_000 });
    expect(other).toMatchObject({ ok: false, code: 'DEPOSIT_REQUIRED' });
    expect((await (await signIn(h, bob)).get(`/api/auctions/${auction.id}`)).json().deposit.held).toBe(false);
  });

  test('asking twice blocks the card once', async () => {
    await moneyOn();
    await giveCard(alice);
    const client = await signIn(h, alice);
    const answers = await Promise.all([
      client.post(`/api/auctions/${auction.id}/deposit`),
      client.post(`/api/auctions/${auction.id}/deposit`),
      client.post(`/api/auctions/${auction.id}/deposit`),
    ]);
    expect(answers.filter((res) => res.statusCode === 201).length).toBeGreaterThanOrEqual(1);
    expect(answers.every((res) => [201, 409].includes(res.statusCode))).toBe(true);
    expect((await client.post(`/api/auctions/${auction.id}/deposit`)).statusCode).toBe(201);
    expect(calls('hold')).toHaveLength(1);
    const rows = await database.db.select().from(depositHolds).where(eq(depositHolds.userId, alice.id));
    expect(rows.map((row) => row.status)).toEqual(['held']);
  });

  test('the amount follows the price the car has reached', async () => {
    await moneyOn();
    await giveCard(alice);
    await giveCard(bob);
    await deposit(alice);
    await bid(alice, 60_000);
    // Bob joins at 60,000, which is the next tier.
    expect((await deposit(bob)).amountAgorot).toBe(250_000);
    expect((await holdOf(alice))!.amountAgorot).toBe(50_000);
  });

  test('a card that refuses leaves no deposit, and another card can be tried', async () => {
    await moneyOn();
    const bad = await giveCard(alice, DECLINES);
    const client = await signIn(h, alice);
    const refused = await client.post(`/api/auctions/${auction.id}/deposit`);
    expect(refused.statusCode).toBe(402);
    expect(refused.json().code).toBe('CARD_DECLINED');
    expect(await holdOf(alice)).toMatchObject({ status: 'failed', failureReason: 'The card was declined' });
    expect((await client.post('/api/bids', { auctionId: auction.id, amount: 21_000 })).statusCode).toBe(402);

    const good = await giveCard(alice, OK, false);
    await client.post(`/api/payments/methods/${good.id}/default`);
    expect((await client.post(`/api/auctions/${auction.id}/deposit`)).statusCode).toBe(201);
    expect(await holdOf(alice)).toMatchObject({ status: 'held', paymentMethodId: good.id });
    expect((await client.delete(`/api/payments/methods/${bad.id}`)).statusCode).toBe(200);
  });

  test('an unreachable provider is a temporary failure, not a refusal', async () => {
    await moneyOn();
    await giveCard(alice);
    sandbox.outage = true;
    const res = await (await signIn(h, alice)).post(`/api/auctions/${auction.id}/deposit`);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('PAYMENTS_UNAVAILABLE');
    expect((await holdOf(alice))!.status).toBe('failed');
  });

  test('nobody puts down a deposit for an auction they could not bid on', async () => {
    await moneyOn();
    await Promise.all([giveCard(seller), giveCard(alice), giveCard(admin)]);
    const clients = new Map<string, Awaited<ReturnType<typeof signIn>>>();
    for (const user of [seller, alice, admin]) clients.set(user.id, await signIn(h, user));
    const post = (user: User, id = auction.id) => clients.get(user.id)!.post(`/api/auctions/${id}/deposit`);

    expect((await post(seller)).json().code).toBe('SELLER_CANNOT_BID');
    expect((await post(admin)).json().code).toBe('ADMIN_CANNOT_BID');
    expect((await post(alice, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await h.client().post(`/api/auctions/${auction.id}/deposit`)).statusCode).toBe(401);

    await database.db.update(users).set({ status: 'LIMITED' }).where(eq(users.id, alice.id));
    expect((await post(alice)).json().code).toBe('ACCOUNT_RESTRICTED');
    await database.db.update(users).set({ status: 'ACTIVE', isPhoneVerified: false }).where(eq(users.id, alice.id));
    expect((await post(alice)).json().code).toBe('ACCOUNT_NOT_VERIFIED');
    await database.db.update(users).set({ isPhoneVerified: true }).where(eq(users.id, alice.id));

    await database.db.update(auctions).set({ isSuspended: true }).where(eq(auctions.id, auction.id));
    expect((await post(alice)).json().code).toBe('AUCTION_NOT_AVAILABLE');
    await database.db.update(auctions).set({ isSuspended: false }).where(eq(auctions.id, auction.id));
    await close();
    expect((await post(alice)).json().code).toBe('AUCTION_NOT_AVAILABLE');
    expect(calls('hold')).toHaveLength(0);
  });

  test('buying outright needs the deposit too', async () => {
    await moneyOn();
    const quick = await makeAuction(database.db, await makeCar(database.db, seller), {
      startPrice: 20_000,
      buyNowPrice: 40_000,
    });
    await giveCard(alice);
    const client = await signIn(h, alice);
    const refused = await client.post(`/api/auctions/${quick.id}/buy-now`);
    expect(refused.statusCode).toBe(402);
    expect(refused.json()).toMatchObject({ code: 'DEPOSIT_REQUIRED', deposit: 500 });
    await client.post(`/api/auctions/${quick.id}/deposit`);
    expect((await client.post(`/api/auctions/${quick.id}/buy-now`)).statusCode).toBe(201);
    expect(await dealOf(quick)).toMatchObject({ state: 'pending', buyerUserId: alice.id, priceAgorot: 4_000_000 });
  });

  test('a seller needs a card on file to list', async () => {
    await moneyOn();
    const other = await makeCar(database.db, seller);
    const client = await signIn(h, seller);
    const refused = await client.post('/api/auctions', { carId: other.id, startPrice: 5000 });
    expect(refused.statusCode).toBe(402);
    expect(refused.json().code).toBe('PAYMENT_METHOD_REQUIRED');
    await giveCard(seller);
    expect((await client.post('/api/auctions', { carId: other.id, startPrice: 5000 })).statusCode).toBe(201);
  });
});

describe('letting deposits go', () => {
  test('when the auction ends the winner’s stays and everyone else’s is released', async () => {
    await soldToBob();
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(1);
    expect((await holdOf(alice))!.status).toBe('released');
    expect((await holdOf(bob))!.status).toBe('held');
    expect(calls('release')).toEqual([expect.objectContaining({ reference: (await holdOf(alice))!.id, ok: true })]);
    // Nothing more to do on the next run.
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(0);
    expect(calls('release')).toHaveLength(1);
  });

  test('not while the auction is running, and all of them when it is cancelled', async () => {
    await moneyOn();
    await Promise.all([giveCard(alice), giveCard(bob)]);
    await deposit(alice);
    await deposit(bob);
    await bid(alice, 21_000);
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(0);

    const cancelled = await (await signIn(h, admin)).post(`/api/admin/auctions/${auction.id}/cancel`);
    expect(cancelled.statusCode).toBe(200);
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(2);
    expect([(await holdOf(alice))!.status, (await holdOf(bob))!.status]).toEqual(['released', 'released']);
  });

  test('an outage changes nothing; the next run releases', async () => {
    await soldToBob();
    sandbox.outage = true;
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(0);
    expect((await holdOf(alice))!.status).toBe('held');
    sandbox.outage = false;
    expect(await releaseFinishedHolds(database.db, sandbox)).toBe(1);
  });

  test('a deposit request that was never answered is given up', async () => {
    await moneyOn();
    const card = await giveCard(alice);
    await database.db
      .insert(depositHolds)
      .values({ auctionId: auction.id, userId: alice.id, paymentMethodId: card.id, amountAgorot: 50_000 });
    await releaseFinishedHolds(database.db, sandbox);
    expect((await holdOf(alice))!.status).toBe('pending');

    await releaseFinishedHolds(database.db, sandbox, new Date(Date.now() + ABANDONED_HOLD_MS + 1000));
    expect(await holdOf(alice)).toMatchObject({ status: 'failed' });
    // The provider was told to let go, in case it had blocked the amount after all.
    expect(calls('release')).toHaveLength(1);
    // And the bidder can ask again.
    expect((await deposit(alice)).status).toBe('held');
  });
});

/* ---------- the deal ---------- */

describe('the deal after an auction', () => {
  test('a sold auction opens one, with the winner’s deposit behind it', async () => {
    const deal = await soldToBob();
    const settings = await loadMoneySettings(database.db);
    expect(deal).toMatchObject({
      state: 'pending',
      sellerUserId: seller.id,
      buyerUserId: bob.id,
      priceAgorot: 3_000_000,
      secondChance: false,
      depositHoldId: (await holdOf(bob))!.id,
      buyerConfirmedAt: null,
      sellerConfirmedAt: null,
    });
    const days = (deal.deadlineAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(settings.dealDeadlineDays - 0.01);
    expect(days).toBeLessThanOrEqual(settings.dealDeadlineDays);
    const events = await database.db.select().from(outbox).where(eq(outbox.topic, 'deal.updated'));
    expect(events.map((event) => event.payload)).toMatchObject([
      { dealId: deal.id, auctionId: auction.id, state: 'pending', buyerUserId: bob.id, sellerUserId: seller.id },
    ]);
  });

  test('an auction that ends unsold opens none', async () => {
    await close();
    expect(await database.db.select().from(deals)).toHaveLength(0);
    const reserved = await makeAuction(database.db, await makeCar(database.db, seller), { reservePrice: 9000 });
    await bid(alice, 2000, reserved);
    await close(reserved);
    expect(await database.db.select().from(deals)).toHaveLength(0);
  });

  test('each side sees the other’s contact details; nobody else sees the deal', async () => {
    const deal = await soldToBob();
    const [buyer, owner, stranger, staff] = await Promise.all([
      signIn(h, bob),
      signIn(h, seller),
      signIn(h, alice),
      signIn(h, admin),
    ]);

    const asBuyer = (await buyer.get(`/api/deals/${deal.id}`)).json().deal;
    expect(asBuyer).toMatchObject({
      role: 'buyer',
      state: 'pending',
      price: 30_000,
      seller: { id: seller.id, name: seller.name, email: seller.email },
      costs: { commission: 450, cancellation: 1000, deposit: 1000 },
      deposit: { amount: 500, status: 'held' },
      can: { confirm: true, cancel: true, report: true, accept: false, decline: false },
    });
    expect(asBuyer.buyer).toBeUndefined();

    const asSeller = (await owner.get(`/api/deals/${deal.id}`)).json().deal;
    expect(asSeller).toMatchObject({
      role: 'seller',
      buyer: { id: bob.id, name: bob.name, email: bob.email },
      costs: { commission: 300 },
      // The buyer's deposit is the buyer's business.
      deposit: null,
    });
    expect(asSeller.seller).toBeUndefined();

    expect((await stranger.get(`/api/deals/${deal.id}`)).statusCode).toBe(404);
    expect((await h.client().get(`/api/deals/${deal.id}`)).statusCode).toBe(401);
    for (const action of ['confirm', 'cancel', 'accept', 'decline']) {
      expect((await stranger.post(`/api/deals/${deal.id}/${action}`)).statusCode).toBe(404);
    }
    expect((await staff.get(`/api/deals/${deal.id}`)).json().deal).toMatchObject({
      role: 'admin',
      buyer: { email: bob.email },
      seller: { email: seller.email },
    });

    expect((await buyer.get('/api/deals')).json().items.map((item: { id: string }) => item.id)).toEqual([deal.id]);
    expect((await owner.get('/api/deals')).json().total).toBe(1);
    expect((await stranger.get('/api/deals')).json().total).toBe(0);
    // The auction page and the activity lists lead to it.
    expect((await buyer.get(`/api/auctions/${auction.id}`)).json().deal).toEqual({ id: deal.id, state: 'pending' });
    expect((await stranger.get(`/api/auctions/${auction.id}`)).json().deal).toBeNull();
    expect((await buyer.get('/api/me/purchases')).json().items[0].deal).toEqual({ id: deal.id, state: 'pending' });
    expect((await owner.get('/api/me/sales')).json().items[0].deal).toEqual({ id: deal.id, state: 'pending' });
    const won = (await buyer.get('/api/me/notifications')).json().items.find((i: { type: string }) => i.type === 'won');
    expect(won.dealId).toBe(deal.id);
  });

  test('both sides confirm: the car is sold and both commissions are collected', async () => {
    const deal = await soldToBob();
    const buyer = await signIn(h, bob);
    const owner = await signIn(h, seller);

    const first = (await buyer.post(`/api/deals/${deal.id}/confirm`)).json().deal;
    expect(first).toMatchObject({ state: 'pending', buyerConfirmed: true, sellerConfirmed: false, youConfirmed: true });
    expect(first.can).toMatchObject({ confirm: false, cancel: false, report: true });
    // Saying it again changes nothing, and having said it there is no backing out.
    expect((await buyer.post(`/api/deals/${deal.id}/confirm`)).json().deal.state).toBe('pending');
    const backOut = await buyer.post(`/api/deals/${deal.id}/cancel`);
    expect(backOut.statusCode).toBe(409);
    expect(backOut.json().code).toBe('ALREADY_CONFIRMED');
    expect(await database.db.select().from(fees)).toHaveLength(0);

    const done = (await owner.post(`/api/deals/${deal.id}/confirm`)).json().deal;
    expect(done).toMatchObject({ state: 'completed', outcome: 'confirmed' });
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'sold', dealStatus: 'completed' });
    expect((await database.db.select().from(cars).where(eq(cars.id, car.id)))[0]!.status).toBe('sold');

    await settle();
    // 1.5% of 30,000 from the buyer's deposit of 500; the rest of the deposit goes back.
    expect(await feesOf(bob)).toEqual([
      expect.objectContaining({
        kind: 'buyer_commission',
        amountAgorot: 45_000,
        status: 'paid',
        collectedAgorot: 45_000,
      }),
    ]);
    expect(await holdOf(bob)).toMatchObject({ status: 'captured', capturedAgorot: 45_000 });
    expect(calls('capture')).toEqual([expect.objectContaining({ amountAgorot: 45_000, ok: true })]);
    // 1% from the seller's card.
    expect(await feesOf(seller)).toEqual([
      expect.objectContaining({ kind: 'seller_commission', amountAgorot: 30_000, status: 'paid' }),
    ]);
    expect(calls('charge')).toEqual([expect.objectContaining({ amountAgorot: 30_000, ok: true })]);

    const receipts = await database.db.select().from(invoices).orderBy(invoices.number);
    expect(receipts.map((r) => [r.number, r.userId, r.netAgorot, r.vatAgorot, r.totalAgorot, r.vatBps])).toEqual([
      [1, bob.id, 38_136, 6_864, 45_000, 1_800],
      [2, seller.id, 25_424, 4_576, 30_000, 1_800],
    ]);

    // Collecting again takes nothing more.
    await settle();
    expect(calls('capture')).toHaveLength(1);
    expect(calls('charge')).toHaveLength(1);
    expect(await database.db.select().from(invoices)).toHaveLength(2);

    const billing = (await buyer.get('/api/payments')).json();
    expect(billing.fees).toEqual([expect.objectContaining({ kind: 'buyer_commission', amount: 450, status: 'paid' })]);
    expect(billing.invoices).toEqual([
      expect.objectContaining({ number: 1, total: 450, vat: 68.64, description: 'Buyer commission' }),
    ]);
    // A finished deal can no longer be touched.
    for (const action of ['cancel', 'report']) {
      expect((await owner.post(`/api/deals/${deal.id}/${action}`, { reason: 'changed my mind' })).statusCode).toBe(409);
    }
  });

  test('a commission larger than the deposit takes the deposit and charges the card for the rest', async () => {
    const deal = await soldToBob(250_000);
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    // 1.5% of 250,000 is 3,750, capped at 3,000; the deposit was 500.
    expect(await feesOf(bob)).toEqual([expect.objectContaining({ amountAgorot: 300_000, status: 'paid' })]);
    expect(await holdOf(bob)).toMatchObject({ status: 'captured', capturedAgorot: 50_000 });
    expect(calls('capture')).toEqual([expect.objectContaining({ amountAgorot: 50_000 })]);
    expect(
      calls('charge')
        .map((call) => call.amountAgorot)
        .sort()
    ).toEqual([200_000, 250_000]);
  });

  test('both confirming at the same moment completes it once', async () => {
    const deal = await soldToBob();
    await Promise.all([
      confirmDeal(database.db, deal.id, bob.id),
      confirmDeal(database.db, deal.id, seller.id),
      confirmDeal(database.db, deal.id, bob.id),
      confirmDeal(database.db, deal.id, seller.id),
    ]);
    expect((await dealOf()).state).toBe('completed');
    expect(await database.db.select().from(fees)).toHaveLength(2);
    await Promise.all([settle(), settle(), settle()]);
    // Three collectors at once take each fee once: one capture, one charge.
    expect(calls('capture').filter((call) => call.ok)).toHaveLength(1);
    expect(calls('charge').filter((call) => call.ok)).toHaveLength(1);
    expect(await database.db.select().from(invoices)).toHaveLength(2);
  });

  test('a commission set to nothing is not charged and stops nothing', async () => {
    await moneyOn({ sellerCommission: { rateBps: 0, min: 0, max: 0 } });
    await Promise.all([giveCard(seller), giveCard(bob)]);
    await deposit(bob);
    await bid(bob, 30_000);
    await close();
    const deal = await dealOf();
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    expect((await dealOf()).state).toBe('completed');
    expect((await database.db.select().from(fees)).map((fee) => [fee.kind, fee.status])).toEqual([
      ['buyer_commission', 'paid'],
    ]);
    // The seller's page shows the commission as zero.
    const shown = (await (await signIn(h, seller)).get(`/api/deals/${deal.id}`)).json().deal;
    expect(shown.costs.commission).toBe(0);
  });

  test('with fees switched off a deal still opens and completes, and nothing is charged', async () => {
    await bid(alice, 21_000);
    await close();
    const deal = await dealOf();
    expect(deal).toMatchObject({ state: 'pending', depositHoldId: null });
    const shown = (await (await signIn(h, alice)).get(`/api/deals/${deal.id}`)).json().deal;
    expect(shown.costs).toEqual({ commission: 0, cancellation: 0, deposit: 0 });
    await confirmDeal(database.db, deal.id, alice.id);
    await confirmDeal(database.db, deal.id, seller.id);
    expect((await dealOf()).state).toBe('completed');
    await cancelDealQuietly(deal.id, seller.id);
    await settle();
    expect(await database.db.select().from(fees)).toHaveLength(0);
    expect(sandbox.calls).toHaveLength(0);
  });

  test('switching fees on later does not charge a sale made while the site was free', async () => {
    await bid(alice, 21_000);
    await close();
    const deal = await dealOf();
    expect(deal.terms).toMatchObject({ enabled: false });

    await moneyOn();
    const shown = (await (await signIn(h, alice)).get(`/api/deals/${deal.id}`)).json().deal;
    expect(shown.costs).toEqual({ commission: 0, cancellation: 0, deposit: 0 });
    await confirmDeal(database.db, deal.id, alice.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    expect((await dealOf()).state).toBe('completed');
    expect(await database.db.select().from(fees)).toHaveLength(0);
  });

  test('a rate raised after the sale does not raise what that sale costs', async () => {
    const deal = await soldToBob();
    expect(deal.terms).toMatchObject({ enabled: true, buyerCommission: DEFAULT_MONEY_SETTINGS.buyerCommission });

    // Ten times the commission, decided after the hammer.
    const raised = { ...DEFAULT_MONEY_SETTINGS.buyerCommission, rateBps: 1500, max: 100_000 };
    await moneyOn({ buyerCommission: raised, sellerCommission: raised });
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    // Still 1.5% of 30,000, the rate bob bid under.
    expect(await feesOf(bob)).toEqual([expect.objectContaining({ kind: 'buyer_commission', amountAgorot: 45_000 })]);
  });

  test('switching fees off stops charging, whatever a deal recorded', async () => {
    const deal = await soldToBob();
    await saveMoneySettings(database.db, { ...DEFAULT_MONEY_SETTINGS, enabled: false }, null);
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    expect(await database.db.select().from(fees)).toHaveLength(0);
  });
});

/** A cancel that is expected to be refused. */
async function cancelDealQuietly(dealId: string, userId: string) {
  await expect(cancelDeal(database.db, dealId, userId)).rejects.toMatchObject({ statusCode: 409 });
}

describe('backing out', () => {
  test('the buyer loses the deposit, gets a strike, and the next bidder is offered the car', async () => {
    const deal = await soldToBob();
    const cancelled = (await (await signIn(h, bob)).post(`/api/deals/${deal.id}/cancel`)).json().deal;
    expect(cancelled).toMatchObject({ state: 'cancelled', outcome: 'buyer_cancelled' });
    expect(cancelled.can).toEqual({ confirm: false, cancel: false, report: false, accept: false, decline: false });
    // The seller's details are no longer shown to someone who walked away.
    expect(cancelled.seller).toEqual({ id: seller.id, name: seller.name });

    await settle();
    expect(await feesOf(bob)).toEqual([
      expect.objectContaining({ kind: 'buyer_cancellation', amountAgorot: 50_000, status: 'paid' }),
    ]);
    expect(await holdOf(bob)).toMatchObject({ status: 'captured', capturedAgorot: 50_000 });
    expect(await feesOf(seller)).toEqual([]);
    expect(await database.db.select().from(strikes)).toEqual([
      expect.objectContaining({ userId: bob.id, dealId: deal.id, reason: 'buyer_cancelled' }),
    ]);

    // Alice is offered the car at her own bid; the auction stays sold meanwhile.
    const offer = await dealOf(auction, 'offered');
    expect(offer).toMatchObject({
      buyerUserId: alice.id,
      priceAgorot: 2_100_000,
      secondChance: true,
      depositHoldId: null,
    });
    const hours = (offer.deadlineAt.getTime() - Date.now()) / (60 * 60 * 1000);
    expect(hours).toBeGreaterThan(47.9);
    expect(hours).toBeLessThanOrEqual(48);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'sold', dealStatus: 'pending' });

    const next = await signIn(h, alice);
    const owner = await signIn(h, seller);
    const shown = (await next.get(`/api/deals/${offer.id}`)).json().deal;
    expect(shown).toMatchObject({ state: 'offered', price: 21_000, secondChance: true });
    expect(shown.can).toMatchObject({ accept: true, decline: true, confirm: false, cancel: false });
    // An offer shares no contact details, and the seller does not see it until it is taken.
    expect(shown.seller).toEqual({ id: seller.id, name: seller.name });
    expect((await owner.get('/api/deals')).json().items.map((i: { id: string }) => i.id)).toEqual([deal.id]);
    expect((await owner.get(`/api/auctions/${auction.id}`)).json().deal).toEqual({ id: deal.id, state: 'cancelled' });
    const offered = (await next.get('/api/me/notifications'))
      .json()
      .items.find((i: { type: string }) => i.type === 'dealOffer');
    expect(offered).toMatchObject({ dealId: offer.id, amount: 21_000 });

    // Taking it blocks a new deposit, at the tier of her price.
    const accepted = (await next.post(`/api/deals/${offer.id}/accept`)).json().deal;
    expect(accepted).toMatchObject({ state: 'pending', seller: { email: seller.email } });
    expect(accepted.deposit).toMatchObject({ amount: 1000, status: 'held' });
    expect(await getAuction(database.db, auction.id)).toMatchObject({
      status: 'sold',
      winnerUserId: alice.id,
      currentPriceAgorot: 2_100_000,
      dealStatus: 'pending',
    });
    expect((await owner.get('/api/deals')).json().total).toBe(2);
    expect((await next.post(`/api/deals/${offer.id}/accept`)).statusCode).toBe(409);

    await confirmDeal(database.db, offer.id, alice.id);
    await confirmDeal(database.db, offer.id, seller.id);
    await settle();
    // 1.5% of 21,000.
    expect(await feesOf(alice)).toEqual([expect.objectContaining({ amountAgorot: 31_500, status: 'paid' })]);
    expect((await feesOf(seller)).map((fee) => [fee.kind, fee.amountAgorot, fee.status])).toEqual([
      ['seller_commission', 21_000, 'paid'],
    ]);
  });

  test('declining the offer ends the auction unsold and the car can be listed again', async () => {
    const deal = await soldToBob();
    await cancelDeal(database.db, deal.id, bob.id);
    const offer = await dealOf(auction, 'offered');
    await settle();
    const before = sandbox.calls.length;

    const declined = (await (await signIn(h, alice)).post(`/api/deals/${offer.id}/decline`)).json().deal;
    expect(declined).toMatchObject({ state: 'declined', outcome: 'offer_declined' });
    expect(await getAuction(database.db, auction.id)).toMatchObject({
      status: 'ended',
      winnerUserId: null,
      winnerBidId: null,
      dealStatus: 'failed',
    });
    // Declining costs nothing.
    await settle();
    expect(sandbox.calls).toHaveLength(before);
    expect(await feesOf(alice)).toEqual([]);
    expect(await database.db.select().from(strikes)).toHaveLength(1);
    expect((await (await signIn(h, bob)).get('/api/me/purchases')).json().total).toBe(0);

    const relisted = await (await signIn(h, seller)).post('/api/auctions', { carId: car.id, startPrice: 20_000 });
    expect(relisted.statusCode).toBe(201);
    // Nobody is offered the car a second time.
    expect(await database.db.select().from(deals)).toHaveLength(2);
    await expect(declineOffer(database.db, offer.id, bob.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  test('an offer nobody answers lapses', async () => {
    const deal = await soldToBob();
    await cancelDeal(database.db, deal.id, bob.id);
    const offer = await dealOf(auction, 'offered');
    expect(await runDealDeadlines(database.db)).toEqual({ completed: 0, lapsed: 0, offersLapsed: 0 });

    const later = new Date(offer.deadlineAt.getTime() + 1000);
    await expect(acceptOffer(database.db, sandbox, offer.id, alice, later)).rejects.toMatchObject({
      code: 'OFFER_CLOSED',
    });
    expect(await runDealDeadlines(database.db, later)).toEqual({ completed: 0, lapsed: 0, offersLapsed: 1 });
    expect(await dealOf()).toMatchObject({ state: 'declined', outcome: 'offer_expired' });
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'ended', dealStatus: 'failed' });
  });

  test('an offer accepted at the last moment is not closed as unanswered', async () => {
    const deal = await soldToBob();
    await cancelDeal(database.db, deal.id, bob.id);
    const offer = await dealOf(auction, 'offered');
    // The deadline job listed the offer as due, and before it got to it the bidder accepted.
    const lastMoment = new Date(offer.deadlineAt.getTime() - 1000);
    await acceptOffer(database.db, sandbox, offer.id, alice, lastMoment);
    const justAfter = new Date(offer.deadlineAt.getTime() + 1000);
    expect(await settleDealDeadline(database.db, offer.id, justAfter)).toBeNull();
    expect(await dealOf()).toMatchObject({ id: offer.id, state: 'pending', outcome: null });
    expect(await database.db.select().from(strikes)).toHaveLength(1);
    // A closed or reported deal is left alone as well, whatever the clock says.
    await reportDeal(database.db, offer.id, alice.id, 'The seller does not answer the phone.');
    const muchLater = new Date(offer.deadlineAt.getTime() + 365 * 24 * 60 * 60 * 1000);
    expect(await settleDealDeadline(database.db, offer.id, muchLater)).toBeNull();
    expect(await settleDealDeadline(database.db, deal.id, muchLater)).toBeNull();
    expect((await dealOf()).state).toBe('disputed');
  });

  test('accepting needs a card that takes the deposit', async () => {
    const deal = await soldToBob();
    await cancelDeal(database.db, deal.id, bob.id);
    await settle();
    const offer = await dealOf(auction, 'offered');
    await database.db.delete(depositHolds).where(eq(depositHolds.userId, alice.id));
    await database.db.delete(paymentMethods).where(eq(paymentMethods.userId, alice.id));
    const client = await signIn(h, alice);

    expect((await client.post(`/api/deals/${offer.id}/accept`)).json().code).toBe('PAYMENT_METHOD_REQUIRED');
    await giveCard(alice, DECLINES);
    const refused = await client.post(`/api/deals/${offer.id}/accept`);
    expect(refused.statusCode).toBe(402);
    expect((await dealOf(auction, 'offered')).id).toBe(offer.id);
    expect((await getAuction(database.db, auction.id)).winnerUserId).toBe(bob.id);
  });

  test('there is no offer below the reserve, after a buy-now, or with nobody else bidding', async () => {
    await moneyOn();
    await Promise.all([giveCard(seller), giveCard(alice), giveCard(bob)]);

    // Below the reserve.
    const reserved = await makeAuction(database.db, await makeCar(database.db, seller), {
      startPrice: 20_000,
      reservePrice: 25_000,
    });
    await deposit(alice, reserved);
    await deposit(bob, reserved);
    await bid(alice, 21_000, reserved);
    await bid(bob, 30_000, reserved);
    await close(reserved);
    await cancelDeal(database.db, (await dealOf(reserved)).id, bob.id);
    expect((await dealOf(reserved)).state).toBe('cancelled');
    expect(await getAuction(database.db, reserved.id)).toMatchObject({ status: 'ended', dealStatus: 'failed' });

    // Bought outright over the head of a bidder.
    const quick = await makeAuction(database.db, await makeCar(database.db, seller), {
      startPrice: 20_000,
      buyNowPrice: 60_000,
    });
    await deposit(alice, quick);
    await deposit(bob, quick);
    await bid(alice, 21_000, quick);
    const bought = await buyNow(database.db, { auctionId: quick.id, userId: bob.id });
    expect(bought.ok).toBe(true);
    await cancelDeal(database.db, (await dealOf(quick)).id, bob.id);
    expect(await database.db.select().from(deals).where(eq(deals.auctionId, quick.id))).toHaveLength(1);

    // A single bidder.
    await deposit(alice);
    await bid(alice, 21_000);
    await close();
    await cancelDeal(database.db, (await dealOf()).id, alice.id);
    expect(await database.db.select().from(deals).where(eq(deals.auctionId, auction.id))).toHaveLength(1);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'ended', winnerUserId: null });
  });

  test('a held or removed account is passed over for the offer', async () => {
    await moneyOn();
    const carol = await makeAccount(database.db);
    await Promise.all([giveCard(seller), giveCard(alice), giveCard(bob), giveCard(carol)]);
    for (const user of [carol, alice, bob]) await deposit(user);
    await bid(carol, 21_000);
    await bid(alice, 22_000);
    await bid(bob, 30_000);
    await close();
    await database.db.update(users).set({ status: 'UNDER_REVIEW' }).where(eq(users.id, alice.id));
    await cancelDeal(database.db, (await dealOf()).id, bob.id);
    expect(await dealOf(auction, 'offered')).toMatchObject({ buyerUserId: carol.id, priceAgorot: 2_100_000 });
  });

  test('the seller backing out pays a fee and the buyer gets the whole deposit back', async () => {
    const deal = await soldToBob();
    const cancelled = (await (await signIn(h, seller)).post(`/api/deals/${deal.id}/cancel`)).json().deal;
    expect(cancelled).toMatchObject({ state: 'cancelled', outcome: 'seller_cancelled' });
    await settle();

    // The deposit tier of a 30,000 car, on the seller's card.
    expect(await feesOf(seller)).toEqual([
      expect.objectContaining({ kind: 'seller_cancellation', amountAgorot: 100_000, status: 'paid' }),
    ]);
    expect(await feesOf(bob)).toEqual([]);
    expect(await holdOf(bob)).toMatchObject({ status: 'released', capturedAgorot: 0 });
    expect(calls('capture')).toHaveLength(0);
    expect(await database.db.select().from(strikes)).toEqual([
      expect.objectContaining({ userId: seller.id, reason: 'seller_cancelled' }),
    ]);
    // The seller's own doing: nobody is offered the car.
    expect(await database.db.select().from(deals)).toHaveLength(1);
    expect(await getAuction(database.db, auction.id)).toMatchObject({ status: 'ended', dealStatus: 'failed' });
    const told = await database.db.select().from(outbox).where(eq(outbox.topic, 'auction.closed'));
    expect(told.at(-1)!.payload).toMatchObject({ auctionId: auction.id, status: 'ended', winnerUserId: null });
  });

  test('ten cancellations at once cost one fee, one strike and make one offer', async () => {
    const deal = await soldToBob();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => cancelDeal(database.db, deal.id, bob.id))
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await feesOf(bob)).toHaveLength(1);
    expect(await database.db.select().from(strikes)).toHaveLength(1);
    expect(await database.db.select().from(deals)).toHaveLength(2);
  });

  test('a confirmation and a cancellation at once leave one consistent outcome', async () => {
    const deal = await soldToBob();
    await Promise.allSettled([confirmDeal(database.db, deal.id, bob.id), cancelDeal(database.db, deal.id, seller.id)]);
    // The buyer saying "done" does not stop the seller from backing out, whichever came first.
    expect(await dealOf(auction, 'cancelled')).toMatchObject({ id: deal.id, outcome: 'seller_cancelled' });
    expect(await database.db.select().from(strikes)).toEqual([expect.objectContaining({ userId: seller.id })]);
    expect((await feesOf(seller)).map((fee) => fee.kind)).toEqual(['seller_cancellation']);
  });
});

describe('fees that could not be collected', () => {
  test('a refused card leaves the fee unpaid, which stops listing and bidding until it is paid', async () => {
    await moneyOn();
    const bad = await giveCard(seller, NO_CHARGE);
    await Promise.all([giveCard(alice), giveCard(bob)]);
    await deposit(alice);
    await deposit(bob);
    await bid(alice, 21_000);
    await bid(bob, 30_000);
    await close();
    const deal = await dealOf();
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();

    const [owed] = await feesOf(seller);
    expect(owed).toMatchObject({ status: 'failed', lastError: 'The card has insufficient funds', attempts: 1 });
    expect(await database.db.select().from(invoices).where(eq(invoices.userId, seller.id))).toHaveLength(0);
    // The seller is told, once, rather than finding out at the next listing.
    const failures = await database.db.select().from(outbox).where(eq(outbox.topic, 'fee.failed'));
    expect(failures.map((event) => event.payload)).toEqual([{ feeId: owed!.id, userId: seller.id }]);
    // A refusal is not retried on its own.
    await settle(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect((await feesOf(seller))[0]!.attempts).toBe(1);
    expect(await database.db.select().from(outbox).where(eq(outbox.topic, 'fee.failed'))).toHaveLength(1);

    const client = await signIn(h, seller);
    expect((await client.get('/api/payments')).json()).toMatchObject({
      unpaid: 1,
      fees: [{ kind: 'seller_commission', status: 'failed', problem: 'The card has insufficient funds' }],
    });
    const other = await makeCar(database.db, seller);
    const listing = await client.post('/api/auctions', { carId: other.id, startPrice: 5000 });
    expect(listing.statusCode).toBe(403);
    expect(listing.json().code).toBe('OUTSTANDING_FEES');
    // The same goes for the seller as a bidder elsewhere.
    const elsewhere = await makeAuction(database.db, await makeCar(database.db, alice), { startPrice: 20_000 });
    expect((await client.post(`/api/auctions/${elsewhere.id}/deposit`)).json().code).toBe('OUTSTANDING_FEES');
    const refusedBid = await placeBid(database.db, { auctionId: elsewhere.id, userId: seller.id, amount: 21_000 });
    expect(refusedBid).toMatchObject({ ok: false, code: 'OUTSTANDING_FEES' });

    // It is the seller's to pay and nobody else's.
    expect((await (await signIn(h, alice)).post(`/api/payments/fees/${owed!.id}/pay`)).statusCode).toBe(404);
    expect((await feesOf(seller))[0]!.attempts).toBe(1);
    // Paying with the same card fails again; with another it goes through.
    const again = await client.post(`/api/payments/fees/${owed!.id}/pay`);
    expect(again.statusCode).toBe(402);
    expect((await client.post(`/api/payments/fees/${owed!.id}/pay`, undefined)).json().code).toBe('CARD_DECLINED');
    const good = await giveCard(seller, OK, false);
    await client.post(`/api/payments/methods/${good.id}/default`);
    const paid = await client.post(`/api/payments/fees/${owed!.id}/pay`);
    expect(paid.statusCode).toBe(200);
    expect(paid.json().fee).toMatchObject({ status: 'paid', amount: 300 });
    expect(await database.db.select().from(invoices).where(eq(invoices.userId, seller.id))).toHaveLength(1);
    expect((await client.post('/api/auctions', { carId: other.id, startPrice: 5000 })).statusCode).toBe(201);
    expect(bad.id).not.toBe(good.id);

    // A paid one is not paid twice.
    expect((await client.post(`/api/payments/fees/${owed!.id}/pay`)).statusCode).toBe(404);
  });

  test('an outage is retried later, with growing pauses, and charges once', async () => {
    const deal = await soldToBob();
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    sandbox.outage = true;
    const start = new Date();
    await settle(start);
    const waiting = await database.db.select().from(fees);
    expect(waiting.map((fee) => [fee.status, fee.attempts])).toEqual([
      ['pending', 1],
      ['pending', 1],
    ]);
    expect(waiting.every((fee) => fee.nextAttemptAt.getTime() === start.getTime() + 60_000)).toBe(true);
    // The deposit is kept while its fee is still to be collected, provider back or not.
    sandbox.outage = false;
    await releaseFinishedHolds(database.db, sandbox, start);
    expect((await holdOf(bob))!.status).toBe('held');
    expect((await holdOf(alice))!.status).toBe('released');
    sandbox.outage = true;

    // Not before its time.
    const collecting = () => calls('capture').length + calls('charge').length;
    const early = collecting();
    await settle(new Date(start.getTime() + 30_000));
    expect(collecting()).toBe(early);
    await settle(new Date(start.getTime() + 61_000));
    expect((await database.db.select().from(fees))[0]!.nextAttemptAt.getTime()).toBe(
      start.getTime() + 61_000 + 120_000
    );

    sandbox.outage = false;
    await settle(new Date(start.getTime() + 10 * 60_000));
    expect((await database.db.select().from(fees)).map((fee) => fee.status)).toEqual(['paid', 'paid']);
    expect(calls('capture').filter((call) => call.ok)).toHaveLength(1);
    expect(calls('charge').filter((call) => call.ok)).toHaveLength(1);
  });

  test('an outage that never ends leaves the fee unpaid in the end', async () => {
    const deal = await soldToBob();
    await cancelDeal(database.db, deal.id, seller.id);
    sandbox.outage = true;
    let at = Date.now();
    for (let i = 0; i < MAX_FEE_ATTEMPTS; i += 1) {
      at += 2 * 60 * 60_000;
      await collectDueFees(database.db, sandbox, new Date(at));
    }
    expect((await feesOf(seller))[0]).toMatchObject({ status: 'failed', attempts: MAX_FEE_ATTEMPTS });
  });

  test('a deposit that lapsed at the bank does not lose the fee: the card is charged', async () => {
    const deal = await soldToBob();
    await database.db.update(depositHolds).set({ providerRef: 'lapsed' }).where(eq(depositHolds.userId, bob.id));
    await cancelDeal(database.db, deal.id, bob.id);
    await settle();
    expect(await feesOf(bob)).toEqual([expect.objectContaining({ status: 'paid', amountAgorot: 50_000 })]);
    expect(calls('capture')).toEqual([expect.objectContaining({ ok: false })]);
    expect(calls('charge')).toEqual([expect.objectContaining({ amountAgorot: 50_000, ok: true })]);
  });
});

describe('disputes and administrators', () => {
  test('a report stops the clock and hands the deal to an administrator', async () => {
    const deal = await soldToBob();
    const owner = await signIn(h, seller);
    const buyer = await signIn(h, bob);
    const staff = await signIn(h, admin);

    const short = await owner.post(`/api/deals/${deal.id}/report`, { reason: 'no show' });
    expect(short.statusCode).toBe(400);
    const reported = await owner.post(`/api/deals/${deal.id}/report`, {
      reason: 'The buyer <b>stopped</b> answering after the auction.',
    });
    expect(reported.json().deal).toMatchObject({
      state: 'disputed',
      reported: { byYou: true, by: 'seller', reason: 'The buyer bstopped/b answering after the auction.' },
    });
    // The other side learns that it was reported, not what was written.
    const other = (await buyer.get(`/api/deals/${deal.id}`)).json().deal;
    expect(other.reported).toMatchObject({ byYou: false, by: 'seller' });
    expect(other.reported.reason).toBeUndefined();
    expect(other.can).toEqual({ confirm: false, cancel: false, report: false, accept: false, decline: false });
    for (const action of ['confirm', 'cancel']) {
      expect((await buyer.post(`/api/deals/${deal.id}/${action}`)).statusCode).toBe(409);
    }
    // The deadline no longer applies.
    expect(await runDealDeadlines(database.db, new Date(deal.deadlineAt.getTime() + 1000))).toEqual({
      completed: 0,
      lapsed: 0,
      offersLapsed: 0,
    });

    expect((await buyer.get('/api/admin/deals')).statusCode).toBe(403);
    expect((await buyer.post(`/api/admin/deals/${deal.id}/resolve`, { outcome: 'no_fault' })).statusCode).toBe(403);
    const queue = (await staff.get('/api/admin/deals')).json();
    expect(queue).toMatchObject({ total: 1, disputed: 1 });
    expect(queue.items[0]).toMatchObject({
      id: deal.id,
      role: 'admin',
      buyer: { email: bob.email },
      seller: { email: seller.email },
      reported: { by: 'seller', reason: expect.stringContaining('answering') },
    });

    const resolved = await staff.post(`/api/admin/deals/${deal.id}/resolve`, {
      outcome: 'buyer_fault',
      note: 'Buyer confirmed by phone that he will not pay.',
    });
    expect(resolved.json().deal).toMatchObject({ state: 'cancelled', outcome: 'buyer_fault' });
    expect((await staff.post(`/api/admin/deals/${deal.id}/resolve`, { outcome: 'no_fault' })).statusCode).toBe(409);
    await settle();
    expect((await feesOf(bob)).map((fee) => [fee.kind, fee.status])).toEqual([['buyer_cancellation', 'paid']]);
    expect(await database.db.select().from(strikes)).toEqual([
      expect.objectContaining({ userId: bob.id, reason: 'buyer_fault' }),
    ]);
    expect((await dealOf(auction, 'offered')).buyerUserId).toBe(alice.id);
    const [entry] = await database.db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'resolve_deal'));
    expect(entry).toMatchObject({
      actorId: admin.id,
      targetId: deal.id,
      metadata: { outcome: 'buyer_fault', stateBefore: 'disputed' },
    });
    expect((await staff.get('/api/admin/deals')).json()).toMatchObject({ total: 0, disputed: 0 });
    expect((await staff.get('/api/admin/deals?state=all')).json().total).toBe(2);
  });

  test('an administrator can find for the seller, for nobody, or that the sale happened', async () => {
    const run = async (outcome: 'completed' | 'seller_fault' | 'no_fault') => {
      await resetDatabase(database.db);
      [seller, alice, bob, admin] = await Promise.all([
        makeAccount(database.db),
        makeAccount(database.db),
        makeAccount(database.db),
        makeAccount(database.db, { role: 'admin' }),
      ]);
      car = await makeCar(database.db, seller);
      auction = await makeAuction(database.db, car, { startPrice: 20_000 });
      const deal = await soldToBob();
      await reportDeal(database.db, deal.id, bob.id, 'The seller will not hand over the car.');
      await resolveDeal(database.db, deal.id, admin, outcome, null);
      await settle();
      return dealOf(auction);
    };

    expect(await run('completed')).toMatchObject({
      state: 'completed',
      outcome: 'admin_completed',
      resolvedBy: admin.id,
    });
    expect((await database.db.select().from(fees)).map((fee) => fee.kind).sort()).toEqual([
      'buyer_commission',
      'seller_commission',
    ]);

    expect(await run('seller_fault')).toMatchObject({ state: 'cancelled', outcome: 'seller_fault' });
    expect((await database.db.select().from(fees)).map((fee) => fee.kind)).toEqual(['seller_cancellation']);
    expect((await holdOf(bob))!.status).toBe('released');

    expect(await run('no_fault')).toMatchObject({ state: 'cancelled', outcome: 'no_fault' });
    expect(await database.db.select().from(fees)).toHaveLength(0);
    expect(await database.db.select().from(strikes)).toHaveLength(0);
    expect((await holdOf(bob))!.status).toBe('released');
    expect(await database.db.select().from(deals)).toHaveLength(1);
  });

  test('when the deadline passes, one confirmation is enough and none is nobody’s fault', async () => {
    const deal = await soldToBob();
    await confirmDeal(database.db, deal.id, seller.id);
    const after = new Date(deal.deadlineAt.getTime() + 1000);
    expect(await runDealDeadlines(database.db, new Date(deal.deadlineAt.getTime() - 1000))).toMatchObject({
      completed: 0,
    });
    expect(await runDealDeadlines(database.db, after)).toEqual({ completed: 1, lapsed: 0, offersLapsed: 0 });
    expect(await dealOf()).toMatchObject({ state: 'completed', outcome: 'confirmed_by_deadline' });
    expect(await database.db.select().from(fees)).toHaveLength(2);

    const second = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 20_000 });
    await deposit(alice, second);
    await bid(alice, 21_000, second);
    await close(second);
    const silent = await dealOf(second);
    expect(await runDealDeadlines(database.db, new Date(silent.deadlineAt.getTime() + 1000))).toEqual({
      completed: 0,
      lapsed: 1,
      offersLapsed: 0,
    });
    expect(await dealOf(second)).toMatchObject({ state: 'cancelled', outcome: 'expired' });
    await settle();
    expect(await database.db.select().from(fees).where(eq(fees.auctionId, second.id))).toHaveLength(0);
    expect(await database.db.select().from(strikes)).toHaveLength(0);
    expect((await holdOf(alice, second))!.status).toBe('released');
    expect(await getAuction(database.db, second.id)).toMatchObject({ status: 'ended', dealStatus: 'failed' });
  });

  test('enough strikes put an account on hold, and only an administrator lifts it', async () => {
    await moneyOn();
    await Promise.all([giveCard(seller), giveCard(bob)]);
    expect(STRIKE_LIMIT).toBe(2);
    for (let i = 0; i < STRIKE_LIMIT; i += 1) {
      expect((await userNow(bob)).status).toBe('ACTIVE');
      const lot = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 20_000 });
      await deposit(bob, lot);
      await bid(bob, 21_000, lot);
      await close(lot);
      await cancelDeal(database.db, (await dealOf(lot)).id, bob.id);
    }
    expect(await userNow(bob)).toMatchObject({ status: 'UNDER_REVIEW', statusReason: STRIKES_REASON });
    const [entry] = await database.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.action, 'strike_status_changed'));
    expect(entry).toMatchObject({ actorId: null, targetId: bob.id, metadata: { from: 'ACTIVE', strikes: 2 } });

    // The risk engine finds nothing against him and still leaves the hold in place.
    await recomputeRisk(database.db, [bob.id]);
    expect((await userNow(bob)).status).toBe('UNDER_REVIEW');
    // Held, he can neither bid nor put down a deposit.
    const res = await (await signIn(h, bob)).post(`/api/auctions/${auction.id}/deposit`);
    expect(res.json().code).toBe('ACCOUNT_RESTRICTED');

    const lifted = await (
      await signIn(h, admin)
    ).post(`/api/admin/fraud/users/${bob.id}/status`, {
      action: 'MARK_SAFE',
      note: 'Spoke to him.',
    });
    expect(lifted.statusCode).toBe(200);
    expect((await userNow(bob)).status).toBe('ACTIVE');
  });
});

describe('settings and featured listings', () => {
  test('only an administrator reads and changes the fee schedule', async () => {
    const staff = await signIn(h, admin);
    const user = await signIn(h, alice);
    expect((await user.get('/api/admin/money/settings')).statusCode).toBe(403);
    expect((await user.put('/api/admin/money/settings', DEFAULT_MONEY_SETTINGS)).statusCode).toBe(403);
    expect((await staff.get('/api/admin/money/settings')).json()).toEqual({
      settings: DEFAULT_MONEY_SETTINGS,
      provider: 'sandbox',
    });

    const next = { ...DEFAULT_MONEY_SETTINGS, enabled: true, featuredFee: 149, dealDeadlineDays: 5 };
    expect((await staff.put('/api/admin/money/settings', next)).statusCode).toBe(200);
    expect(await loadMoneySettings(database.db)).toEqual(next);
    expect((await staff.put('/api/admin/money/settings', { ...next, vatBps: -1 })).statusCode).toBe(400);
    expect((await staff.put('/api/admin/money/settings', { enabled: true })).statusCode).toBe(400);
    expect(await loadMoneySettings(database.db)).toEqual(next);
    const [entry] = await database.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.action, 'update_money_settings'));
    expect(entry).toMatchObject({
      actorId: admin.id,
      metadata: { before: { enabled: false }, after: { enabled: true } },
    });
    // What users are shown of it.
    expect((await user.get('/api/payments')).json().terms).toMatchObject({ enabled: true, featuredFee: 149 });
  });

  test('fees cannot be switched on with nobody to collect them', async () => {
    const bare = await createHarness(database.db, { payments: null });
    try {
      const staff = await signIn(bare, admin);
      const refused = await staff.put('/api/admin/money/settings', { ...DEFAULT_MONEY_SETTINGS, enabled: true });
      expect(refused.statusCode).toBe(409);
      expect((await loadMoneySettings(database.db)).enabled).toBe(false);
      expect((await staff.put('/api/admin/money/settings', DEFAULT_MONEY_SETTINGS)).statusCode).toBe(200);
    } finally {
      await bare.app.close();
    }
  });

  test('the revenue summary adds fees up by kind and state', async () => {
    const deal = await soldToBob();
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    await settle();
    const summary = (await (await signIn(h, admin)).get('/api/admin/money/summary')).json();
    expect(summary.rows).toEqual(
      expect.arrayContaining([
        { kind: 'buyer_commission', status: 'paid', fees: 1, total: 450 },
        { kind: 'seller_commission', status: 'paid', fees: 1, total: 300 },
      ])
    );
    expect((await (await signIn(h, bob)).get('/api/admin/money/summary')).statusCode).toBe(403);
  });

  test('a seller pays to feature a listing, which then leads the default order', async () => {
    await moneyOn();
    await giveCard(seller);
    const later = await makeAuction(database.db, await makeCar(database.db, seller), {
      startPrice: 20_000,
      endsAt: new Date(Date.now() + 5 * 60 * 60 * 1000),
    });
    const client = await signIn(h, seller);
    const ids = async (query = '') =>
      (await client.get(`/api/auctions${query}`)).json().items.map((item: { id: string }) => item.id);
    expect(await ids()).toEqual([auction.id, later.id]);

    const before = await getAuction(database.db, later.id);
    const featured = await client.post(`/api/auctions/${later.id}/feature`);
    expect(featured.statusCode).toBe(200);
    expect(featured.json()).toMatchObject({
      featured: true,
      fee: { kind: 'featured_listing', amount: 99, status: 'paid' },
    });
    expect(calls('charge')).toEqual([expect.objectContaining({ amountAgorot: 9_900, ok: true })]);
    const after = await getAuction(database.db, later.id);
    expect(after.featuredAt).not.toBeNull();
    // Paying for a place does not look like activity on the auction.
    expect(after.updatedAt).toEqual(before.updatedAt);

    expect(await ids()).toEqual([later.id, auction.id]);
    expect(await ids('?sort=ending')).toEqual([later.id, auction.id]);
    // A visitor who picked another order gets that order.
    expect(await ids('?sort=oldest')).toEqual([auction.id, later.id]);
    const page = (await client.get(`/api/auctions/${later.id}`)).json();
    expect(page.auction.featured).toBe(true);
    // The offer to feature is made to the seller, and only until it is taken.
    expect(page.featureFee).toBeNull();
    expect((await client.get(`/api/auctions/${auction.id}`)).json().featureFee).toBe(99);
    expect((await (await signIn(h, alice)).get(`/api/auctions/${auction.id}`)).json().featureFee).toBeNull();
    expect((await client.post(`/api/auctions/${later.id}/feature`)).json().code).toBe('ALREADY_FEATURED');
    expect(calls('charge')).toHaveLength(1);
    expect(await database.db.select().from(invoices)).toHaveLength(1);

    // It leads only while it can be bid on.
    await database.db.update(auctions).set({ status: 'paused' }).where(eq(auctions.id, later.id));
    expect(await ids()).toEqual([auction.id, later.id]);
  });

  test('featuring is the seller’s to buy, needs a card that pays, and is off with fees off', async () => {
    const client = await signIn(h, seller);
    expect((await client.post(`/api/auctions/${auction.id}/feature`)).json().code).toBe('FEATURE_NOT_AVAILABLE');
    await moneyOn();
    expect((await (await signIn(h, alice)).post(`/api/auctions/${auction.id}/feature`)).statusCode).toBe(404);

    await giveCard(seller, NO_CHARGE);
    const refused = await client.post(`/api/auctions/${auction.id}/feature`);
    expect(refused.statusCode).toBe(402);
    expect((await getAuction(database.db, auction.id)).featuredAt).toBeNull();

    // With a card that pays, the same fee is collected; there is still only one.
    const good = await giveCard(seller, OK, false);
    await client.post(`/api/payments/methods/${good.id}/default`);
    expect((await client.post(`/api/auctions/${auction.id}/feature`)).statusCode).toBe(200);
    expect(await database.db.select().from(fees)).toEqual([
      expect.objectContaining({ kind: 'featured_listing', status: 'paid', auctionId: auction.id }),
    ]);
    expect(await database.db.select().from(bids)).toHaveLength(0);

    await moneyOn({ featuredFee: 0 });
    const other = await makeAuction(database.db, await makeCar(database.db, seller), { startPrice: 20_000 });
    expect((await client.post(`/api/auctions/${other.id}/feature`)).json().code).toBe('FEATURE_NOT_AVAILABLE');
  });
});
