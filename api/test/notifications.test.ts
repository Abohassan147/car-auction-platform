/**
 * Emails and texts about auctions and deals: which events tell whom, that nothing is
 * said twice or to someone who turned it off, and what happens when a send fails.
 * Also the papers of a deal, which travel the same road as the rest of the deal room.
 */
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { apiLogs, auctions, dealDocuments, deals, notifications, outbox, uploads, users } from '../src/db/schema.ts';
import type { Auction, Deal, User } from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { acceptOffer, cancelDeal, confirmDeal, reportDeal } from '../src/modules/money/deals.ts';
import { MAX_DEAL_DOCUMENTS } from '../src/modules/money/routes.ts';
import {
  MAX_SEND_ATTEMPTS,
  MESSAGE_QUIET_MS,
  OUTBID_QUIET_MS,
  STALE_EVENT_MS,
  planNotifications,
  queueFromOutbox,
  sendDueNotifications,
} from '../src/modules/notifications/queue.ts';
import { NOTIFICATION_KINDS, notificationEmail, notificationSms } from '../src/modules/notifications/texts.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let alice: User;
let bob: User;
let auction: Auction;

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
  h.clearMessages();
  h.failEmail = false;
  h.failSms = false;
  h.storage.objects.clear();
  [seller, alice, bob] = await Promise.all([
    makeAccount(db, { phone: '+972501111111', preferredLanguage: 'en' }),
    makeAccount(db, { phone: '+972502222222', preferredLanguage: 'ar' }),
    makeAccount(db, { phone: '+972503333333', preferredLanguage: 'he' }),
  ]);
  auction = await makeAuction(db, await makeCar(db, seller, { year: 2019 }), { startPrice: 20_000 });
});

async function bid(user: User, amount: number) {
  const result = await placeBid(database.db, { auctionId: auction.id, userId: user.id, amount, confirmedLarge: true });
  if (!result.ok) throw new Error(result.code);
}
async function close() {
  await database.db
    .update(auctions)
    .set({ endsAt: new Date(Date.now() - 1000) })
    .where(eq(auctions.id, auction.id));
  await closeDueAuctions(database.db);
}
const latestDeal = async (): Promise<Deal> =>
  (await database.db.select().from(deals).where(eq(deals.auctionId, auction.id)).orderBy(deals.createdAt)).at(-1)!;

/** What the periodic job does. */
async function deliver(now = new Date()) {
  await queueFromOutbox(database.db, now);
  return sendDueNotifications(h.app.notifier, now);
}
const queued = () => database.db.select().from(notifications).orderBy(notifications.id);
const mailTo = (user: User) => h.emails.filter((message) => message.to === user.email);
const textsTo = (user: User) => h.texts.filter((message) => message.to === user.phone);

describe('who is told what', () => {
  const at = new Date('2026-06-01T10:00:00Z');
  const plan = (topic: string, payload: unknown, eventId = 7) =>
    planNotifications(topic, payload, eventId, at).map((n) => `${n.kind}/${n.channel}/${n.userId}`);

  test('a bid tells the bidder it passed, not the one who is now leading', () => {
    expect(plan('bid.placed', { auctionId: 'a', leaderUserId: 'new', previousBidderUserId: 'old' })).toEqual([
      'outbid/email/old',
    ]);
    // The same bidder raising their own maximum, or a first bid, passes nobody.
    expect(plan('bid.placed', { auctionId: 'a', leaderUserId: 'same', previousBidderUserId: 'same' })).toEqual([]);
    expect(plan('bid.placed', { auctionId: 'a', leaderUserId: 'first', previousBidderUserId: null })).toEqual([]);
  });

  test('the end of an auction tells the winner by email and text, and the seller by email', () => {
    const closed = { auctionId: 'a', winnerUserId: 'w', sellerUserId: 's' };
    expect(plan('auction.closed', { ...closed, status: 'sold' })).toEqual(['won/email/w', 'won/sms/w', 'sold/email/s']);
    expect(plan('auction.closed', { ...closed, winnerUserId: null, status: 'ended' })).toEqual(['unsold/email/s']);
    expect(plan('auction.closed', { ...closed, status: 'cancelled' })).toEqual([]);
  });

  test('the bidders who did not win are told, and so are the bidders of a cancelled auction', () => {
    const closed = { auctionId: 'a', winnerUserId: 'w', sellerUserId: 's', loserUserIds: ['x', 'y', 'x', 'w', 's'] };
    expect(plan('auction.closed', { ...closed, status: 'sold' })).toEqual([
      'won/email/w',
      'won/sms/w',
      'sold/email/s',
      'lost/email/x',
      'lost/email/y',
    ]);
    // A reserve that was not met: nobody won, and everyone who bid hears it is over.
    expect(plan('auction.closed', { ...closed, winnerUserId: null, status: 'ended' })).toEqual([
      'unsold/email/s',
      'lost/email/x',
      'lost/email/y',
      'lost/email/w',
    ]);
    expect(plan('auction.cancelled', { auctionId: 'a', sellerUserId: 's', bidderUserIds: ['x', 'y', 's'] })).toEqual([
      'auction_cancelled/email/x',
      'auction_cancelled/email/y',
    ]);
    expect(plan('auction.cancelled', { auctionId: 'a', sellerUserId: 's' })).toEqual([]);
    // A new listing an administrator approved, or turned down, is news for its seller.
    expect(plan('auction.approved', { auctionId: 'a', sellerUserId: 's' })).toEqual(['listing_approved/email/s']);
    expect(plan('auction.cancelled', { auctionId: 'a', sellerUserId: 's', reviewRejected: true })).toEqual([
      'listing_rejected/email/s',
    ]);
  });

  test('a deal tells the people it concerns, and never the one who caused the news', () => {
    const deal = { dealId: 'd', auctionId: 'a', buyerUserId: 'b', sellerUserId: 's' };
    expect(plan('deal.updated', { ...deal, state: 'offered', secondChance: true })).toEqual([
      'deal_offer/email/b',
      'deal_offer/sms/b',
    ]);
    expect(plan('deal.updated', { ...deal, state: 'pending', secondChance: true })).toEqual([
      'deal_offer_accepted/email/s',
    ]);
    // The deal that opens when an auction is sold was already announced as "won" and "sold".
    expect(plan('deal.updated', { ...deal, state: 'pending', secondChance: false })).toEqual([]);
    // One side confirming is news for the other, who has until the deadline to answer.
    expect(plan('deal.updated', { ...deal, state: 'pending', buyerConfirmed: true })).toEqual([
      'deal_confirm_waiting/email/s',
    ]);
    expect(plan('deal.updated', { ...deal, state: 'pending', sellerConfirmed: true, secondChance: true })).toEqual([
      'deal_confirm_waiting/email/b',
    ]);
    expect(plan('deal.updated', { ...deal, state: 'disputed', reportedBy: 'b' })).toEqual(['deal_disputed/email/s']);
    expect(plan('deal.updated', { ...deal, state: 'completed' })).toEqual([
      'deal_completed/email/b',
      'deal_completed/email/s',
    ]);
    expect(plan('deal.updated', { ...deal, state: 'cancelled' })).toEqual([
      'deal_cancelled/email/b',
      'deal_cancelled/email/s',
    ]);
    expect(plan('deal.updated', { ...deal, state: 'declined' })).toEqual([]);
    // A paper added to the deal room is not worth an email.
    expect(plan('deal.updated', { ...deal, state: 'completed', quiet: true })).toEqual([]);
  });

  test('messages, tickets and verification tell their one reader', () => {
    expect(plan('message.sent', { dealId: 'd', auctionId: 'a', senderUserId: 's', receiverUserId: 'r' })).toEqual([
      'message/email/r',
    ]);
    expect(plan('ticket.updated', { ticketId: 't', userId: 'u' })).toEqual(['ticket_update/email/u']);
    expect(plan('fee.failed', { feeId: 'f', userId: 'u' })).toEqual(['fee_failed/email/u']);
    expect(plan('verification.decided', { userId: 'u', status: 'approved' })).toEqual([
      'verification_approved/email/u',
    ]);
    expect(plan('verification.decided', { userId: 'u', status: 'rejected' })).toEqual([
      'verification_rejected/email/u',
    ]);
    expect(plan('auction.created', { auctionId: 'a', status: 'live' })).toEqual([]);
    expect(plan('bid.placed', { nonsense: true })).toEqual([]);
    expect(plan('unknown.topic', {})).toEqual([]);
  });

  test('keys make repeated news one notification and separate news two', () => {
    const key = (topic: string, payload: unknown, eventId: number, when = at) =>
      planNotifications(topic, payload, eventId, when).map((n) => n.dedupeKey);
    const outbid = { auctionId: 'a', leaderUserId: 'new', previousBidderUserId: 'old' };
    expect(key('bid.placed', outbid, 1)).toEqual(key('bid.placed', outbid, 2));
    expect(key('bid.placed', outbid, 1)).not.toEqual(
      key('bid.placed', outbid, 3, new Date(at.getTime() + OUTBID_QUIET_MS))
    );
    expect(key('bid.placed', outbid, 1)).not.toEqual(key('bid.placed', { ...outbid, auctionId: 'other' }, 1));
    const message = { dealId: 'd', auctionId: 'a', receiverUserId: 'r' };
    expect(key('message.sent', message, 1)).toEqual(key('message.sent', message, 2));
    expect(key('message.sent', message, 1)).not.toEqual(
      key('message.sent', message, 3, new Date(at.getTime() + MESSAGE_QUIET_MS))
    );
    const completed = { dealId: 'd', auctionId: 'a', buyerUserId: 'b', sellerUserId: 's', state: 'completed' };
    expect(key('deal.updated', completed, 1)).toEqual(key('deal.updated', completed, 2));
    // Two different auctions closing are two pieces of news.
    const closed = { status: 'sold', winnerUserId: 'w', sellerUserId: 's' };
    expect(key('auction.closed', { ...closed, auctionId: 'a' }, 1)).not.toEqual(
      key('auction.closed', { ...closed, auctionId: 'b' }, 2)
    );
  });

  test('every kind has a text in every language, with the link and without markup from a name', () => {
    const facts = { car: '2019 Toyota <b>Corolla</b>', price: 76_000, link: 'https://app.example.test/deals/1' };
    for (const kind of NOTIFICATION_KINDS) {
      for (const language of ['en', 'he', 'ar'] as const) {
        const email = notificationEmail(kind, language, 'to@example.test', facts);
        expect(email.subject.length, `${kind}/${language}`).toBeGreaterThan(5);
        expect(email.text).toContain(facts.link);
        expect(email.html).toContain(`href="${facts.link}"`);
        expect(email.html).not.toContain('<b>');
        expect(email.html).toContain(`dir="${language === 'en' ? 'ltr' : 'rtl'}"`);
        expect(notificationSms(kind, language, facts)).toContain(facts.link);
      }
    }
    expect(notificationEmail('won', 'en', 'to@example.test', facts).text).toContain('₪76,000');
  });
});

describe('from an event to a message', () => {
  test('bidding and winning reach the right people in their own language', async () => {
    await bid(alice, 21_000);
    await bid(bob, 30_000);
    expect(await deliver()).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(mailTo(alice).map((m) => m.subject)).toEqual(['هناك مزايدة أعلى من مزايدتك على 2019 Toyota Corolla']);
    expect(mailTo(alice)[0]!.text).toContain(`${h.env.CLIENT_URL}/auctions/${auction.id}`);
    expect(mailTo(bob)).toHaveLength(0);

    h.clearMessages();
    await close();
    expect(await deliver()).toEqual({ sent: 4, skipped: 0, failed: 0 });
    const deal = await latestDeal();
    // The bidder who was passed hears that it is over, with a link back to the auction.
    expect(mailTo(alice).map((m) => m.subject)).toEqual(['انتهى مزاد 2019 Toyota Corolla']);
    expect(mailTo(alice)[0]!.text).toContain(`${h.env.CLIENT_URL}/auctions/${auction.id}`);
    expect(textsTo(alice)).toHaveLength(0);
    expect(mailTo(bob).map((m) => m.subject)).toEqual(['זכית במכרז על 2019 Toyota Corolla']);
    expect(mailTo(bob)[0]!.text).toContain('₪30,000');
    expect(mailTo(bob)[0]!.text).toContain(`${h.env.CLIENT_URL}/deals/${deal.id}`);
    expect(textsTo(bob)).toHaveLength(1);
    expect(textsTo(bob)[0]!.body).toContain(`/deals/${deal.id}`);
    expect(mailTo(seller).map((m) => m.subject)).toEqual(['Your 2019 Toyota Corolla was sold']);
    expect(textsTo(seller)).toHaveLength(0);

    // Nothing is said twice, however often the job runs.
    h.clearMessages();
    expect(await deliver()).toEqual({ sent: 0, skipped: 0, failed: 0 });
    expect(h.emails).toHaveLength(0);
    expect((await database.db.select().from(outbox)).every((event) => event.notifiedAt !== null)).toBe(true);
    const logged = await database.db.select().from(apiLogs);
    expect(logged.map((row) => [row.service, row.status]).sort()).toEqual([
      ['email', 'success'],
      ['email', 'success'],
      ['email', 'success'],
      ['email', 'success'],
      ['sms', 'success'],
    ]);
  });

  test('a bidding war sends one "outbid" email, not one per bid', async () => {
    await bid(alice, 21_000);
    await bid(bob, 22_000);
    await bid(alice, 23_000);
    await bid(bob, 24_000);
    await bid(alice, 25_000);
    await deliver();
    expect(mailTo(alice)).toHaveLength(1);
    expect(mailTo(bob)).toHaveLength(1);
  });

  test('a deal that falls through, an offer, and a report each tell their readers', async () => {
    await bid(alice, 21_000);
    await bid(bob, 30_000);
    await close();
    await deliver();
    h.clearMessages();

    await cancelDeal(database.db, (await latestDeal()).id, bob.id);
    await deliver();
    // Both sides of the cancelled deal, and the next bidder is offered the car.
    expect(mailTo(bob).map((m) => m.subject)).toEqual(['מכירת 2019 Toyota Corolla לא יצאה לפועל']);
    expect(mailTo(seller).map((m) => m.subject)).toEqual(['The sale of 2019 Toyota Corolla did not go through']);
    expect(mailTo(alice).map((m) => m.subject)).toEqual(['السيارة 2019 Toyota Corolla معروضة عليك']);
    expect(mailTo(alice)[0]!.text).toContain('₪21,000');
    expect(textsTo(alice)).toHaveLength(1);

    h.clearMessages();
    const offer = await latestDeal();
    await acceptOffer(database.db, null, offer.id, alice);
    await deliver();
    expect(mailTo(seller).map((m) => m.subject)).toEqual(['A new buyer for your 2019 Toyota Corolla']);
    expect(mailTo(alice)).toHaveLength(0);

    h.clearMessages();
    await confirmDeal(database.db, offer.id, alice.id);
    await deliver();
    // One side confirming is told to the other, who must answer before the deadline;
    // "accepted" is not repeated.
    expect(mailTo(seller).map((m) => m.subject)).toEqual(['The other side confirmed the sale of 2019 Toyota Corolla']);
    expect(mailTo(alice)).toHaveLength(0);
    h.clearMessages();
    await reportDeal(database.db, offer.id, seller.id, 'The buyer does not answer the phone');
    await deliver();
    expect(h.emails.map((m) => m.to)).toEqual([alice.email]);
    expect(h.emails[0]!.subject).toContain('2019 Toyota Corolla');
  });

  test('a message is announced once an hour per conversation, without its text', async () => {
    await bid(bob, 30_000);
    await close();
    await deliver();
    h.clearMessages();
    const asBob = await signIn(h, bob);
    await asBob.post('/api/messages', { auctionId: auction.id, text: 'a very private sentence' });
    await asBob.post('/api/messages', { auctionId: auction.id, text: 'and another one' });
    await deliver();
    expect(mailTo(seller)).toHaveLength(1);
    expect(mailTo(seller)[0]!.subject).toBe('New message about 2019 Toyota Corolla');
    expect(JSON.stringify(h.emails)).not.toContain('private');
    expect(mailTo(bob)).toHaveLength(0);
  });

  test('old events are not announced after the fact', async () => {
    await bid(alice, 21_000);
    await bid(bob, 30_000);
    const late = new Date(Date.now() + STALE_EVENT_MS + 60_000);
    expect(await queueFromOutbox(database.db, late)).toBeGreaterThan(0);
    expect(await queued()).toHaveLength(0);
    expect(await queueFromOutbox(database.db, late)).toBe(0);
  });
});

describe('who is not sent to', () => {
  async function wonByBob() {
    await bid(bob, 30_000);
    await close();
  }

  test('a user who turned a channel off', async () => {
    const asBob = await signIn(h, bob);
    const prefs = await asBob.put('/api/account/preferences', { smsNotifications: false });
    expect(prefs.json()).toMatchObject({ smsNotifications: false, emailNotifications: true });
    expect((await asBob.get('/api/account/preferences')).json()).toMatchObject({
      smsNotifications: false,
      emailNotifications: true,
    });
    await wonByBob();
    expect(await deliver()).toEqual({ sent: 2, skipped: 1, failed: 0 });
    expect(textsTo(bob)).toHaveLength(0);
    expect(mailTo(bob)).toHaveLength(1);

    await asBob.put('/api/account/preferences', { emailNotifications: false, preferredLanguage: 'en' });
    const [stored] = await database.db.select().from(users).where(eq(users.id, bob.id));
    expect(stored).toMatchObject({ emailNotifications: false, smsNotifications: false, preferredLanguage: 'en' });
    expect((await asBob.put('/api/account/preferences', { emailNotifications: 'no' })).statusCode).toBe(400);
  });

  test('an unconfirmed address or number, a banned or removed account', async () => {
    await wonByBob();
    await database.db.update(users).set({ isPhoneVerified: false }).where(eq(users.id, bob.id));
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, seller.id));
    expect(await deliver()).toEqual({ sent: 1, skipped: 2, failed: 0 });
    expect(h.emails.map((m) => m.to)).toEqual([bob.email]);
    expect(h.texts).toHaveLength(0);
    const rows = await queued();
    expect(rows.filter((row) => row.status === 'skipped')).toHaveLength(2);
  });

  test('an address that cannot receive mail', async () => {
    const strict = await createHarness(database.db, { canReceiveMail: async (domain) => domain !== 'example.test' });
    try {
      await wonByBob();
      await queueFromOutbox(database.db);
      const result = await sendDueNotifications(strict.app.notifier);
      expect(result).toEqual({ sent: 1, skipped: 2, failed: 0 });
      expect(strict.emails).toHaveLength(0);
      expect(strict.texts).toHaveLength(1);
    } finally {
      await strict.app.close();
    }
  });
});

describe('when a send fails', () => {
  test('it is tried again later, a limited number of times, and holds nothing else up', async () => {
    await bid(bob, 30_000);
    await close();
    h.failEmail = true;
    const start = new Date();
    expect(await deliver(start)).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(h.texts).toHaveLength(1);
    let rows = await queued();
    expect(rows.filter((row) => row.channel === 'email').map((row) => [row.status, row.attempts])).toEqual([
      ['pending', 1],
      ['pending', 1],
    ]);
    // Not again straight away.
    expect(await sendDueNotifications(h.app.notifier, new Date(start.getTime() + 30_000))).toEqual({
      sent: 0,
      skipped: 0,
      failed: 0,
    });
    expect((await queued()).find((row) => row.channel === 'email')!.attempts).toBe(1);

    // The provider is back: the next try goes through.
    h.failEmail = false;
    expect(await sendDueNotifications(h.app.notifier, new Date(start.getTime() + 61_000))).toEqual({
      sent: 2,
      skipped: 0,
      failed: 0,
    });
    expect(h.emails).toHaveLength(2);
    rows = await queued();
    expect(rows.every((row) => row.status === 'sent' && row.sentAt !== null)).toBe(true);
    expect((await database.db.select().from(apiLogs)).filter((row) => row.status === 'error')).toHaveLength(2);
  });

  test('after the last attempt it is given up', async () => {
    await bid(bob, 30_000);
    await close();
    await database.db
      .update(users)
      .set({ smsNotifications: false, emailNotifications: false })
      .where(eq(users.id, bob.id));
    h.failEmail = true;
    let now = new Date();
    let failed = 0;
    for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
      failed += (await deliver(now)).failed;
      now = new Date(now.getTime() + 2 * 60 * 60_000);
    }
    expect(failed).toBe(1);
    const toSeller = (await queued()).find((row) => row.userId === seller.id)!;
    expect(toSeller).toMatchObject({ status: 'failed', attempts: MAX_SEND_ATTEMPTS });
    h.failEmail = false;
    expect(await deliver(now)).toEqual({ sent: 0, skipped: 0, failed: 0 });
  });
});

describe('the papers of a deal', () => {
  let deal: Deal;
  let asBob: Client;
  let asSeller: Client;
  let scan: Buffer;

  beforeAll(async () => {
    scan = await sharp({ create: { width: 50, height: 40, channels: 3, background: '#eeeeee' } })
      .png()
      .toBuffer();
  });
  beforeEach(async () => {
    await bid(bob, 30_000);
    await close();
    deal = await latestDeal();
    [asBob, asSeller] = await Promise.all([signIn(h, bob), signIn(h, seller)]);
  });

  const upload = async (client: Client, purpose = 'deal_document'): Promise<string> =>
    (await client.upload(`/api/media/upload?purpose=${purpose}`, scan, 'image/png')).json().id;
  const add = async (client: Client, kind = 'transfer_proof', uploadId?: string) =>
    client.post(`/api/deals/${deal.id}/documents`, { uploadId: uploadId ?? (await upload(client)), kind });

  test('either side adds one, and both sides and nobody else can open it', async () => {
    const res = await add(asBob);
    expect(res.statusCode).toBe(201);
    const [mine] = res.json().deal.documents;
    expect(mine).toMatchObject({
      kind: 'transfer_proof',
      by: 'buyer',
      byYou: true,
      canRemove: true,
      contentType: 'image/webp',
    });
    expect(res.json().deal.canAddDocument).toBe(true);

    const forSeller = (await asSeller.get(`/api/deals/${deal.id}`)).json().deal.documents;
    expect(forSeller).toHaveLength(1);
    expect(forSeller[0]).toMatchObject({ by: 'buyer', byYou: false, canRemove: false });
    const file = await h.client(undefined).get(forSeller[0].url.replace('http://localhost:5002', ''));
    expect(file.statusCode).toBe(200);

    const asAlice = await signIn(h, alice);
    expect((await asAlice.get(`/api/deals/${deal.id}`)).statusCode).toBe(404);
    expect((await add(asAlice)).statusCode).toBe(404);
    expect((await asAlice.delete(`/api/deals/${deal.id}/documents/${mine.id}`)).statusCode).toBe(404);
    expect(await database.db.select().from(dealDocuments)).toHaveLength(1);
    // The other side is told the page changed; nobody is emailed about it.
    h.clearMessages();
    await deliver();
    expect(h.emails.filter((m) => !/sold|זכית/.test(m.subject))).toHaveLength(0);
  });

  test('takes only a file its sender uploaded for a deal, once', async () => {
    const sellers = await upload(asSeller);
    const photo = await upload(asBob, 'car_image');
    for (const uploadId of [sellers, photo, '3f0e7c1a-1111-4222-8333-444455556666']) {
      const res = await add(asBob, 'other', uploadId);
      expect([res.statusCode, res.json().code], uploadId).toEqual([400, 'INVALID_UPLOAD']);
    }
    const mine = await upload(asBob);
    expect((await add(asBob, 'other', mine)).statusCode).toBe(201);
    expect((await add(asBob, 'other', mine)).json().code).toBe('INVALID_UPLOAD');
    expect((await add(asBob, 'nonsense')).statusCode).toBe(400);
    expect(await database.db.select().from(dealDocuments)).toHaveLength(1);
  });

  test('whoever added a paper can take it back while the sale is open, and only they', async () => {
    const [document] = (await add(asBob)).json().deal.documents;
    expect((await asSeller.delete(`/api/deals/${deal.id}/documents/${document.id}`)).statusCode).toBe(404);
    expect(h.storage.objects.size).toBe(1);
    const res = await asBob.delete(`/api/deals/${deal.id}/documents/${document.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().deal.documents).toEqual([]);
    expect(h.storage.objects.size).toBe(0);
    expect(await database.db.select().from(uploads)).toHaveLength(0);
  });

  test('a completed sale keeps its papers and still takes new ones; a cancelled one takes none', async () => {
    const [document] = (await add(asBob)).json().deal.documents;
    await confirmDeal(database.db, deal.id, bob.id);
    await confirmDeal(database.db, deal.id, seller.id);
    const locked = await asBob.delete(`/api/deals/${deal.id}/documents/${document.id}`);
    expect([locked.statusCode, locked.json().code]).toEqual([409, 'DEAL_NOT_OPEN']);
    expect((await add(asSeller, 'other')).statusCode).toBe(201);
    expect(
      (await asBob.get(`/api/deals/${deal.id}`)).json().deal.documents.map((d: { canRemove: boolean }) => d.canRemove)
    ).toEqual([false, false]);

    await database.db.update(deals).set({ state: 'cancelled' }).where(eq(deals.id, deal.id));
    const closed = await add(asSeller, 'other');
    expect([closed.statusCode, closed.json().code]).toEqual([409, 'DEAL_NOT_OPEN']);
    expect((await asBob.get(`/api/deals/${deal.id}`)).json().deal.canAddDocument).toBe(false);
  });

  test('a deal holds a limited number of papers', async () => {
    const [file] = await database.db
      .insert(uploads)
      .values({
        ownerUserId: bob.id,
        purpose: 'deal_document',
        key: 'private/deals/seed.webp',
        contentType: 'image/webp',
        sizeBytes: 1,
      })
      .returning();
    const more = await database.db
      .insert(uploads)
      .values(
        Array.from({ length: MAX_DEAL_DOCUMENTS - 1 }, (_, i) => ({
          ownerUserId: bob.id,
          purpose: 'deal_document' as const,
          key: `private/deals/seed-${i}.webp`,
          contentType: 'image/webp',
          sizeBytes: 1,
          attachedAt: new Date(),
        }))
      )
      .returning();
    await database.db.insert(dealDocuments).values(
      [file!, ...more].map((row) => ({
        dealId: deal.id,
        uploadId: row.id,
        uploadedBy: bob.id,
        kind: 'other' as const,
      }))
    );
    const res = await add(asBob);
    expect([res.statusCode, res.json().code]).toEqual([409, 'TOO_MANY_DOCUMENTS']);
  });
});
