/**
 * Support tickets: who may open which kind, the conversation with the administrators,
 * what resolving one does, and that nobody sees a ticket that is not theirs. Covers
 * what server/test/ownershipAndTickets.test.js covered for the old server's tickets.
 */
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { OWNER_AUCTION_SELF_CANCEL_WINDOW_MS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { adminAuditLog, auctions, cars, deals, outbox, ticketMessages, tickets, uploads } from '../src/db/schema.ts';
import type { Auction, Car, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { MAX_OPEN_GENERAL_TICKETS } from '../src/modules/tickets/routes.ts';
import { toMessages, userRoom } from '../src/realtime/events.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, openTestDatabase, recordBid, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let buyer: User;
let admin: User;
let car: Car;
let auction: Auction;
let asSeller: Client;
let asBuyer: Client;
let asAdmin: Client;
let photo: Buffer;

const OLD = new Date(Date.now() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 60_000);

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
  photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#335577' } })
    .png()
    .toBuffer();
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  h.storage.objects.clear();
  [seller, buyer, admin] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db, { role: 'admin' })]);
  car = await makeCar(db, seller, { createdAt: OLD });
  // Listed long enough ago that the seller can no longer cancel it by themselves.
  auction = await makeAuction(db, car, { createdAt: OLD });
  [asSeller, asBuyer, asAdmin] = await Promise.all([signIn(h, seller), signIn(h, buyer), signIn(h, admin)]);
});

const open = (client: Client, body: Record<string, unknown>) => client.post('/api/tickets', body);
const stop = (reason = 'I sold it elsewhere') =>
  open(asSeller, { type: 'request_auction_stop', auctionId: auction.id, carId: car.id, reason });

describe('opening a ticket', () => {
  test('records the request and its first message', async () => {
    const res = await open(asBuyer, {
      type: 'fraud_or_scam',
      auctionId: auction.id,
      carId: car.id,
      reason: '  The mileage in the photos <b>does not</b> match  ',
    });
    expect(res.statusCode).toBe(201);
    const ticket = res.json();
    expect(ticket).toMatchObject({
      type: 'fraud_or_scam',
      status: 'open',
      reason: 'The mileage in the photos bdoes not/b match',
      userId: buyer.id,
      auctionId: { _id: auction.id, status: 'live' },
      carId: { _id: car.id, make: 'Toyota', model: 'Corolla' },
      attachments: [],
    });
    expect(ticket._id).toBe(ticket.id);
    const messages = await database.db.select().from(ticketMessages);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      ticketId: ticket.id,
      senderId: buyer.id,
      internal: false,
      body: ticket.reason,
    });
  });

  test('checks the body and the things it points at', async () => {
    const missing = '3f0e7c1a-1111-4222-8333-444455556666';
    const cases: [Record<string, unknown>, number][] = [
      [{ type: 'other' }, 400],
      [{ type: 'other', reason: '   ' }, 400],
      [{ type: 'nonsense', reason: 'x' }, 400],
      [{ type: 'other', reason: 'x', auctionId: 'not-an-id' }, 400],
      [{ type: 'other', reason: 'x', auctionId: missing }, 404],
      [{ type: 'other', reason: 'x', carId: missing }, 404],
      [{ type: 'other', reason: 'x', attachments: Array.from({ length: 6 }, () => missing) }, 400],
    ];
    for (const [body, status] of cases) {
      expect((await open(asBuyer, body)).statusCode, JSON.stringify(body)).toBe(status);
    }
    expect((await open(h.client(), { type: 'other', reason: 'x' })).statusCode).toBe(401);
    expect(await database.db.select().from(tickets)).toHaveLength(0);
  });

  test('only the seller may ask for their auction to be stopped or their car removed', async () => {
    for (const type of ['request_auction_stop', 'request_car_removal']) {
      const res = await open(asBuyer, { type, auctionId: auction.id, carId: car.id, reason: 'stop it' });
      expect([res.statusCode, res.json().code], type).toEqual([403, 'FORBIDDEN']);
      // Without saying which car, there is no owner to be.
      expect((await open(asSeller, { type, reason: 'which one?' })).statusCode, type).not.toBe(201);
    }
    expect((await stop()).statusCode).toBe(201);
    expect((await open(asSeller, { type: 'request_car_removal', carId: car.id, reason: 'remove it' })).statusCode).toBe(
      201
    );
  });

  test('a seller who can still cancel by themselves is told so instead', async () => {
    const fresh = await makeAuction(database.db, await makeCar(database.db, seller));
    const res = await open(asSeller, { type: 'request_auction_stop', auctionId: fresh.id, reason: 'changed my mind' });
    expect([res.statusCode, res.json().code]).toEqual([400, 'NO_TICKET_NEEDED']);
    // Once somebody has bid, cancelling takes an administrator, however new the auction.
    await recordBid(database.db, fresh, buyer, 1500);
    expect(
      (await open(asSeller, { type: 'request_auction_stop', auctionId: fresh.id, reason: 'changed my mind' }))
        .statusCode
    ).toBe(201);
    // Nothing to stop once it is over.
    await database.db.update(auctions).set({ status: 'ended' }).where(eq(auctions.id, auction.id));
    const over = await stop();
    expect([over.statusCode, over.json().code]).toEqual([400, 'AUCTION_NOT_CANCELLABLE']);
  });

  test('one open ticket of a kind per auction, and a few general ones', async () => {
    expect((await stop()).statusCode).toBe(201);
    const again = await stop('please');
    expect([again.statusCode, again.json().code]).toEqual([409, 'TICKET_EXISTS']);
    // Another kind on the same auction, and the same kind from someone else, are fine.
    expect((await open(asSeller, { type: 'other', auctionId: auction.id, reason: 'question' })).statusCode).toBe(201);
    expect((await open(asBuyer, { type: 'other', auctionId: auction.id, reason: 'question' })).statusCode).toBe(201);
    // Once the first is closed, a new one can be opened.
    await database.db.update(tickets).set({ status: 'rejected' }).where(eq(tickets.type, 'request_auction_stop'));
    expect((await stop('again')).statusCode).toBe(201);

    for (let i = 0; i < MAX_OPEN_GENERAL_TICKETS; i += 1) {
      expect((await open(asBuyer, { type: 'other', reason: `general ${i}` })).statusCode).toBe(201);
    }
    const tooMany = await open(asBuyer, { type: 'other', reason: 'one more' });
    expect([tooMany.statusCode, tooMany.json().code]).toEqual([409, 'TOO_MANY_TICKETS']);
  });

  test('takes the files its owner uploaded for it, and shows them through private links', async () => {
    const upload = async (client: Client, purpose = 'ticket_attachment') =>
      (await client.upload(`/api/media/upload?purpose=${purpose}`, photo, 'image/png')).json();
    const mine = await upload(asBuyer);
    const theirs = await upload(asSeller);
    const wrongKind = await upload(asBuyer, 'car_image');
    for (const attachments of [[theirs.key], [wrongKind.key], [{ key: theirs.id }]]) {
      const res = await open(asBuyer, { type: 'other', reason: 'see attached', attachments });
      expect([res.statusCode, res.json().code]).toEqual([400, 'INVALID_UPLOAD']);
    }
    expect(await database.db.select().from(tickets)).toHaveLength(0);

    // The upload form sends back the key it was given, as a string or as { key }.
    const res = await open(asBuyer, { type: 'other', reason: 'see attached', attachments: [{ key: mine.key }] });
    expect(res.statusCode).toBe(201);
    const [attachment] = res.json().attachments;
    expect(attachment).toMatchObject({ id: mine.id, key: mine.id, contentType: 'image/webp' });
    expect(JSON.stringify(res.json())).not.toContain('private/');
    const file = await h.client(undefined).get(attachment.url.replace('http://localhost:5002', ''));
    expect([file.statusCode, file.headers['content-type']]).toEqual([200, 'image/webp']);
    const [row] = await database.db.select().from(uploads).where(eq(uploads.id, mine.id));
    expect(row!.attachedAt).not.toBeNull();
    // The administrator gets a link too; the owner's list does not carry files at all.
    const forAdmin = (await asAdmin.get(`/api/admin/tickets/${res.json().id}`)).json();
    expect(forAdmin.ticket.attachments[0].url).toContain(`/file/${mine.id}?`);
    expect((await asBuyer.get('/api/tickets/me')).json().items[0].attachments).toEqual([]);
  });

  test('a sale that did not go through is reported on its deal, not as a ticket', async () => {
    const res = await open(asBuyer, { type: 'no_completion_of_deal', auctionId: auction.id, reason: 'no show' });
    expect([res.statusCode, res.json().code]).toEqual([400, 'USE_DEAL_ROOM']);

    const report = (client: Client, reason = 'The seller stopped answering my calls') =>
      client.post(`/api/auctions/${auction.id}/reports/no-completion`, { reason });
    // Nothing to report while the auction runs.
    expect([(await report(asBuyer)).statusCode, (await report(asBuyer)).json().code]).toEqual([409, 'NO_OPEN_DEAL']);

    await placeBid(database.db, { auctionId: auction.id, userId: buyer.id, amount: 2000, confirmedLarge: true });
    await database.db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(database.db);
    expect((await report(asAdmin)).statusCode).toBe(409);
    expect((await report(asBuyer, 'short')).statusCode).toBe(400);
    const ok = await report(asBuyer);
    expect(ok.statusCode).toBe(201);
    const [deal] = await database.db.select().from(deals);
    expect(ok.json()).toEqual({ ok: true, dealId: deal!.id, state: 'disputed' });
    expect(deal).toMatchObject({ state: 'disputed', reportedBy: buyer.id });
    expect(await database.db.select().from(tickets)).toHaveLength(0);
  });
});

describe("the owner's view", () => {
  test("lists their own tickets, newest activity first, and nobody else's", async () => {
    const first = (await open(asBuyer, { type: 'other', reason: 'first' })).json();
    const second = (await open(asBuyer, { type: 'fraud_or_scam', auctionId: auction.id, reason: 'second' })).json();
    await stop();
    await asBuyer.post(`/api/tickets/${first.id}/reply`, { message: 'any news?' });

    const res = await asBuyer.get('/api/tickets/me');
    expect(res.json()).toMatchObject({ total: 2, page: 1, pages: 1 });
    expect(res.json().items.map((t: { id: string }) => t.id)).toEqual([first.id, second.id]);
    expect(res.json().items[1].auctionId).toMatchObject({ _id: auction.id });
    expect(res.json().items[0].lastMessage).toMatchObject({ body: 'any news?', internal: false });
    expect((await asBuyer.get('/api/tickets/me?limit=1&page=2')).json().items.map((t: { id: string }) => t.id)).toEqual(
      [second.id]
    );
    expect((await h.client().get('/api/tickets/me')).statusCode).toBe(401);
  });

  test("someone else's ticket looks like one that does not exist", async () => {
    const ticket = (await stop()).json();
    for (const res of [
      await asBuyer.get(`/api/tickets/${ticket.id}`),
      await asBuyer.post(`/api/tickets/${ticket.id}/reply`, { message: 'hello' }),
      await asBuyer.get('/api/tickets/3f0e7c1a-1111-4222-8333-444455556666'),
    ]) {
      expect([res.statusCode, res.json().code]).toEqual([404, 'TICKET_NOT_FOUND']);
    }
    // An ordinary user has no way into the administrators' routes.
    for (const res of [
      await asSeller.get('/api/admin/tickets'),
      await asSeller.get(`/api/admin/tickets/${ticket.id}`),
      await asSeller.post(`/api/admin/tickets/${ticket.id}/reply`, { message: 'hi' }),
      await asSeller.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'resolved' }),
    ]) {
      expect(res.statusCode).toBe(403);
    }
    expect((await database.db.select().from(ticketMessages)).map((m) => m.body)).toEqual(['I sold it elsewhere']);
    expect((await getAuction(database.db, auction.id)).status).toBe('live');
  });
});

describe('the conversation', () => {
  test('staff answer, add notes for themselves, and the owner never sees the notes', async () => {
    const ticket = (await stop()).json();
    await database.db.delete(outbox);
    const res = await asAdmin.post(`/api/admin/tickets/${ticket.id}/reply`, {
      message: 'Why do you want to stop it?',
      internalNote: 'Third request from this seller',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().messages.map((m: { internal: boolean }) => m.internal)).toEqual([false, true]);
    // A first answer from staff puts the ticket in review.
    expect(res.json().ticket).toMatchObject({ status: 'in_review', userId: { _id: seller.id, email: seller.email } });

    const forOwner = (await asSeller.get(`/api/tickets/${ticket.id}`)).json();
    expect(forOwner.messages.map((m: { body: string }) => m.body)).toEqual([
      'I sold it elsewhere',
      'Why do you want to stop it?',
    ]);
    expect(forOwner.messages[1].senderId).toEqual({ _id: admin.id, id: admin.id, name: admin.name, role: 'admin' });
    expect(JSON.stringify(forOwner)).not.toContain('Third request');
    expect(JSON.stringify(forOwner)).not.toContain(admin.email);
    // The note was the last thing written, and is not the owner's "last message".
    expect(forOwner.ticket.lastMessage).toBeNull();
    expect((await asSeller.get('/api/tickets/me')).json().items[0].lastMessage).toBeNull();

    const forAdmin = (await asAdmin.get(`/api/admin/tickets/${ticket.id}`)).json();
    expect(forAdmin.messages).toHaveLength(3);
    expect(forAdmin.ticket.lastMessage).toMatchObject({ body: 'Third request from this seller', internal: true });
    const listed = (await asAdmin.get('/api/admin/tickets')).json();
    expect(listed).toMatchObject({ total: 1 });
    expect(listed.items[0]).toMatchObject({ userId: { name: seller.name }, auctionId: { _id: auction.id } });

    // The owner is told there is an answer; a note tells nobody.
    const events = await database.db.select().from(outbox);
    expect(events.map((e) => e.topic)).toEqual(['ticket.updated']);
    expect(toMessages('ticket.updated', events[0]!.payload, 'secret')).toEqual([
      { room: userRoom(seller.id), event: 'me:ticket', data: { ticketId: ticket.id } },
    ]);
    const audit = await database.db.select().from(adminAuditLog);
    expect(audit[0]).toMatchObject({ action: 'reply_service_ticket', actorId: admin.id, targetId: ticket.id });

    // A note on its own tells the owner nothing; an answer on its own does.
    await database.db.delete(outbox);
    await asAdmin.post(`/api/admin/tickets/${ticket.id}/reply`, { internalNote: 'Still waiting for the seller' });
    expect(await database.db.select().from(outbox)).toHaveLength(0);
    await asAdmin.post(`/api/admin/tickets/${ticket.id}/reply`, { message: 'Any update?' });
    expect((await database.db.select().from(outbox)).map((e) => e.topic)).toEqual(['ticket.updated']);
  });

  test('a reply from the owner moves a waiting ticket back into review; a closed one takes none', async () => {
    const ticket = (await stop()).json();
    expect(
      (await asAdmin.post(`/api/admin/tickets/${ticket.id}/reply`, { message: '', internalNote: '' })).statusCode
    ).toBe(400);
    await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'waiting_for_user' });
    const reply = await asSeller.post(`/api/tickets/${ticket.id}/reply`, { message: 'Here is the answer' });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().message).toMatchObject({
      body: 'Here is the answer',
      internal: false,
      senderId: { _id: seller.id },
    });
    expect(reply.json().ticket.status).toBe('in_review');
    expect((await asSeller.post(`/api/tickets/${ticket.id}/reply`, { message: '  ' })).statusCode).toBe(400);

    await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, {
      status: 'rejected',
      resolutionNote: 'Bids are in',
    });
    const closed = await asSeller.post(`/api/tickets/${ticket.id}/reply`, { message: 'but' });
    expect([closed.statusCode, closed.json().code]).toEqual([400, 'TICKET_CLOSED']);
    expect((await asSeller.get(`/api/tickets/${ticket.id}`)).json().ticket).toMatchObject({
      status: 'rejected',
      resolutionNote: 'Bids are in',
    });
    // The rejected request did nothing to the auction.
    expect((await getAuction(database.db, auction.id)).status).toBe('live');
  });
});

describe('resolving', () => {
  test('a request to stop an auction cancels it', async () => {
    await recordBid(database.db, auction, buyer, 1500);
    const ticket = (await stop()).json();
    const res = await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, {
      status: 'approved',
      resolutionNote: 'ok',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'resolved', resolutionNote: 'ok', auctionId: { status: 'cancelled' } });
    expect((await getAuction(database.db, auction.id)).status).toBe('cancelled');
    const [stored] = await database.db.select().from(tickets);
    expect(stored).toMatchObject({ resolvedBy: admin.id });
    const audit = await database.db.select().from(adminAuditLog);
    expect(audit.at(-1)).toMatchObject({
      action: 'update_ticket_status',
      metadata: { status: 'resolved', statusBefore: 'open', effect: 'auction_cancelled' },
    });
    // Saying "resolved" again does not act twice.
    expect((await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'resolved' })).statusCode).toBe(
      200
    );
    // Reopening clears who resolved it.
    await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'open' });
    expect((await database.db.select().from(tickets))[0]).toMatchObject({ status: 'open', resolvedBy: null });
  });

  test('a request to remove a car removes it and cancels its open auction', async () => {
    const ticket = (await open(asSeller, { type: 'request_car_removal', carId: car.id, reason: 'remove' })).json();
    expect((await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'resolved' })).statusCode).toBe(
      200
    );
    const [stored] = await database.db.select().from(cars);
    expect(stored!.deletedAt).not.toBeNull();
    expect((await getAuction(database.db, auction.id)).status).toBe('cancelled');
  });

  test('resolving a report or a question touches neither the auction nor the car', async () => {
    for (const type of ['fraud_or_scam', 'incorrect_car_details', 'other']) {
      const ticket = (
        await open(asBuyer, { type, auctionId: auction.id, carId: car.id, reason: 'look at this' })
      ).json();
      expect((await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'resolved' })).statusCode).toBe(
        200
      );
    }
    expect((await getAuction(database.db, auction.id)).status).toBe('live');
    expect((await database.db.select().from(cars))[0]!.deletedAt).toBeNull();
  });

  test('when the request can no longer be carried out, the ticket stays open', async () => {
    const ticket = (await open(asSeller, { type: 'request_car_removal', carId: car.id, reason: 'remove' })).json();
    await database.db.update(cars).set({ status: 'sold' }).where(eq(cars.id, car.id));
    const res = await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'resolved' });
    expect([res.statusCode, res.json().code]).toEqual([403, 'CAR_SOLD']);
    expect((await database.db.select().from(tickets))[0]!.status).toBe('open');
    expect((await asAdmin.patch(`/api/admin/tickets/${ticket.id}/status`, { status: 'nonsense' })).statusCode).toBe(
      400
    );
  });
});
