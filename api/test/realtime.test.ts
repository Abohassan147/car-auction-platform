/**
 * Live updates end to end: a real server on a real port, real websocket clients, and
 * the changes made through the HTTP API. Checks that the people who should hear about
 * a change do, quickly and once; that nobody hears what is not theirs; who may
 * connect; and that two API instances behave as one.
 */
import { eq, isNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { auctions, outbox, users } from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { defaultTasks, startScheduler } from '../src/jobs/scheduler.ts';
import { closeDueAuctions, msUntilNextDeadline } from '../src/modules/auctions/lifecycle.ts';
import { bidderTag } from '../src/modules/auctions/present.ts';
import { OUTBOX_RETENTION_MS, deletePublishedEvents } from '../src/realtime/outboxPublisher.ts';
import { makeAccount, signIn, testEnv, type Client } from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';
import { closeSockets, connect, sleep, startLive, until, type LiveHarness, type LiveSocket } from './support/live.ts';

let database: Database;
let h: LiveHarness;
let seller: User;
let alice: User;
let bob: User;
let car: Car;
let auction: Auction;

const silentLog = { error: () => {}, warn: () => {}, info: () => {} } as never;

beforeAll(async () => {
  database = openTestDatabase(30);
  h = await startLive(database);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db)]);
  car = await makeCar(db, seller);
  auction = await makeAuction(db, car, { startPrice: 1000 });
});
afterEach(() => {
  closeSockets();
});

const watching = async (url: string, as?: Client): Promise<LiveSocket> => {
  const socket = await connect(url, { as });
  expect(await socket.ask('watch', { auctionId: auction.id })).toMatchObject({ ok: true });
  return socket;
};
const placeBid = (as: Client, body: { amount?: number; maxAmount?: number }) =>
  as.post('/api/bids', { auctionId: auction.id, ...body });

describe('a bid reaches the people watching', () => {
  test('a visitor on the auction page sees the new price and the bid within a second', async () => {
    const visitor = await watching(h.url);
    const asAlice = await signIn(h, alice);

    const sentAt = Date.now();
    expect((await placeBid(asAlice, { amount: 1500 })).statusCode).toBe(201);
    const message = await visitor.next('auction:bid');

    expect(message.at - sentAt).toBeLessThan(1000);
    expect(message.data).toMatchObject({
      auctionId: auction.id,
      currentPrice: 1500,
      bidsCount: 1,
      extended: false,
      reserveMet: true,
      buyNowPrice: null,
      bids: [{ amount: 1500, automatic: false, bidderTag: bidderTag(h.env.AUTH_SECRET, auction.id, alice.id) }],
    });
    expect(typeof message.data.serverTime).toBe('number');
    expect(new Date(message.data.endsAt as string).getTime()).toBe(auction.endsAt.getTime());
    // Told once, not once per mechanism.
    await sleep(150);
    expect(visitor.all('auction:bid')).toHaveLength(1);
  });

  test('nothing a visitor receives names an account', async () => {
    const visitor = await watching(h.url);
    expect((await visitor.ask('list:watch')).ok).toBe(true);
    const [asAlice, asBob] = await Promise.all([signIn(h, alice), signIn(h, bob)]);

    await placeBid(asAlice, { amount: 1100, maxAmount: 3000 });
    await placeBid(asBob, { amount: 1500 });
    await visitor.next('auction:bid', (data) => data.bidsCount === 3);
    await visitor.next('list:update', (data) => data.bidsCount === 3);

    const everything = JSON.stringify(visitor.received);
    for (const person of [seller, alice, bob]) {
      expect(everything).not.toContain(person.id);
      expect(everything).not.toContain(person.name);
      expect(everything).not.toContain(person.email);
    }
    // The secret maximum is not in there either, in shekels or in agorot.
    expect(everything).not.toContain('3000');
    expect(everything).not.toContain('300000');
    expect(visitor.all('me:activity')).toEqual([]);
  });

  test('an automatic bid: both bids arrive, and each bidder alone learns where they stand', async () => {
    const [asAlice, asBob] = await Promise.all([signIn(h, alice), signIn(h, bob)]);
    const [aliceSocket, bobSocket, visitor] = await Promise.all([
      watching(h.url, asAlice),
      watching(h.url, asBob),
      watching(h.url),
    ]);
    await placeBid(asAlice, { amount: 1100, maxAmount: 3000 });
    await aliceSocket.next('me:activity', (data) => data.kind === 'leading');

    // Bob bids below Alice's maximum and is outbid by her automatic bid at once.
    expect((await placeBid(asBob, { amount: 1500 })).json()).toMatchObject({ leading: false });
    const message = await visitor.next('auction:bid', (data) => data.bidsCount === 3);
    expect(message.data.bids).toMatchObject([
      { amount: 1500, automatic: false, bidderTag: bidderTag(h.env.AUTH_SECRET, auction.id, bob.id) },
      { amount: 1530, automatic: true, bidderTag: bidderTag(h.env.AUTH_SECRET, auction.id, alice.id) },
    ]);

    expect((await bobSocket.next('me:activity')).data).toEqual(
      expect.objectContaining({ auctionId: auction.id, kind: 'outbid' })
    );
    await until(() => aliceSocket.all('me:activity').length === 2, 'the second notice to Alice');
    expect(aliceSocket.all('me:activity').map((item) => item.data.kind)).toEqual(['leading', 'leading']);
    expect(bobSocket.all('me:activity').map((item) => item.data.kind)).toEqual(['outbid']);
    expect(visitor.all('me:activity')).toEqual([]);
  });

  test('pages listing auctions get the price, a new auction, and a cancellation', async () => {
    const list = await connect(h.url);
    await list.ask('list:watch');
    const asSeller = await signIn(h, seller);

    await placeBid(await signIn(h, alice), { amount: 1200 });
    expect((await list.next('list:update')).data).toMatchObject({
      auctionId: auction.id,
      currentPrice: 1200,
      bidsCount: 1,
    });
    // The list page does not watch any single auction.
    expect(list.all('auction:bid')).toEqual([]);

    const second = await makeCar(database.db, seller);
    const created = await asSeller.post('/api/auctions', { carId: second.id, startPrice: 2000 });
    expect(created.statusCode).toBe(201);
    expect((await list.next('list:new')).data).toMatchObject({ auctionId: created.json().id, status: 'live' });

    expect((await asSeller.post(`/api/auctions/${created.json().id}/cancel`)).statusCode).toBe(200);
    expect((await list.next('list:update', (data) => data.status === 'cancelled')).data.auctionId).toBe(
      created.json().id
    );

    await list.ask('list:unwatch');
    await placeBid(await signIn(h, bob), { amount: 1300 });
    await sleep(200);
    expect(list.all('list:update').filter((item) => item.data.currentPrice === 1300)).toEqual([]);
  });

  test('a page that stops watching an auction hears no more about it', async () => {
    const visitor = await watching(h.url);
    await visitor.ask('unwatch', { auctionId: auction.id });
    await placeBid(await signIn(h, alice), { amount: 1500 });
    await sleep(250);
    expect(visitor.all('auction:bid')).toEqual([]);
  });
});

describe('an auction ending reaches the people watching', () => {
  test('a sale: the page learns the outcome, the winner and the seller are told', async () => {
    const [asAlice, asSeller] = await Promise.all([signIn(h, alice), signIn(h, seller)]);
    await placeBid(asAlice, { amount: 1500 });
    const [visitor, winner, owner] = await Promise.all([
      watching(h.url),
      connect(h.url, { as: asAlice }),
      connect(h.url, { as: asSeller }),
    ]);

    await database.db
      .update(auctions)
      .set({ startsAt: new Date(Date.now() - 20_000), endsAt: new Date(Date.now() - 10) })
      .where(eq(auctions.id, auction.id));
    expect(await closeDueAuctions(database.db)).toEqual([auction.id]);

    expect((await visitor.next('auction:state')).data).toMatchObject({
      auctionId: auction.id,
      status: 'sold',
      hasWinner: true,
      currentPrice: 1500,
      bidsCount: 1,
    });
    expect((await winner.next('me:activity', (data) => data.kind === 'won')).data.auctionId).toBe(auction.id);
    expect((await owner.next('me:activity', (data) => data.kind === 'sold')).data.auctionId).toBe(auction.id);
    expect(JSON.stringify(visitor.received)).not.toContain(alice.id);
  });

  test('bought outright: the page shows it sold at once and the former leader is told', async () => {
    const withBuyNow = await makeAuction(database.db, await makeCar(database.db, seller), {
      startPrice: 1000,
      buyNowPrice: 5000,
    });
    const [asAlice, asBob] = await Promise.all([signIn(h, alice), signIn(h, bob)]);
    await asAlice.post('/api/bids', { auctionId: withBuyNow.id, amount: 1200 });
    const visitor = await connect(h.url);
    await visitor.ask('watch', { auctionId: withBuyNow.id });
    const former = await connect(h.url, { as: asAlice });

    expect((await asBob.post(`/api/auctions/${withBuyNow.id}/buy-now`)).statusCode).toBe(201);

    const state = await visitor.next('auction:state');
    expect(state.data).toMatchObject({
      status: 'sold',
      currentPrice: 5000,
      bidsCount: 2,
      buyNowPrice: null,
      bids: [{ amount: 5000, bidderTag: bidderTag(h.env.AUTH_SECRET, withBuyNow.id, bob.id) }],
    });
    expect(new Date(state.data.endsAt as string).getTime()).toBeLessThanOrEqual(Date.now());
    expect((await former.next('me:activity', (data) => data.kind === 'lost')).data.auctionId).toBe(withBuyNow.id);
  });

  test('the lifecycle job closes an auction at its end time, not at the next tick', async () => {
    const { db } = database;
    const visitor = await watching(h.url);

    // The job runs when it starts and then about once a second. An end time 1.4 s
    // after the start falls between two such runs: a job that only ticks would close
    // the auction some 600 ms late.
    const endsAt = new Date(Date.now() + 1_400);
    await db.update(auctions).set({ endsAt }).where(eq(auctions.id, auction.id));
    const stop = startScheduler(defaultTasks(db), silentLog);
    try {
      const closed = await visitor.next('auction:state', (data) => data.status === 'ended', 5_000);
      // From the end time to the browser: the timer, the close, the publish, the push.
      expect(closed.at - endsAt.getTime()).toBeGreaterThanOrEqual(0);
      expect(closed.at - endsAt.getTime()).toBeLessThan(300);
    } finally {
      await stop();
    }
  });

  test('the next deadline is the nearest opening or closing still ahead', async () => {
    const { db } = database;
    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() + ms);
    // The live auction from the setup ends in an hour.
    expect(await msUntilNextDeadline(db, now)).toBeCloseTo(auction.endsAt.getTime() - now.getTime(), -1);

    const upcoming = await makeAuction(db, await makeCar(db, seller), {
      status: 'upcoming',
      startsAt: at(5_000),
      endsAt: at(90 * 60_000),
    });
    expect(await msUntilNextDeadline(db, now)).toBe(5_000);

    // Suspended auctions are frozen and finished ones are done: neither is waited for.
    await db.update(auctions).set({ isSuspended: true }).where(eq(auctions.id, upcoming.id));
    await makeAuction(db, await makeCar(db, seller), { status: 'ended', endsAt: at(1_000) });
    expect(await msUntilNextDeadline(db, now)).toBeGreaterThan(50 * 60_000);

    // A deadline that already passed (held back while the marketplace is paused) is not "next".
    await db
      .update(auctions)
      .set({ startsAt: at(-20_000), endsAt: at(-10_000) })
      .where(eq(auctions.id, auction.id));
    expect(await msUntilNextDeadline(db, now)).toBeNull();
  });
});

describe('who may connect, and as whom', () => {
  test('a signed-in browser is recognised by its cookie; a visitor is not', async () => {
    const member = await connect(h.url, { as: await signIn(h, alice) });
    const visitor = await connect(h.url);
    expect(member.all('hello')[0]!.data).toMatchObject({ signedIn: true });
    expect(visitor.all('hello')[0]!.data).toMatchObject({ signedIn: false });
    expect(typeof visitor.all('hello')[0]!.data.serverTime).toBe('number');
  });

  test('a page on another site is refused, so it cannot listen with a visitor’s cookie', async () => {
    const asAlice = await signIn(h, alice);
    await expect(connect(h.url, { as: asAlice, origin: 'https://evil.example' })).rejects.toThrow();
    await expect(connect(h.url, { origin: 'https://evil.example' })).rejects.toThrow();
  });

  test('a cookie sent without a page origin is ignored', async () => {
    const script = await connect(h.url, { as: await signIn(h, alice), origin: null });
    expect(script.all('hello')[0]!.data).toMatchObject({ signedIn: false });
  });

  test('a forged or banned session connects as a visitor', async () => {
    const forged = await connect(h.url, { headers: { cookie: `ma_session=${'A'.repeat(43)}` } });
    expect(forged.all('hello')[0]!.data).toMatchObject({ signedIn: false });

    const asBob = await signIn(h, bob);
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, bob.id));
    const banned = await connect(h.url, { as: asBob });
    expect(banned.all('hello')[0]!.data).toMatchObject({ signedIn: false });
  });

  test('signing out, signing out everywhere and a ban end the open connection', async () => {
    const [asAlice, asBob, asSeller] = await Promise.all([signIn(h, alice), signIn(h, bob), signIn(h, seller)]);
    const [first, second, third, visitor] = await Promise.all([
      connect(h.url, { as: asAlice }),
      connect(h.url, { as: asBob }),
      connect(h.url, { as: asSeller }),
      connect(h.url),
    ]);

    // Nothing changed: the check leaves everyone connected.
    await h.app.realtime!.sockets.sweepSessions();
    await sleep(50);
    expect([first, second, third].every((item) => item.socket.connected)).toBe(true);

    expect((await asAlice.post('/api/auth/logout')).statusCode).toBe(200);
    // Signed out from another device.
    expect((await (await signIn(h, bob)).post('/api/auth/logout-all')).statusCode).toBe(200);
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, seller.id));
    await h.app.realtime!.sockets.sweepSessions();

    await until(() => ![first, second, third].some((item) => item.socket.connected), 'the connections to end');
    expect(visitor.socket.connected).toBe(true);
  });

  test('a signed-out connection no longer hears what is meant for the account', async () => {
    const asAlice = await signIn(h, alice);
    const stale = await connect(h.url, { as: asAlice });
    await asAlice.post('/api/auth/logout');
    await h.app.realtime!.sockets.sweepSessions();
    await until(() => !stale.socket.connected, 'the connection to end');

    await placeBid(await signIn(h, alice), { amount: 1500 });
    await sleep(250);
    expect(stale.all('me:activity')).toEqual([]);
  });

  test('requests are validated, counted and capped', async () => {
    const visitor = await connect(h.url);
    expect(await visitor.ask('watch', { auctionId: 'not-an-id' })).toEqual({ ok: false, code: 'INVALID_REQUEST' });
    expect(await visitor.ask('watch', null)).toEqual({ ok: false, code: 'INVALID_REQUEST' });
    expect(await visitor.ask('unwatch', { auctionId: 42 })).toEqual({ ok: false, code: 'INVALID_REQUEST' });

    // Watching the same auction twice is one watch.
    await visitor.ask('watch', { auctionId: auction.id });
    expect(await visitor.ask('watch', { auctionId: auction.id })).toMatchObject({ ok: true, viewers: 1 });

    const ids = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const other = await connect(h.url);
    for (const auctionId of ids) expect((await other.ask('watch', { auctionId })).ok).toBe(true);
    expect(await other.ask('watch', { auctionId: auction.id })).toEqual({ ok: false, code: 'TOO_MANY_ROOMS' });
    // Letting one go makes room again.
    await other.ask('unwatch', { auctionId: ids[0] });
    expect((await other.ask('watch', { auctionId: auction.id })).ok).toBe(true);
  });

  test('a connection that floods requests is dropped', async () => {
    const flooder = await connect(h.url);
    for (let i = 0; i < 60; i += 1) flooder.socket.emit('list:watch');
    await until(() => !flooder.socket.connected, 'the flooding connection to be dropped');
    // Others are not affected.
    expect((await (await connect(h.url)).ask('list:watch')).ok).toBe(true);
  });

  test('one address cannot hold more than its share of connections', async () => {
    const small = await startLive(database, { env: testEnv({ SOCKET_MAX_PER_ADDRESS: '2' }) });
    try {
      const first = await connect(small.url);
      await connect(small.url);
      await expect(connect(small.url)).rejects.toThrow('TOO_MANY_CONNECTIONS');
      // A closed connection gives its place back.
      first.close();
      await until(
        () =>
          connect(small.url).then(
            () => true,
            () => false
          ),
        'a place to free up'
      );
    } finally {
      closeSockets();
      await small.app.close();
    }
  });

  test('only websockets are served', async () => {
    await expect(connect(h.url, { transports: ['polling'] })).rejects.toThrow();
  });
});

describe('several API instances behave as one', () => {
  let other: LiveHarness;
  beforeAll(async () => {
    other = await startLive(database, {}, { presenceHeartbeatMs: 100 });
  });
  afterAll(async () => {
    await other.app.close();
  });

  test('a bid taken by one instance reaches a browser connected to the other, once', async () => {
    const [here, there] = await Promise.all([watching(h.url), watching(other.url)]);
    const asAlice = await signIn(other, alice);
    const account = await connect(h.url, { as: await signIn(h, alice) });

    expect((await asAlice.post('/api/bids', { auctionId: auction.id, amount: 1500 })).statusCode).toBe(201);

    await Promise.all([here.next('auction:bid'), there.next('auction:bid'), account.next('me:activity')]);
    await sleep(200);
    expect(here.all('auction:bid')).toHaveLength(1);
    expect(there.all('auction:bid')).toHaveLength(1);
    expect(account.all('me:activity')).toHaveLength(1);
    // Published exactly once, whichever instance did it.
    const rows = await database.db.select().from(outbox);
    expect(rows.every((row) => row.publishedAt !== null)).toBe(true);
  });

  test('many bids arrive in order, each once', async () => {
    const [here, there] = await Promise.all([watching(h.url), watching(other.url)]);
    const [asAlice, asBob] = await Promise.all([signIn(h, alice), signIn(other, bob)]);
    let price = 1000;
    for (let i = 0; i < 12; i += 1) {
      price = Math.ceil(price * 1.02) + 10;
      const res = await (i % 2 === 0 ? asAlice : asBob).post('/api/bids', { auctionId: auction.id, amount: price });
      expect(res.statusCode).toBe(201);
    }
    for (const socket of [here, there]) {
      await socket.next('auction:bid', (data) => data.bidsCount === 12);
      expect(socket.all('auction:bid').map((item) => item.data.bidsCount)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      ]);
    }
  });

  test('the viewer count adds up the browsers on every instance', async () => {
    const first = await watching(h.url);
    const second = await watching(other.url);
    const third = await watching(other.url);

    for (const socket of [first, second, third]) {
      await socket.next('auction:viewers', (data) => data.count === 3, 5_000);
    }
    // Someone arriving now is told the count straight away.
    const late = await connect(h.url);
    expect(await late.ask('watch', { auctionId: auction.id })).toMatchObject({ ok: true, viewers: 4 });

    third.close();
    late.close();
    await first.next('auction:viewers', (data) => data.count === 2, 5_000);
    await second.next('auction:viewers', (data) => data.count === 2, 5_000);
    expect(JSON.stringify(first.all('auction:viewers')[0]!.data)).toContain(auction.id);
  });
});

describe('the event queue', () => {
  test('an event that cannot be understood does not hold up the ones behind it', async () => {
    const visitor = await watching(h.url);
    await database.db.insert(outbox).values([
      { topic: 'bid.placed', payload: { nonsense: true } },
      { topic: 'never.heard.of.it', payload: {} },
    ]);
    await placeBid(await signIn(h, alice), { amount: 1500 });

    expect((await visitor.next('auction:bid')).data.currentPrice).toBe(1500);
    await until(
      async () => (await database.db.select().from(outbox).where(isNull(outbox.publishedAt))).length === 0,
      'the queue to drain'
    );
    expect(visitor.all('auction:bid')).toHaveLength(1);
  });

  test('events recorded while no instance was running are published when one starts', async () => {
    // Recorded by a writer that woke nobody: the trigger is bypassed for this insert.
    await database.db.transaction(async (tx) => {
      await tx.execute(`alter table outbox disable trigger outbox_notify_insert`);
      await tx.insert(outbox).values({ topic: 'auction.live', payload: { auctionId: auction.id, endsAt: 'x' } });
      await tx.execute(`alter table outbox enable trigger outbox_notify_insert`);
    });
    await sleep(150);
    expect(await database.db.select().from(outbox).where(isNull(outbox.publishedAt))).toHaveLength(1);

    const fresh = await startLive(database);
    try {
      await until(
        async () => (await database.db.select().from(outbox).where(isNull(outbox.publishedAt))).length === 0,
        'the backlog to be published'
      );
    } finally {
      await fresh.app.close();
    }
  });

  test('when the connection the events arrive on drops, it comes back and browsers are told to reload', async () => {
    const visitor = await watching(h.url);
    await database.db.execute(
      sql`select pg_terminate_backend(pid) from pg_stat_activity where pid <> pg_backend_pid() and query ilike 'listen %'`
    );
    // Whatever was announced meanwhile is lost, so the page is asked to load again...
    await visitor.next('resync', undefined, 15_000);
    // ...and from then on events flow as before.
    await placeBid(await signIn(h, alice), { amount: 1500 });
    expect((await visitor.next('auction:bid')).data.currentPrice).toBe(1500);
  });

  test('browsers are told to reload when the server asks for a resync', async () => {
    const visitor = await connect(h.url);
    h.app.realtime!.sockets.resync();
    expect(typeof (await visitor.next('resync')).data.serverTime).toBe('number');
  });

  test('published events are removed after the retention period; pending ones never', async () => {
    const { db } = database;
    const old = new Date(Date.now() - OUTBOX_RETENTION_MS - 60_000);
    await db.transaction(async (tx) => {
      await tx.execute(`alter table outbox disable trigger outbox_notify_insert`);
      await tx.insert(outbox).values([
        { topic: 'old.published', payload: {}, createdAt: old, publishedAt: old },
        { topic: 'recent.published', payload: {}, publishedAt: new Date() },
        { topic: 'old.pending', payload: {}, createdAt: old },
      ]);
      await tx.execute(`alter table outbox enable trigger outbox_notify_insert`);
    });
    await deletePublishedEvents(db);
    const left = await db.select({ topic: outbox.topic }).from(outbox);
    expect(left.map((row) => row.topic).sort()).toEqual(['old.pending', 'recent.published']);
  });
});
