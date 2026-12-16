/**
 * What anyone can open without signing in: the fee schedule, a dealer's page, what
 * an auction card and page say about its seller, the link preview and the sitemap.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_MONEY_SETTINGS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { auctions, cars, dealerProfiles, deals, paymentMethods, users } from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { saveMoneySettings } from '../src/modules/money/settings.ts';
import { createHarness, makeAccount, signIn, type Harness } from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let dealer: User;
let seller: User;
let buyer: User;
let dealerCar: Car;
let dealerAuction: Auction;
let privateAuction: Auction;

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [dealer, seller, buyer] = await Promise.all([
    makeAccount(db, { role: 'dealer', identityVerifiedAt: new Date() }),
    makeAccount(db),
    makeAccount(db),
  ]);
  await db.insert(dealerProfiles).values({
    userId: dealer.id,
    businessName: 'Levi Motors',
    businessNumber: '514123456',
    licenceNumber: 'TR-88231',
  });
  dealerCar = await makeCar(db, dealer, { images: ['/demo-cars/1.jpg'], year: 2019 });
  dealerAuction = await makeAuction(db, dealerCar, { startPrice: 50_000 });
  privateAuction = await makeAuction(db, await makeCar(db, seller, { images: [] }));
});

const anyone = () => h.client(undefined);

async function completedSale(by: User) {
  const sold = await makeAuction(database.db, await makeCar(database.db, by), { status: 'sold' });
  await database.db.insert(deals).values({
    auctionId: sold.id,
    sellerUserId: by.id,
    buyerUserId: buyer.id,
    priceAgorot: 5_000_000,
    state: 'completed',
    deadlineAt: new Date(),
  });
}

describe('the fee schedule', () => {
  test('is public and says what is charged', async () => {
    const off = await anyone().get('/api/fees');
    expect(off.statusCode).toBe(200);
    expect(off.headers['cache-control']).toBe('public, max-age=300');
    expect(off.json()).toMatchObject({
      enabled: false,
      buyerCommission: DEFAULT_MONEY_SETTINGS.buyerCommission,
      depositTiers: DEFAULT_MONEY_SETTINGS.depositTiers,
      vatBps: 1800,
    });
    await saveMoneySettings(database.db, { ...DEFAULT_MONEY_SETTINGS, enabled: true, featuredFee: 150 }, null);
    expect((await anyone().get('/api/fees')).json()).toMatchObject({ enabled: true, featuredFee: 150 });
  });
});

describe('what a listing says about its seller', () => {
  test("a dealer's cards and page carry what they trade as; a private seller's carry no name", async () => {
    const list = (await anyone().get('/api/auctions')).json().items as { id: string; dealer: unknown }[];
    expect(list.find((item) => item.id === dealerAuction.id)!.dealer).toEqual({
      id: dealer.id,
      businessName: 'Levi Motors',
    });
    expect(list.find((item) => item.id === privateAuction.id)!.dealer).toBeNull();

    const detail = (await anyone().get(`/api/auctions/${dealerAuction.id}`)).json();
    expect(detail.dealer).toMatchObject({ id: dealer.id, businessName: 'Levi Motors' });
    // The registration numbers are for the administrators, not for the public.
    expect(JSON.stringify(detail)).not.toMatch(/514123456|TR-88231/);
    expect(JSON.stringify(list)).not.toMatch(/514123456|TR-88231/);

    // A dealer who lost the role is no longer presented as one.
    await database.db.update(users).set({ role: 'user' }).where(eq(users.id, dealer.id));
    const after = (await anyone().get('/api/auctions')).json().items as { id: string; dealer: unknown }[];
    expect(after.find((item) => item.id === dealerAuction.id)!.dealer).toBeNull();
  });

  test('a page says whether the seller was checked and how many sales they completed', async () => {
    await completedSale(seller);
    await completedSale(seller);
    // A sale that fell through is not a completed one.
    const failed = await makeAuction(database.db, await makeCar(database.db, seller), { status: 'ended' });
    await database.db.insert(deals).values({
      auctionId: failed.id,
      sellerUserId: seller.id,
      buyerUserId: buyer.id,
      priceAgorot: 100_000,
      state: 'cancelled',
      deadlineAt: new Date(),
    });
    const priv = (await anyone().get(`/api/auctions/${privateAuction.id}`)).json().sellerTrust;
    expect(priv).toMatchObject({ identityVerified: false, completedSales: 2 });
    expect(new Date(priv.memberSince).getTime()).toBe(seller.createdAt.getTime());
    const trade = (await anyone().get(`/api/auctions/${dealerAuction.id}`)).json().sellerTrust;
    expect(trade).toMatchObject({ identityVerified: true, completedSales: 0 });
  });

  test('a bidder is told whether they have a card for the deposit', async () => {
    await saveMoneySettings(database.db, { ...DEFAULT_MONEY_SETTINGS, enabled: true }, null);
    const asBuyer = await signIn(h, buyer);
    const before = (await asBuyer.get(`/api/auctions/${dealerAuction.id}`)).json().deposit;
    expect(before).toMatchObject({ required: true, held: false, hasCard: false, amount: 1000 });
    await database.db.insert(paymentMethods).values({
      userId: buyer.id,
      provider: 'sandbox',
      token: 'tok',
      brand: 'Visa',
      last4: '4242',
      expMonth: 1,
      expYear: 2031,
      isDefault: true,
    });
    expect((await asBuyer.get(`/api/auctions/${dealerAuction.id}`)).json().deposit.hasCard).toBe(true);
    // A visitor has no card to speak of.
    expect((await anyone().get(`/api/auctions/${dealerAuction.id}`)).json().deposit.hasCard).toBe(false);
  });
});

describe("a dealer's page", () => {
  test('shows who they are and only their own auctions', async () => {
    await completedSale(dealer);
    // A sale that fell through does not count.
    const fellThrough = await makeAuction(database.db, await makeCar(database.db, dealer), { status: 'ended' });
    await database.db.insert(deals).values({
      auctionId: fellThrough.id,
      sellerUserId: dealer.id,
      buyerUserId: buyer.id,
      priceAgorot: 100_000,
      state: 'cancelled',
      deadlineAt: new Date(),
    });
    const upcoming = await makeAuction(database.db, await makeCar(database.db, dealer), {
      status: 'upcoming',
      startsAt: new Date(Date.now() + 60_000),
      endsAt: new Date(Date.now() + 3_600_000),
    });
    const res = await anyone().get(`/api/dealers/${dealer.id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.dealer).toMatchObject({ id: dealer.id, businessName: 'Levi Motors', completedSales: 1 });
    expect(Object.keys(body.dealer).sort()).toEqual([
      'businessName',
      'completedSales',
      'id',
      'memberSince',
      'verifiedAt',
    ]);
    const ids = body.auctions.items.map((item: { id: string }) => item.id);
    expect(ids).toContain(dealerAuction.id);
    expect(ids).toContain(upcoming.id);
    expect(ids).not.toContain(privateAuction.id);
    expect(body.auctions.total).toBe(ids.length);
    expect(JSON.stringify(body)).not.toMatch(/514123456|TR-88231/);
    expect(JSON.stringify(body)).not.toContain(dealer.email);

    const live = (await anyone().get(`/api/dealers/${dealer.id}?status=live`)).json().auctions.items;
    expect(live.map((item: { id: string }) => item.id)).toEqual([dealerAuction.id]);
  });

  test('exists only for a dealer in good standing', async () => {
    const get = async (id: string) => (await anyone().get(`/api/dealers/${id}`)).statusCode;
    expect(await get(seller.id)).toBe(404);
    expect(await get('3f0e7c1a-1111-4222-8333-444455556666')).toBe(404);
    expect(await get('not-an-id')).toBe(400);
    for (const change of [
      { status: 'BANNED' as const },
      { status: 'SUSPENDED' as const },
      { deletedAt: new Date() },
      { role: 'user' as const },
    ]) {
      await database.db.update(users).set(change).where(eq(users.id, dealer.id));
      expect(await get(dealer.id), JSON.stringify(change)).toBe(404);
      await database.db
        .update(users)
        .set({ status: 'ACTIVE', deletedAt: null, role: 'dealer' })
        .where(eq(users.id, dealer.id));
    }
    expect(await get(dealer.id)).toBe(200);
  });
});

describe('the link preview of a shared auction', () => {
  const share = (id: string, query = '') => anyone().get(`/share/auctions/${id}${query}`);

  test('describes the auction to a crawler and sends a person on to its page', async () => {
    const res = await share(dealerAuction.id, '?lang=en');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    const html = res.body;
    const page = `${h.env.CLIENT_URL}/auctions/${dealerAuction.id}`;
    expect(html).toContain('<meta property="og:title" content="2019 Toyota Corolla | Market Auction">');
    expect(html).toContain('<meta property="og:description" content="Auction running now. Current price ₪50,000.">');
    expect(html).toContain(`<meta property="og:url" content="${page}">`);
    // The picture's address is whole, as a crawler needs it.
    expect(html).toContain(`<meta property="og:image" content="${h.env.CLIENT_URL}/demo-cars/1.jpg">`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain(`<meta http-equiv="refresh" content="0; url=${page}">`);
    expect(html).toContain('<html lang="en" dir="ltr">');

    // Hebrew unless asked otherwise, also for a language the site does not have.
    expect((await share(dealerAuction.id)).body).toContain('<html lang="he" dir="rtl">');
    expect((await share(dealerAuction.id, '?lang=fr')).body).toContain('<html lang="he" dir="rtl">');
    expect((await share(dealerAuction.id, '?lang=ar')).body).toContain('المزاد جارٍ الآن');
  });

  test('follows the state of the auction and has no picture when the car has none', async () => {
    await database.db.update(auctions).set({ currentPriceAgorot: 6_150_000 }).where(eq(auctions.id, dealerAuction.id));
    expect((await share(dealerAuction.id, '?lang=en')).body).toContain('Current price ₪61,500.');
    await database.db.update(auctions).set({ status: 'sold' }).where(eq(auctions.id, dealerAuction.id));
    expect((await share(dealerAuction.id, '?lang=en')).body).toContain('This auction has ended.');
    const plain = (await share(privateAuction.id, '?lang=en')).body;
    expect(plain).not.toContain('og:image');
    expect(plain).toContain('<meta name="twitter:card" content="summary">');
  });

  test("a car's name cannot carry markup into the page", async () => {
    await database.db
      .update(cars)
      .set({ make: '"><script>alert(1)</script>', model: "O'Neil & Sons" })
      .where(eq(cars.id, dealerCar.id));
    const html = (await share(dealerAuction.id, '?lang=en')).body;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; O&#39;Neil &amp; Sons');
  });

  test('there is none for an auction that is not public', async () => {
    expect((await share('3f0e7c1a-1111-4222-8333-444455556666')).statusCode).toBe(404);
    expect((await share('nonsense')).statusCode).toBe(400);
    await database.db.update(auctions).set({ status: 'draft' }).where(eq(auctions.id, dealerAuction.id));
    expect((await share(dealerAuction.id)).statusCode).toBe(404);
    await database.db
      .update(cars)
      .set({ deletedAt: new Date() })
      .where(
        eq(cars.id, (await database.db.select().from(auctions).where(eq(auctions.id, privateAuction.id)))[0]!.carId)
      );
    expect((await share(privateAuction.id)).statusCode).toBe(404);
  });
});

describe('the sitemap', () => {
  test('lists the fixed pages, running and coming auctions, and dealers in good standing', async () => {
    const ended = await makeAuction(database.db, await makeCar(database.db, seller), { status: 'ended' });
    const suspended = await makeAuction(database.db, await makeCar(database.db, seller), {
      status: 'paused',
      isSuspended: true,
    });
    const res = await anyone().get('/sitemap.xml');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
    const base = h.env.CLIENT_URL;
    for (const path of [
      '/',
      '/auctions',
      '/how-it-works',
      `/auctions/${dealerAuction.id}`,
      `/auctions/${privateAuction.id}`,
      `/dealers/${dealer.id}`,
    ]) {
      expect(res.body, path).toContain(`<loc>${base}${path}</loc>`);
    }
    expect(res.body).not.toContain(ended.id);
    expect(res.body).not.toContain(suspended.id);
    expect(res.body).not.toContain(`/dealers/${seller.id}`);
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, dealer.id));
    expect((await anyone().get('/sitemap.xml')).body).not.toContain(`/dealers/${dealer.id}`);
    // Nor one who is no longer a dealer, though their profile is still on file.
    await database.db.update(users).set({ status: 'ACTIVE', role: 'user' }).where(eq(users.id, dealer.id));
    expect((await anyone().get('/sitemap.xml')).body).not.toContain(`/dealers/${dealer.id}`);
    await database.db.update(users).set({ role: 'dealer' }).where(eq(users.id, dealer.id));
    expect((await anyone().get('/sitemap.xml')).body).toContain(`/dealers/${dealer.id}`);
  });
});
