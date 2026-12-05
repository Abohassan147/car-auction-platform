/**
 * Messages between the buyer and the seller of a deal: who may read and write them,
 * that a conversation belongs to one deal, and what the other side is told.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { auctions, deals, messages, outbox, users } from '../src/db/schema.ts';
import type { Auction, Deal, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { acceptOffer, cancelDeal, confirmDeal } from '../src/modules/money/deals.ts';
import { MESSAGE_MAX_LENGTH } from '../src/modules/messages/routes.ts';
import { toMessages, userRoom } from '../src/realtime/events.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let carol: User;
let admin: User;
let auction: Auction;
let deal: Deal;
let asSeller: Client;
let asBob: Client;

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});

async function bid(user: User, amount: number) {
  const result = await placeBid(database.db, { auctionId: auction.id, userId: user.id, amount, confirmedLarge: true });
  if (!result.ok) throw new Error(`Bid refused: ${result.code}`);
}

const latestDeal = async (): Promise<Deal> =>
  (await database.db.select().from(deals).where(eq(deals.auctionId, auction.id)).orderBy(deals.createdAt)).at(-1)!;

beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  [seller, alice, bob, carol, admin] = await Promise.all([
    makeAccount(db, { phone: '+972501111111' }),
    makeAccount(db, { phone: '+972502222222' }),
    makeAccount(db, { phone: '+972503333333' }),
    makeAccount(db),
    makeAccount(db, { role: 'admin' }),
  ]);
  auction = await makeAuction(db, await makeCar(db, seller), { startPrice: 20_000 });
  // Alice bids, Bob wins.
  await bid(alice, 21_000);
  await bid(bob, 30_000);
  await db
    .update(auctions)
    .set({ endsAt: new Date(Date.now() - 1000) })
    .where(eq(auctions.id, auction.id));
  await closeDueAuctions(db);
  deal = await latestDeal();
  [asSeller, asBob] = await Promise.all([signIn(h, seller), signIn(h, bob)]);
});

const send = (client: Client, text: string, extra: Record<string, unknown> = { auctionId: auction.id }) =>
  client.post('/api/messages', { text, ...extra });
const list = (client: Client, query = `auctionId=${auction.id}`) => client.get(`/api/messages?${query}`);

describe('a conversation', () => {
  test('the two sides write to each other and both see it in order', async () => {
    const first = await send(asBob, '  When can I see the car?  ');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      text: 'When can I see the car?',
      dealId: deal.id,
      auctionId: auction.id,
      senderId: { _id: bob.id, name: bob.name },
      receiverId: { _id: seller.id, name: seller.name },
    });
    expect(first.json()._id).toBe(first.json().id);
    expect((await send(asSeller, 'Tomorrow at six', { dealId: deal.id })).statusCode).toBe(201);

    for (const client of [asBob, asSeller]) {
      const res = await list(client);
      expect(res.statusCode).toBe(200);
      expect(res.json().items.map((m: { text: string }) => m.text)).toEqual([
        'When can I see the car?',
        'Tomorrow at six',
      ]);
      expect(res.json()).toMatchObject({ dealId: deal.id, canSend: true });
    }
    // Nothing about a person beyond their name and picture travels with a message.
    const body = JSON.stringify((await list(asBob)).json());
    expect(body).not.toContain(seller.email);
    expect(body).not.toContain('+97250');
  });

  test('nobody else can read or write it', async () => {
    await send(asBob, 'private');
    for (const outsider of [alice, carol]) {
      const client = await signIn(h, outsider);
      for (const query of [`auctionId=${auction.id}`, `dealId=${deal.id}`]) {
        const res = await list(client, query);
        expect([res.statusCode, res.json().code], `${outsider.id} ${query}`).toEqual([403, 'CHAT_UNAVAILABLE']);
      }
      expect((await send(client, 'let me in')).statusCode).toBe(403);
      expect((await send(client, 'let me in', { dealId: deal.id })).statusCode).toBe(403);
      expect((await client.get(`/api/messages/threads?auctionId=${auction.id}`)).statusCode).toBe(403);
      expect((await client.get(`/api/messages/contact?auctionId=${auction.id}`)).statusCode).toBe(403);
    }
    expect((await list(h.client())).statusCode).toBe(401);
    expect((await send(h.client(), 'hi')).statusCode).toBe(401);
    expect(await database.db.select().from(messages)).toHaveLength(1);
  });

  test("an administrator reads a deal's conversation by its id but does not take part", async () => {
    await send(asBob, 'he never showed up');
    const asAdmin = await signIn(h, admin);
    const res = await list(asAdmin, `dealId=${deal.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ canSend: false });
    expect(res.json().items).toHaveLength(1);
    expect((await list(asAdmin)).statusCode).toBe(403);
    expect((await send(asAdmin, 'hello', { dealId: deal.id })).statusCode).toBe(403);
  });

  test('refuses an empty or oversized message and one without a deal', async () => {
    for (const text of ['', '   ', 'x'.repeat(MESSAGE_MAX_LENGTH + 1)]) {
      expect((await send(asBob, text)).statusCode, JSON.stringify(text.slice(0, 5))).toBe(400);
    }
    expect((await send(asBob, 'x'.repeat(MESSAGE_MAX_LENGTH))).statusCode).toBe(201);
    expect((await asBob.post('/api/messages', { text: 'hi' })).statusCode).toBe(400);
    expect((await asBob.get('/api/messages')).statusCode).toBe(400);
    expect((await asBob.get('/api/messages?auctionId=not-an-id')).statusCode).toBe(400);
    // Line breaks stay; other control characters go.
    const res = await send(asBob, 'line one\nline\u0007 two');
    expect(res.json().text).toBe('line one\nline two');
  });

  test('there is no conversation before an auction is sold', async () => {
    const open = await makeAuction(database.db, await makeCar(database.db, seller));
    const res = await asSeller.get(`/api/messages?auctionId=${open.id}`);
    expect([res.statusCode, res.json().code]).toEqual([403, 'CHAT_UNAVAILABLE']);
    expect((await asSeller.post('/api/messages', { text: 'hi', auctionId: open.id })).statusCode).toBe(403);
  });
});

describe('the other side', () => {
  test('contact details are given while the sale is on, and withdrawn when it falls through', async () => {
    const forBob = await asBob.get(`/api/messages/contact?auctionId=${auction.id}`);
    expect(forBob.json()).toMatchObject({
      role: 'winner',
      contact: { _id: seller.id, name: seller.name, phone: seller.phone, email: seller.email },
    });
    const forSeller = await asSeller.get(`/api/messages/contact?auctionId=${auction.id}`);
    expect(forSeller.json()).toMatchObject({ role: 'seller', contact: { _id: bob.id, phone: bob.phone } });

    await send(asBob, 'before');
    await cancelDeal(database.db, deal.id, bob.id);
    expect((await asBob.get(`/api/messages/contact?auctionId=${auction.id}`)).json()).toEqual({
      role: 'winner',
      contact: null,
    });
    // What was written can still be read, and nothing can be added.
    const after = await list(asBob);
    expect(after.json()).toMatchObject({ canSend: false });
    expect(after.json().items).toHaveLength(1);
    const refused = await send(asBob, 'after');
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'CHAT_CLOSED']);
  });

  test('an unconfirmed phone number is not handed out', async () => {
    await database.db.update(users).set({ isPhoneVerified: false }).where(eq(users.id, seller.id));
    const res = await asBob.get(`/api/messages/contact?auctionId=${auction.id}`);
    expect(res.json().contact).toMatchObject({ name: seller.name, phone: null });
  });

  test("a seller with a second buyer has two conversations, and neither buyer sees the other's", async () => {
    await send(asBob, 'from bob');
    await cancelDeal(database.db, deal.id, bob.id);
    const offer = await latestDeal();
    expect(offer).toMatchObject({ state: 'offered', buyerUserId: alice.id });
    const asAlice = await signIn(h, alice);
    // An offer that was not taken yet connects nobody.
    expect((await list(asAlice)).statusCode).toBe(403);
    await acceptOffer(database.db, null, offer.id, alice);
    expect((await send(asAlice, 'from alice')).statusCode).toBe(201);

    expect((await list(asAlice)).json().items.map((m: { text: string }) => m.text)).toEqual(['from alice']);
    expect((await list(asBob)).json().items.map((m: { text: string }) => m.text)).toEqual(['from bob']);
    expect((await list(asAlice, `dealId=${deal.id}`)).statusCode).toBe(403);

    // The seller's default conversation is the newest deal; the other is picked by person.
    expect((await list(asSeller)).json().items.map((m: { text: string }) => m.text)).toEqual(['from alice']);
    const withBob = await list(asSeller, `auctionId=${auction.id}&withUserId=${bob.id}`);
    expect(withBob.json().items.map((m: { text: string }) => m.text)).toEqual(['from bob']);
    const threads = (await asSeller.get(`/api/messages/threads?auctionId=${auction.id}`)).json().items;
    expect(threads).toEqual([
      expect.objectContaining({
        _id: alice.id,
        dealId: offer.id,
        count: 1,
        user: expect.objectContaining({ name: alice.name }),
      }),
      expect.objectContaining({
        _id: bob.id,
        dealId: deal.id,
        count: 1,
        user: expect.objectContaining({ name: bob.name }),
      }),
    ]);
    // A reply goes to the buyer the seller picked, not to the newest one.
    const reply = await send(asSeller, 'to bob?', { auctionId: auction.id, receiverId: bob.id });
    expect([reply.statusCode, reply.json().code]).toEqual([409, 'CHAT_CLOSED']);
    const toAlice = await send(asSeller, 'to alice', { auctionId: auction.id, receiverId: alice.id });
    expect(toAlice.json()).toMatchObject({ dealId: offer.id, receiverId: { _id: alice.id } });
  });

  test('the conversation stays open after the sale is completed', async () => {
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    expect((await send(asBob, 'where is the spare key?')).statusCode).toBe(201);
  });
});

describe('telling the other side', () => {
  test('a message records an event that reaches both people and says nothing of the text', async () => {
    await database.db.delete(outbox);
    await send(asBob, 'a very private sentence');
    const rows = await database.db.select().from(outbox);
    expect(rows.map((row) => row.topic)).toEqual(['message.sent']);
    const told = toMessages('message.sent', rows[0]!.payload, 'secret');
    expect(told).toEqual([
      { room: userRoom(seller.id), event: 'me:message', data: { dealId: deal.id, auctionId: auction.id, mine: false } },
      { room: userRoom(bob.id), event: 'me:message', data: { dealId: deal.id, auctionId: auction.id, mine: true } },
    ]);
    expect(JSON.stringify(told)).not.toContain('private');
    expect(toMessages('message.sent', { dealId: deal.id }, 'secret')).toEqual([]);
  });

  test('the bell shows a new message to its receiver only', async () => {
    await send(asBob, 'one');
    await send(asBob, 'two');
    const forSeller = (await asSeller.get('/api/me/notifications')).json();
    const items = forSeller.items.filter((item: { type: string }) => item.type === 'message');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ dealId: deal.id, auctionId: auction.id, unread: true });
    const forBob = (await asBob.get('/api/me/notifications')).json();
    expect(forBob.items.filter((item: { type: string }) => item.type === 'message')).toHaveLength(0);
  });
});
