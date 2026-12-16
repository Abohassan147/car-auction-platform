/**
 * The auction routes: the public list and its filters, the detail page and what it
 * hides from whom, opening an auction, cancelling and removing one. Covers what
 * server/test/auctionQuery.test.js and ownershipAndTickets.test.js covered for the
 * old server.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { OWNER_AUCTION_SELF_CANCEL_WINDOW_MS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { adminAuditLog, auctions, cars, outbox, systemConfig } from '../src/db/schema.ts';
import type { Auction, User } from '../src/db/schema.ts';
import { getPagination, likePattern, paginate, parseLotSearch } from '../src/modules/auctions/query.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { assertOwnerMayCancel } from '../src/modules/auctions/service.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import {
  getAuction,
  makeAuction,
  makeCar,
  makeCategory,
  openTestDatabase,
  recordBid,
  resetDatabase,
} from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let bidder: User;
let admin: User;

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
  [seller, bidder, admin] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db, { role: 'admin' })]);
});

const HOUR = 60 * 60 * 1000;
const ids = (res: { json: () => { items: { _id: string }[] } }) => res.json().items.map((item) => item._id);

describe('query helpers (pure)', () => {
  test('a lot reference needs its marker; bare text is a text search', () => {
    expect(parseLotSearch('Lot #646B2b')).toBe('646b2b');
    expect(parseLotSearch('#646b2b')).toBe('646b2b');
    expect(parseLotSearch('lot 646b2b')).toBe('646b2b');
    // A year, a plate or the word "face" is not a lot number.
    for (const q of ['2020', '12345678', 'face', 'toyota', '#12', '', undefined]) expect(parseLotSearch(q)).toBeNull();
  });

  test('search text is matched literally', () => {
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });

  test('pagination is clamped', () => {
    expect(getPagination({})).toEqual({ page: 1, limit: 12, offset: 0 });
    expect(getPagination({ page: 3, limit: 500 })).toEqual({ page: 3, limit: 50, offset: 100 });
    expect(getPagination({ page: -4, limit: 0 })).toEqual({ page: 1, limit: 12, offset: 0 });
    expect(paginate(['a'], 25, { page: 2, limit: 12 })).toEqual({ items: ['a'], total: 25, page: 2, pages: 3 });
  });
});

describe('GET /api/auctions', () => {
  test('filters by status using the clock, and never shows cancelled or draft', async () => {
    const { db } = database;
    const car = () => makeCar(db, seller);
    const live = await makeAuction(db, await car());
    const upcoming = await makeAuction(db, await car(), {
      status: 'upcoming',
      startsAt: new Date(Date.now() + HOUR),
      endsAt: new Date(Date.now() + 2 * HOUR),
    });
    const sold = await makeAuction(db, await car(), { status: 'sold', endsAt: new Date(Date.now() - HOUR / 2) });
    // Past its end but not yet closed by the job: it belongs under "ended", not "live".
    const overdue = await makeAuction(db, await car(), { endsAt: new Date(Date.now() - 1000) });
    const suspended = await makeAuction(db, await car(), { isSuspended: true });
    const paused = await makeAuction(db, await car(), { status: 'paused' });
    await makeAuction(db, await car(), { status: 'cancelled' });
    await makeAuction(db, await car(), { status: 'draft' });

    const list = async (query: string) => ids(await h.client().get(`/api/auctions?${query}`)).sort();
    const sorted = (...rows: Auction[]) => rows.map((row) => row.id).sort();
    expect(await list('limit=50')).toEqual(sorted(live, upcoming, sold, overdue, suspended, paused));
    expect(await list('status=live')).toEqual(sorted(live));
    expect(await list('status=upcoming')).toEqual(sorted(upcoming));
    expect(await list('status=sold')).toEqual(sorted(sold));
    expect(await list('status=ended')).toEqual(sorted(sold, overdue));
    expect(await list('status=paused')).toEqual(sorted(paused));
    expect(await list('status=cancelled')).toEqual([]);
    expect(await list('status=draft')).toEqual([]);
    expect((await h.client().get('/api/auctions?status=nonsense')).statusCode).toBe(400);
  });

  test('searches the car word by word, by plate, by lot, and by category and price', async () => {
    const { db } = database;
    const suv = await makeCategory(db, 'SUV');
    const corolla = await makeAuction(db, await makeCar(db, seller, { plateNumber: '1234567' }), { startPrice: 1000 });
    const rav4 = await makeAuction(
      db,
      await makeCar(db, seller, { model: 'RAV4', categoryId: suv.id, description: 'One owner, 100% original' }),
      { startPrice: 5000 }
    );
    const mazda = await makeAuction(db, await makeCar(db, seller, { make: 'Mazda', model: '3' }), { startPrice: 3000 });
    await recordBid(db, mazda, bidder, 9000);

    const search = async (query: string) => ids(await h.client().get(`/api/auctions?${query}`)).sort();
    const sorted = (...rows: Auction[]) => rows.map((row) => row.id).sort();
    expect(await search('q=toyota')).toEqual(sorted(corolla, rav4));
    expect(await search('q=TOYOTA%20rav4')).toEqual(sorted(rav4));
    expect(await search('q=toyota%20mazda')).toEqual([]);
    expect(await search('q=1234567')).toEqual(sorted(corolla));
    // LIKE wildcards in the text are literal.
    expect(await search('q=100%25')).toEqual(sorted(rav4));
    expect(await search('q=%25')).toEqual(sorted(rav4));
    expect(await search('q=_')).toEqual([]);
    expect(await search(`q=${encodeURIComponent(`lot #${mazda.id.slice(-6)}`)}`)).toEqual(sorted(mazda));
    expect(await search(`category=${suv.id}`)).toEqual(sorted(rav4));
    expect((await h.client().get('/api/auctions?category=not-a-uuid')).statusCode).toBe(400);
    // Price is the highest bid, or the start price before any bid.
    expect(await search('minPrice=4000')).toEqual(sorted(rav4, mazda));
    expect(await search('minPrice=4000&maxPrice=6000')).toEqual(sorted(rav4));
    expect(await search('maxPrice=')).toHaveLength(3);
  });

  test('sorts and pages without repeating or skipping', async () => {
    const { db } = database;
    const made: Auction[] = [];
    for (let i = 0; i < 7; i += 1) {
      made.push(
        await makeAuction(db, await makeCar(db, seller), {
          startPrice: 1000 + i * 100,
          endsAt: new Date(Date.now() + (10 - i) * HOUR),
        })
      );
    }
    const order = async (sort: string) => ids(await h.client().get(`/api/auctions?sort=${sort}&limit=50`));
    const byId = made.map((row) => row.id);
    expect(await order('price_asc')).toEqual(byId);
    expect(await order('price-desc')).toEqual([...byId].reverse());
    expect(await order('ending')).toEqual([...byId].reverse());
    expect(await order('oldest')).toEqual(byId);
    expect(await order('newest')).toEqual([...byId].reverse());
    expect((await h.client().get('/api/auctions?sort=random')).statusCode).toBe(400);

    const first = (await h.client().get('/api/auctions?sort=price_asc&limit=3&page=1')).json();
    const third = (await h.client().get('/api/auctions?sort=price_asc&limit=3&page=3')).json();
    expect(first).toMatchObject({ total: 7, page: 1, pages: 3 });
    expect(first.items.map((item: { _id: string }) => item._id)).toEqual(byId.slice(0, 3));
    expect(third.items.map((item: { _id: string }) => item._id)).toEqual(byId.slice(6));
  });

  test('a card carries what the client reads and nothing private', async () => {
    const { db } = database;
    const car = await makeCar(db, seller, { images: ['/demo-cars/1.jpg', 'car-images/not-yet-resolvable.jpg'] });
    const auction = await makeAuction(db, car, {
      startPrice: 1000,
      reservePrice: 5000,
      status: 'sold',
      winnerUserId: bidder.id,
    });

    const anonymous = (await h.client().get('/api/auctions')).json().items[0];
    expect(anonymous).toMatchObject({
      _id: auction.id,
      startPrice: 1000,
      currentPrice: 1000,
      status: 'sold',
      sellerUserId: seller.id,
      winnerUserId: null,
      hasWinner: true,
      hasReserve: true,
      carId: { _id: car.id, make: 'Toyota', plateNumber: car.plateNumber, images: ['/demo-cars/1.jpg'] },
    });
    expect(anonymous).not.toHaveProperty('reservePrice');
    expect(JSON.stringify(anonymous)).not.toContain('Agorot');

    const asSeller = (await (await signIn(h, seller)).get('/api/auctions')).json().items[0];
    expect(asSeller).toMatchObject({ winnerUserId: bidder.id, reservePrice: 5000 });
    const asWinner = (await (await signIn(h, bidder)).get('/api/auctions')).json().items[0];
    expect(asWinner.winnerUserId).toBe(bidder.id);
    expect(asWinner).not.toHaveProperty('reservePrice');
  });
});

describe('GET /api/auctions/:id', () => {
  test('bidders are anonymous to everyone but administrators', async () => {
    const { db } = database;
    const other = await makeAccount(db);
    const auction = await makeAuction(db, await makeCar(db, seller));
    const second = await makeAuction(db, await makeCar(db, seller));
    await placeBid(db, { auctionId: auction.id, userId: bidder.id, amount: 1100 });
    await placeBid(db, { auctionId: auction.id, userId: other.id, amount: 1200 });
    await placeBid(db, { auctionId: auction.id, userId: bidder.id, amount: 1300 });
    await placeBid(db, { auctionId: second.id, userId: bidder.id, amount: 1100 });

    const res = await h.client().get(`/api/auctions/${auction.id}`);
    const page = res.json();
    expect(res.body).not.toContain(bidder.id);
    expect(res.body).not.toContain(bidder.name);
    expect(page.bids.map((b: { amount: number }) => b.amount)).toEqual([1300, 1200, 1100]);
    const [top, middle, first] = page.bids;
    // One label per bidder within the auction...
    expect(top.bidderTag).toMatch(/^[0-9A-F]{4}$/);
    expect(top.bidderTag).toBe(first.bidderTag);
    expect(middle.bidderTag).not.toBe(top.bidderTag);
    // ...and a different one on another auction, so bidders cannot be followed around.
    const elsewhere = (await h.client().get(`/api/auctions/${second.id}`)).json().bids[0];
    expect(elsewhere.bidderTag).not.toBe(top.bidderTag);
    expect(page.bids.every((b: { isOwn: boolean }) => !b.isOwn)).toBe(true);

    const mine = (await (await signIn(h, bidder)).get(`/api/auctions/${auction.id}`)).json().bids;
    expect(mine.map((b: { isOwn: boolean }) => b.isOwn)).toEqual([true, false, true]);
    expect(mine[0]).not.toHaveProperty('bidderName');

    const forAdmin = (await (await signIn(h, admin)).get(`/api/auctions/${auction.id}`)).json().bids;
    expect(forAdmin[0]).toMatchObject({ bidderName: bidder.name, userId: bidder.id });
  });

  test("shows the car and the reserve status; the reserve figure and a private seller's name are not public", async () => {
    const { db } = database;
    const car = await makeCar(db, seller, { govOwnership: 'Private', vin: 'VIN123', description: 'Clean' });
    const auction = await makeAuction(db, car, { startPrice: 1000, reservePrice: 4321 });
    await placeBid(db, { auctionId: auction.id, userId: bidder.id, amount: 2000 });

    const res = await (await signIn(h, bidder)).get(`/api/auctions/${auction.id}`);
    expect(res.body).not.toContain('4321');
    expect(res.json()).toMatchObject({
      auction: {
        _id: auction.id,
        currentPrice: 2000,
        hasReserve: true,
        reserveMet: false,
        carId: {
          _id: car.id,
          vin: 'VIN123',
          description: 'Clean',
          governmentalMeta: { ownership: 'Private', licenseValidUntil: '' },
          createdBy: { _id: seller.id, name: null },
        },
      },
    });
    expect(res.body).not.toContain(seller.name);
    expect((await h.client().get(`/api/auctions/${auction.id}`)).body).not.toContain(seller.name);
    expect(Date.parse(res.json().serverTime)).toBeGreaterThan(Date.now() - 5000);

    const own = (await (await signIn(h, seller)).get(`/api/auctions/${auction.id}`)).json().auction;
    expect(own.reservePrice).toBe(4321);
    expect(own.carId.createdBy.name).toBe(seller.name);
    await placeBid(db, { auctionId: auction.id, userId: (await makeAccount(db)).id, amount: 4500 });
    expect((await h.client().get(`/api/auctions/${auction.id}`)).json().auction.reserveMet).toBe(true);
  });

  test('an auction past its end is closed on read; the winner is named only to the two parties', async () => {
    const { db } = database;
    const auction = await makeAuction(db, await makeCar(db, seller));
    await recordBid(db, auction, bidder, 1500);
    await db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));

    const anonymous = (await h.client().get(`/api/auctions/${auction.id}`)).json();
    expect(anonymous.auction).toMatchObject({ status: 'sold', winnerUserId: null, hasWinner: true });
    expect(anonymous).not.toHaveProperty('winnerDisplayName');
    expect((await getAuction(db, auction.id)).status).toBe('sold');

    for (const user of [seller, bidder, admin]) {
      const page = (await (await signIn(h, user)).get(`/api/auctions/${auction.id}`)).json();
      expect(page.winnerDisplayName).toBe(bidder.name);
      expect(page.auction.winnerUserId).toBe(bidder.id);
    }
    const stranger = (await (await signIn(h, await makeAccount(db))).get(`/api/auctions/${auction.id}`)).json();
    expect(stranger).not.toHaveProperty('winnerDisplayName');
  });

  test('unknown, malformed and withdrawn listings answer 404 or 400', async () => {
    const { db } = database;
    expect((await h.client().get('/api/auctions/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4')).statusCode).toBe(404);
    expect((await h.client().get('/api/auctions/not-an-id')).statusCode).toBe(400);

    const car = await makeCar(db, seller);
    const auction = await makeAuction(db, car, { status: 'ended', endsAt: new Date(Date.now() - HOUR / 2) });
    await db.update(cars).set({ deletedAt: new Date() }).where(eq(cars.id, car.id));
    expect((await h.client().get(`/api/auctions/${auction.id}`)).statusCode).toBe(404);
    expect(ids(await h.client().get('/api/auctions'))).toEqual([]);
    expect((await (await signIn(h, seller)).get(`/api/auctions/${auction.id}`)).statusCode).toBe(200);
  });
});

describe('POST /api/auctions', () => {
  let client: Client;
  let carId: string;
  beforeEach(async () => {
    client = await signIn(h, seller);
    carId = (await makeCar(database.db, seller)).id;
  });
  const create = (body: Record<string, unknown>, as: Client = client) =>
    as.post('/api/auctions', { carId, startPrice: 1000, ...body });

  test('opens a live auction by default, or an upcoming one for a future start', async () => {
    const res = await create({ reservePrice: 5000, buyNowPrice: 9000 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      carId,
      status: 'live',
      startPrice: 1000,
      currentPrice: 1000,
      bidsCount: 0,
      reservePrice: 5000,
      buyNowPrice: 9000,
    });
    const stored = await getAuction(database.db, res.json()._id);
    expect(stored.sellerUserId).toBe(seller.id);
    // Three hours when no end is given.
    expect(stored.endsAt.getTime() - stored.startsAt.getTime()).toBe(3 * HOUR);

    const other = (await makeCar(database.db, seller)).id;
    const later = await create({
      carId: other,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
      endsAt: new Date(Date.now() + 5 * HOUR).toISOString(),
    });
    expect(later.json().status).toBe('upcoming');
    // A start in the past means now.
    const third = (await makeCar(database.db, seller)).id;
    const past = await create({ carId: third, startsAt: new Date(Date.now() - 48 * HOUR).toISOString() });
    expect(past.json().status).toBe('live');
    expect(Date.parse(past.json().startsAt)).toBeGreaterThan(Date.now() - 5000);
  });

  test("refuses a car that is someone else's, unverified, removed, or already on auction", async () => {
    const { db } = database;
    expect((await h.client().post('/api/auctions', { carId, startPrice: 1000 })).statusCode).toBe(401);
    expect((await create({}, await signIn(h, bidder))).statusCode).toBe(403);
    expect((await create({ carId: '2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4' })).statusCode).toBe(400);

    const unverified = await makeCar(db, seller, { governmentVerified: false });
    expect((await create({ carId: unverified.id })).json().code).toBe('CAR_NOT_VERIFIED');
    const noPhotos = await makeCar(db, seller, { images: [] });
    expect((await create({ carId: noPhotos.id })).json().code).toBe('CAR_NEEDS_PHOTOS');

    expect((await create({})).statusCode).toBe(201);
    const again = await create({});
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('CAR_HAS_ACTIVE_AUCTION');

    // An administrator may list on a seller's behalf; the seller stays the seller.
    const adminCar = await makeCar(db, seller);
    const byAdmin = await create({ carId: adminCar.id }, await signIn(h, admin));
    expect(byAdmin.statusCode).toBe(201);
    expect(byAdmin.json().sellerUserId).toBe(seller.id);
  });

  test('refuses a car whose earlier sale is still in progress', async () => {
    const { db } = database;
    const car = await makeCar(db, seller);
    const first = await makeAuction(db, car, { endsAt: new Date(Date.now() - 1000) });
    await recordBid(db, first, bidder, 1500);
    await closeDueAuctions(db);
    expect(await getAuction(db, first.id)).toMatchObject({ status: 'sold', dealStatus: 'pending' });

    const again = await create({ carId: car.id });
    expect([again.statusCode, again.json().code]).toEqual([409, 'CAR_SALE_PENDING']);
  });

  test('two simultaneous requests for one car open one auction', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => create({})));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409, 409]);
  });

  test('refuses accounts that may not trade', async () => {
    const { db } = database;
    const cases: [Partial<User>, string][] = [
      [{ status: 'SUSPENDED' }, 'ACCOUNT_RESTRICTED'],
      [{ status: 'UNDER_REVIEW' }, 'ACCOUNT_RESTRICTED'],
    ];
    for (const [overrides, code] of cases) {
      const user = await makeAccount(db, overrides);
      const car = await makeCar(db, user);
      const res = await create({ carId: car.id }, await signIn(h, user));
      expect([res.statusCode, res.json().code]).toEqual([403, code]);
    }
  });

  test('validates the schedule and the prices', async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ endsAt: new Date(Date.now() - HOUR / 2).toISOString() }, 'INVALID_SCHEDULE'],
      [{ endsAt: new Date(Date.now() + 31 * 24 * HOUR).toISOString() }, 'INVALID_SCHEDULE'],
      [{ startPrice: 0 }, 'VALIDATION_ERROR'],
      [{ startPrice: 1000.5 }, 'VALIDATION_ERROR'],
      [{ startPrice: 20_000_000 }, 'VALIDATION_ERROR'],
      [{ startPrice: '1000' }, 'VALIDATION_ERROR'],
      [{ reservePrice: 900 }, 'INVALID_PRICE'],
      [{ buyNowPrice: 1000 }, 'INVALID_PRICE'],
      [{ buyNowPrice: 1010 }, 'INVALID_PRICE'],
      [{ reservePrice: 5000, buyNowPrice: 4000 }, 'INVALID_PRICE'],
      [{ media: [{ key: 'https://evil.example/x.jpg' }] }, 'VALIDATION_ERROR'],
      [{ media: [{ key: '../../etc/passwd' }] }, 'VALIDATION_ERROR'],
    ];
    for (const [body, code] of bad) {
      const res = await create(body);
      expect([res.statusCode, res.json().code], JSON.stringify(body)).toEqual([400, code]);
    }
    expect(await database.db.select().from(auctions)).toHaveLength(0);
    // Empty form fields for the optional prices mean "none".
    const ok = await create({
      reservePrice: '',
      buyNowPrice: null,
      media: [
        { key: '/demo-cars/1.jpg', cover: true },
        { key: '/demo-cars/2.jpg', cover: true },
      ],
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().media.map((m: { cover: boolean }) => m.cover)).toEqual([true, false]);
  });
});

describe('cancelling', () => {
  test('the seller may cancel shortly after opening, while nobody has bid', async () => {
    const { db } = database;
    const auction = await makeAuction(db, await makeCar(db, seller));
    expect((await (await signIn(h, bidder)).post(`/api/auctions/${auction.id}/cancel`)).statusCode).toBe(403);
    expect((await h.client().post(`/api/auctions/${auction.id}/cancel`)).statusCode).toBe(401);

    const res = await (await signIn(h, seller)).post(`/api/auctions/${auction.id}/cancel`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, auction: { _id: auction.id, status: 'cancelled' } });
    expect(await db.select().from(outbox).where(eq(outbox.topic, 'auction.cancelled'))).toHaveLength(1);
    // The car is free for a new auction.
    expect(
      (await (await signIn(h, seller)).post('/api/auctions', { carId: auction.carId, startPrice: 1000 })).statusCode
    ).toBe(201);
    // Cancelling twice is refused.
    expect((await (await signIn(h, seller)).post(`/api/auctions/${auction.id}/cancel`)).statusCode).toBe(400);
  });

  test('not once there are bids, the window has passed, or it is over (pure rule)', () => {
    const now = new Date();
    const base = {
      sellerUserId: seller.id,
      status: 'live',
      bidsCount: 0,
      createdAt: now,
      endsAt: new Date(now.getTime() + HOUR),
    } as Auction;
    const refusal = (overrides: Partial<Auction>, userId = seller.id) => {
      try {
        assertOwnerMayCancel({ ...base, ...overrides }, userId, now);
        return null;
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(refusal({})).toBeNull();
    expect(refusal({}, bidder.id)).toBe('FORBIDDEN');
    expect(refusal({ bidsCount: 1 })).toBe('AUCTION_HAS_BIDS');
    expect(refusal({ createdAt: new Date(now.getTime() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 1) })).toBe(
      'CANCEL_WINDOW_EXPIRED'
    );
    expect(refusal({ endsAt: now })).toBe('AUCTION_NOT_CANCELLABLE');
    for (const status of ['ended', 'sold', 'cancelled'] as const)
      expect(refusal({ status })).toBe('AUCTION_NOT_CANCELLABLE');
  });

  test('a seller cannot call off an auction that has bids; an administrator can, and it is recorded', async () => {
    const { db } = database;
    const auction = await makeAuction(db, await makeCar(db, seller));
    await placeBid(db, { auctionId: auction.id, userId: bidder.id, amount: 1500 });

    const bySeller = await (await signIn(h, seller)).post(`/api/auctions/${auction.id}/cancel`);
    expect([bySeller.statusCode, bySeller.json().code]).toEqual([403, 'AUCTION_HAS_BIDS']);
    expect((await getAuction(db, auction.id)).status).toBe('live');

    const adminClient = await signIn(h, admin);
    expect((await (await signIn(h, seller)).post(`/api/admin/auctions/${auction.id}/cancel`)).statusCode).toBe(403);
    const byAdmin = await adminClient.post(`/api/admin/auctions/${auction.id}/cancel`);
    expect(byAdmin.statusCode).toBe(200);
    expect((await getAuction(db, auction.id)).status).toBe('cancelled');
    const [entry] = await db.select().from(adminAuditLog);
    expect(entry).toMatchObject({
      actorId: admin.id,
      action: 'cancel_auction',
      targetId: auction.id,
      metadata: { statusBefore: 'live', bidsCount: 1 },
    });

    // Bidding on it is over, and a finished auction cannot be cancelled even by an administrator.
    expect(await placeBid(db, { auctionId: auction.id, userId: bidder.id, amount: 9000 })).toMatchObject({
      ok: false,
      code: 'AUCTION_NOT_AVAILABLE',
    });
    const sold = await makeAuction(db, await makeCar(db, seller), { status: 'sold' });
    expect((await adminClient.post(`/api/auctions/${sold.id}/cancel`)).statusCode).toBe(400);
  });
});

describe('DELETE /api/auctions/:id', () => {
  test('administrators only, and only an auction nobody bid on', async () => {
    const { db } = database;
    const empty = await makeAuction(db, await makeCar(db, seller));
    const bidOn = await makeAuction(db, await makeCar(db, seller));
    await placeBid(db, { auctionId: bidOn.id, userId: bidder.id, amount: 1500 });

    expect((await (await signIn(h, seller)).delete(`/api/auctions/${empty.id}`)).statusCode).toBe(403);
    const adminClient = await signIn(h, admin);
    const kept = await adminClient.delete(`/api/auctions/${bidOn.id}`);
    expect([kept.statusCode, kept.json().code]).toEqual([409, 'AUCTION_HAS_BIDS']);

    const res = await adminClient.delete(`/api/auctions/${empty.id}`);
    expect(res.json()).toEqual({ ok: true, deletedBids: 0 });
    expect(await db.select().from(auctions)).toHaveLength(1);
    expect((await db.select().from(adminAuditLog))[0]).toMatchObject({ action: 'delete_auction', targetId: empty.id });
    expect((await adminClient.delete(`/api/auctions/${empty.id}`)).statusCode).toBe(404);
  });
});

describe('after the terms change', () => {
  test('an account that accepted an older version is asked again before it bids or lists', async () => {
    const { db } = database;
    const old = await makeAccount(db, { termsVersion: '2025-01' });
    const client = await signIn(h, old);
    const auction = await makeAuction(db, await makeCar(db, seller));

    const refused = await client.post('/api/bids', { auctionId: auction.id, amount: 1100 });
    expect([refused.statusCode, refused.json().code]).toEqual([403, 'TERMS_NOT_ACCEPTED']);
    const car = await makeCar(db, old);
    const listing = await client.post('/api/auctions', { carId: car.id, startPrice: 1000 });
    expect(listing.json().code).toBe('TERMS_NOT_ACCEPTED');
    // Reading is not stopped, and the account says which version it accepted.
    expect((await client.get(`/api/auctions/${auction.id}`)).statusCode).toBe(200);
    expect((await client.get('/api/auth/me')).json().user.termsVersion).toBe('2025-01');

    const accepted = await client.post('/api/auth/terms/accept');
    expect(accepted.json().user.termsVersion).toBe(h.env.TERMS_VERSION);
    expect((await client.post('/api/bids', { auctionId: auction.id, amount: 1100 })).statusCode).toBe(201);
  });

  test('an administrator is not asked', async () => {
    const { db } = database;
    const boss = await makeAccount(db, { role: 'admin', termsVersion: null });
    const car = await makeCar(db, seller);
    const res = await (await signIn(h, boss)).post('/api/auctions', { carId: car.id, startPrice: 1000 });
    expect(res.statusCode).toBe(201);
  });
});

describe('review before a listing goes up', () => {
  const reviewOn = () =>
    database.db
      .update(systemConfig)
      .set({ settings: { verification: { sellerIdentityRequired: false, listingReviewRequired: true } } })
      .where(eq(systemConfig.id, 1));
  const list = async (carOwner: User, as: Client) =>
    as.post('/api/auctions', { carId: (await makeCar(database.db, carOwner)).id, startPrice: 1000 });

  test('a new listing is held and hidden until an administrator approves it', async () => {
    const { db } = database;
    await reviewOn();
    const owner = await signIn(h, seller);
    const created = await list(seller, owner);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'paused', isSuspended: true });
    const id: string = created.json().id;
    // Nothing is announced while there is nothing to see.
    expect(await db.select().from(outbox).where(eq(outbox.topic, 'auction.created'))).toHaveLength(0);

    // Not in the list, not on its own page, not shareable. The seller still sees it.
    const visitor = await signIn(h, bidder);
    expect((await h.client().get('/api/auctions')).json().items).toEqual([]);
    expect((await h.client().get(`/api/auctions/${id}`)).statusCode).toBe(404);
    expect((await visitor.get(`/api/auctions/${id}`)).statusCode).toBe(404);
    expect((await h.client().get(`/share/auctions/${id}`)).statusCode).toBe(404);
    expect((await owner.get(`/api/auctions/${id}`)).json().auction.suspensionReason).toBe('PENDING_REVIEW');
    // And nobody can bid on it.
    expect((await visitor.post('/api/bids', { auctionId: id, amount: 1100 })).statusCode).toBe(403);

    const approved = await (await signIn(h, admin)).post(`/api/admin/auctions/${id}/suspend`, { isSuspended: false });
    expect(approved.json()).toMatchObject({ status: 'live', isSuspended: false });
    expect((await h.client().get(`/api/auctions/${id}`)).statusCode).toBe(200);
    expect((await h.client().get('/api/auctions')).json().items).toHaveLength(1);
    expect((await visitor.post('/api/bids', { auctionId: id, amount: 1100 })).statusCode).toBe(201);
    const told = await db.select().from(outbox).where(eq(outbox.topic, 'auction.approved'));
    expect(told.map((event) => event.payload)).toEqual([{ auctionId: id, sellerUserId: seller.id }]);
    const audit = (await db.select().from(adminAuditLog).orderBy(adminAuditLog.id)).at(-1);
    expect(audit).toMatchObject({ action: 'approve_listing', targetId: id });
  });

  test('turning a listing down is recorded as that, so the seller is told', async () => {
    const { db } = database;
    await reviewOn();
    const created = await list(seller, await signIn(h, seller));
    const id: string = created.json().id;
    const res = await (await signIn(h, admin)).post(`/api/auctions/${id}/cancel`);
    expect(res.statusCode).toBe(200);
    const [event] = await db.select().from(outbox).where(eq(outbox.topic, 'auction.cancelled'));
    expect(event!.payload).toMatchObject({ auctionId: id, reviewRejected: true });
    // The car is free to be listed again.
    expect((await getAuction(db, id)).status).toBe('cancelled');
  });

  test('an administrator listing for a seller is not held, and with review off nobody is', async () => {
    await reviewOn();
    const byAdmin = await list(seller, await signIn(h, admin));
    expect(byAdmin.json()).toMatchObject({ status: 'live', isSuspended: false });

    await database.db.update(systemConfig).set({ settings: {} }).where(eq(systemConfig.id, 1));
    const open = await list(seller, await signIn(h, seller));
    expect(open.json()).toMatchObject({ status: 'live', isSuspended: false });
  });
});

describe('contact details in a description', () => {
  test('are hidden from everyone but the seller and the administrators', async () => {
    const { db } = database;
    const car = await makeCar(db, seller, { description: 'One owner. Call 050-1234567 or dana@mail.test' });
    const auction = await makeAuction(db, car);
    const text = async (client: Client) =>
      (await client.get(`/api/auctions/${auction.id}`)).json().auction.carId.description;

    expect(await text(h.client())).toBe('One owner. Call ••• or •••');
    expect(await text(await signIn(h, bidder))).toBe('One owner. Call ••• or •••');
    expect(await text(await signIn(h, seller))).toBe('One owner. Call 050-1234567 or dana@mail.test');
    expect(await text(await signIn(h, admin))).toBe('One owner. Call 050-1234567 or dana@mail.test');
  });
});
