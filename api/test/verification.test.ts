/**
 * Checking who a seller is: the request and its documents, the administrator's
 * decision and what it changes, and how long the documents are kept.
 */
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { adminAuditLog, dealerProfiles, outbox, uploads, users, verificationRequests } from '../src/db/schema.ts';
import type { Category, User } from '../src/db/schema.ts';
import { toMessages, userRoom } from '../src/realtime/events.ts';
import {
  DOCUMENT_RETENTION_MS,
  deleteReviewedDocuments,
  loadVerificationSettings,
} from '../src/modules/verification/routes.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { makeAuction, makeCar, makeCategory, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let other: User;
let admin: User;
let category: Category;
let asSeller: Client;
let asAdmin: Client;
let scan: Buffer;

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
  scan = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#dddddd' } })
    .jpeg()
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
  h.registry.clear();
  [seller, other, admin] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db, { role: 'admin' })]);
  category = await makeCategory(db);
  [asSeller, asAdmin] = await Promise.all([signIn(h, seller), signIn(h, admin)]);
});

const document = async (client: Client, purpose = 'verification_document'): Promise<string> =>
  (await client.upload(`/api/media/upload?purpose=${purpose}`, scan)).json().id;

const identity = async (client: Client = asSeller, fullName = 'Dana Levi') =>
  client.post('/api/verification', { kind: 'identity', fullName, documents: [await document(client)] });

const dealer = async (client: Client = asSeller) =>
  client.post('/api/verification', {
    kind: 'dealer',
    businessName: '  Levi <Motors>  Ltd ',
    businessNumber: '514123456',
    licenceNumber: 'TR-88231',
    documents: [await document(client), await document(client)],
  });

const decide = (id: string, decision: string, note?: string) =>
  asAdmin.post(`/api/admin/verification/${id}/decide`, { decision, note });
const userNow = async (user: User) => (await database.db.select().from(users).where(eq(users.id, user.id)))[0]!;

describe('asking to be verified', () => {
  test('a request is recorded with its documents and waits for review', async () => {
    const res = await identity();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: 'identity', status: 'pending', details: { fullName: 'Dana Levi' } });
    const [row] = await database.db.select().from(verificationRequests);
    expect(row!.documents).toHaveLength(1);
    const [file] = await database.db.select().from(uploads);
    expect(file!.attachedAt).not.toBeNull();

    const mine = (await asSeller.get('/api/verification')).json();
    expect(mine).toMatchObject({
      identityVerified: false,
      role: 'user',
      dealer: null,
      requiredToList: false,
      uploadsAvailable: true,
    });
    expect(mine.requests).toHaveLength(1);
    // What the user gets back never says where the documents are.
    expect(JSON.stringify(mine)).not.toMatch(/private\/|documents/);
    expect((await userNow(seller)).identityVerifiedAt).toBeNull();
  });

  test('checks what is sent', async () => {
    const mine = await document(asSeller);
    const theirs = await document(await signIn(h, other));
    const photo = await document(asSeller, 'deal_document');
    const cases: [Record<string, unknown>, number, string][] = [
      [{ kind: 'identity', fullName: 'Dana', documents: [] }, 400, 'VALIDATION_ERROR'],
      [{ kind: 'identity', fullName: '', documents: [mine] }, 400, 'VALIDATION_ERROR'],
      [{ kind: 'passport', fullName: 'Dana', documents: [mine] }, 400, 'VALIDATION_ERROR'],
      [{ kind: 'identity', fullName: 'Dana', documents: [theirs] }, 400, 'INVALID_UPLOAD'],
      [{ kind: 'identity', fullName: 'Dana', documents: [photo] }, 400, 'INVALID_UPLOAD'],
      [
        { kind: 'identity', fullName: 'Dana', documents: Array.from({ length: 5 }, () => mine) },
        400,
        'VALIDATION_ERROR',
      ],
      [
        { kind: 'dealer', businessName: 'X', businessNumber: '514123456', licenceNumber: 'TR-1', documents: [mine] },
        400,
        'VALIDATION_ERROR',
      ],
      [
        {
          kind: 'dealer',
          businessName: 'Levi Motors',
          businessNumber: '51 41',
          licenceNumber: 'TR-1234',
          documents: [mine],
        },
        400,
        'VALIDATION_ERROR',
      ],
    ];
    for (const [body, status, code] of cases) {
      const res = await asSeller.post('/api/verification', body);
      expect([res.statusCode, res.json().code], JSON.stringify(body).slice(0, 80)).toEqual([status, code]);
    }
    expect(await database.db.select().from(verificationRequests)).toHaveLength(0);
    expect((await h.client().post('/api/verification', { kind: 'identity' })).statusCode).toBe(401);
    expect((await h.client().get('/api/verification')).statusCode).toBe(401);
    // An account whose phone is no longer confirmed (an administrator changed it) is
    // not ready for this step.
    const asOther = await signIn(h, other);
    await database.db.update(users).set({ isPhoneVerified: false }).where(eq(users.id, other.id));
    const res = await identity(asOther);
    expect([res.statusCode, res.json().code]).toEqual([403, 'ACCOUNT_NOT_VERIFIED']);
  });

  test('one request of a kind at a time', async () => {
    expect((await identity()).statusCode).toBe(201);
    const again = await identity();
    expect([again.statusCode, again.json().code]).toEqual([409, 'REQUEST_PENDING']);
    // The other kind is a different request.
    expect((await dealer()).statusCode).toBe(201);
    expect(await database.db.select().from(verificationRequests)).toHaveLength(2);
  });
});

describe('the decision', () => {
  test('only administrators see the queue and the documents', async () => {
    const id = (await identity()).json().id;
    for (const res of [
      await asSeller.get('/api/admin/verification'),
      await asSeller.post(`/api/admin/verification/${id}/decide`, { decision: 'approved' }),
      await asSeller.put('/api/admin/verification/settings', { sellerIdentityRequired: true }),
    ]) {
      expect(res.statusCode).toBe(403);
    }
    expect((await userNow(seller)).identityVerifiedAt).toBeNull();

    const queue = (await asAdmin.get('/api/admin/verification')).json();
    expect(queue).toMatchObject({ pending: 1, settings: { sellerIdentityRequired: false } });
    expect(queue.items[0]).toMatchObject({ id, kind: 'identity', user: { id: seller.id, email: seller.email } });
    const [link] = queue.items[0].documents;
    const file = await h.client(undefined).get(link.url.replace('http://localhost:5002', ''));
    expect([file.statusCode, file.headers['content-type']]).toEqual([200, 'image/webp']);
  });

  test('approving an identity marks the account; the user is told', async () => {
    const id = (await identity()).json().id;
    await database.db.delete(outbox);
    const res = await decide(id, 'approved');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'approved' });
    const after = await userNow(seller);
    expect(after.identityVerifiedAt).not.toBeNull();
    expect(after.role).toBe('user');
    expect((await asSeller.get('/api/auth/me')).json().user.identityVerified).toBe(true);

    const [event] = await database.db.select().from(outbox);
    expect(toMessages(event!.topic, event!.payload, 's')).toEqual([
      { room: userRoom(seller.id), event: 'me:verification', data: { kind: 'identity', status: 'approved' } },
    ]);
    const [audit] = await database.db.select().from(adminAuditLog);
    expect(audit).toMatchObject({ action: 'verification_approved', actorId: admin.id, targetId: seller.id });

    // Decided once.
    const twice = await decide(id, 'rejected', 'changed my mind');
    expect([twice.statusCode, twice.json().code]).toEqual([409, 'ALREADY_DECIDED']);
    expect((await userNow(seller)).identityVerifiedAt).not.toBeNull();
    // Nothing more to ask for.
    const again = await identity();
    expect([again.statusCode, again.json().code]).toEqual([409, 'ALREADY_VERIFIED']);
  });

  test('approving a dealer makes the account a dealer with what it trades as', async () => {
    const id = (await dealer()).json().id;
    expect((await decide(id, 'approved')).statusCode).toBe(200);
    const after = await userNow(seller);
    expect(after.role).toBe('dealer');
    expect(after.identityVerifiedAt).not.toBeNull();
    const [profile] = await database.db.select().from(dealerProfiles);
    expect(profile).toMatchObject({
      userId: seller.id,
      businessName: 'Levi Motors Ltd',
      businessNumber: '514123456',
      licenceNumber: 'TR-88231',
    });
    expect((await asSeller.get('/api/verification')).json().dealer).toMatchObject({ businessName: 'Levi Motors Ltd' });
    expect((await dealer()).json().code).toBe('ALREADY_VERIFIED');

    // The name shows on the dealer's auctions, and on nobody else's.
    const mine = await makeAuction(database.db, await makeCar(database.db, seller));
    const theirs = await makeAuction(database.db, await makeCar(database.db, other));
    expect((await h.client().get(`/api/auctions/${mine.id}`)).json().dealer).toMatchObject({
      businessName: 'Levi Motors Ltd',
    });
    expect((await h.client().get(`/api/auctions/${theirs.id}`)).json().dealer).toBeNull();
    // A dealer who lost the role no longer shows as one.
    await database.db.update(users).set({ role: 'user' }).where(eq(users.id, seller.id));
    expect((await h.client().get(`/api/auctions/${mine.id}`)).json().dealer).toBeNull();
  });

  test('a rejection needs a reason, changes nothing, and lets the user try again', async () => {
    const id = (await dealer()).json().id;
    expect((await decide(id, 'rejected')).statusCode).toBe(400);
    expect((await decide(id, 'maybe', 'hm')).statusCode).toBe(400);
    const res = await decide(id, 'rejected', 'The licence expired last year');
    expect(res.json()).toMatchObject({ status: 'rejected', reviewNote: 'The licence expired last year' });
    expect(await userNow(seller)).toMatchObject({ role: 'user', identityVerifiedAt: null });
    expect(await database.db.select().from(dealerProfiles)).toHaveLength(0);
    expect((await asSeller.get('/api/verification')).json().requests[0]).toMatchObject({
      status: 'rejected',
      reviewNote: 'The licence expired last year',
    });
    expect((await dealer()).statusCode).toBe(201);
    expect((await decide('3f0e7c1a-1111-4222-8333-444455556666', 'approved')).statusCode).toBe(404);
  });

  test('an administrator who is approved as a dealer stays an administrator', async () => {
    const id = (await identity(asAdmin)).json().id;
    await database.db.update(verificationRequests).set({ kind: 'dealer', details: { businessName: 'Admin Cars' } });
    await decide(id, 'approved');
    expect((await userNow(admin)).role).toBe('admin');
  });
});

describe('requiring it to list', () => {
  const list = (client: Client) =>
    client.post('/api/cars', { plateNumber: '1234567', categoryId: category.id, mileage: 1000 });

  test('when switched on, a private seller cannot list until approved; dealers and administrators can', async () => {
    h.registerPlate('1234567');
    const car = await makeCar(database.db, seller);
    const on = await asAdmin.put('/api/admin/verification/settings', { sellerIdentityRequired: true });
    expect(on.json()).toEqual({ sellerIdentityRequired: true, listingReviewRequired: false });
    expect(await loadVerificationSettings(database.db)).toEqual({
      sellerIdentityRequired: true,
      listingReviewRequired: false,
    });
    expect((await asSeller.get('/api/verification')).json().requiredToList).toBe(true);

    const refused = await list(asSeller);
    expect([refused.statusCode, refused.json().code]).toEqual([403, 'IDENTITY_REQUIRED']);
    const auction = await asSeller.post('/api/auctions', { carId: car.id, startPrice: 1000 });
    expect([auction.statusCode, auction.json().code]).toEqual([403, 'IDENTITY_REQUIRED']);

    await decide((await identity()).json().id, 'approved');
    expect((await asSeller.post('/api/auctions', { carId: car.id, startPrice: 1000 })).statusCode).toBe(201);
    expect((await list(asSeller)).statusCode).toBe(201);
    expect((await asSeller.get('/api/verification')).json().requiredToList).toBe(false);

    // A dealer was checked to become one.
    const trader = await makeAccount(database.db, { role: 'dealer' });
    h.registerPlate('7654321');
    const res = await (
      await signIn(h, trader)
    ).post('/api/cars', { plateNumber: '7654321', categoryId: category.id, mileage: 5 });
    expect(res.statusCode).toBe(201);
  });

  test('cannot be switched on while nobody could send in a document', async () => {
    const off = await createHarness(database.db, { storage: null });
    try {
      const res = await (
        await signIn(off, admin)
      ).put('/api/admin/verification/settings', { sellerIdentityRequired: true });
      expect([res.statusCode, res.json().code]).toEqual([409, 'MEDIA_UNAVAILABLE']);
      expect(
        (await asAdmin.put('/api/admin/verification/settings', { sellerIdentityRequired: 'yes' })).statusCode
      ).toBe(400);
    } finally {
      await off.app.close();
    }
    expect(await loadVerificationSettings(database.db)).toEqual({
      sellerIdentityRequired: false,
      listingReviewRequired: false,
    });
  });
});

describe('keeping the documents', () => {
  test('thirty days after the decision the files are deleted and the decision stays', async () => {
    const decidedId = (await identity()).json().id;
    await decide(decidedId, 'approved');
    // A request still waiting keeps its documents however old it is.
    await identity(await signIn(h, other));
    expect(h.storage.objects.size).toBe(2);

    const ctx = h.app.uploads;
    expect(await deleteReviewedDocuments(ctx, new Date(Date.now() + DOCUMENT_RETENTION_MS - 60_000))).toBe(0);
    expect(h.storage.objects.size).toBe(2);
    expect(await deleteReviewedDocuments(ctx, new Date(Date.now() + DOCUMENT_RETENTION_MS + 60_000))).toBe(1);
    expect(h.storage.objects.size).toBe(1);
    expect(await database.db.select().from(uploads)).toHaveLength(1);
    const [decided] = await database.db
      .select()
      .from(verificationRequests)
      .where(eq(verificationRequests.id, decidedId));
    expect(decided).toMatchObject({ status: 'approved', documents: [] });
    expect((await userNow(seller)).identityVerifiedAt).not.toBeNull();
    // Running it again finds nothing more to delete.
    expect(await deleteReviewedDocuments(ctx, new Date(Date.now() + DOCUMENT_RETENTION_MS + 60_000))).toBe(0);
  });
});
