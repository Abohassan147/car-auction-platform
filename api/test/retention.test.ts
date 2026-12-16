import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import {
  accountTraces,
  adminAuditLog,
  auctions,
  bids,
  cars,
  deals,
  dealDocuments,
  fees,
  invoices,
  messages,
  tickets,
  ticketMessages,
  uploads,
  verificationRequests,
} from '../src/db/schema.ts';
import {
  RETENTION,
  deleteClosedTickets,
  deleteOldTraces,
  deleteVerificationFiles,
  runRetention,
} from '../src/modules/retention/job.ts';
import { createMemoryStorage } from '../src/services/storage.ts';
import { makeAuction, makeCar, makeUser, openTestDatabase, recordBid, resetDatabase } from './support/db.ts';

const database = openTestDatabase();
const { db } = database;
const now = new Date('2041-03-01T00:00:00Z');
const old = new Date('2000-01-01');
let buyer: Awaited<ReturnType<typeof makeUser>>;
let userId: string;
beforeEach(async () => {
  await resetDatabase(db);
  buyer = await makeUser(db);
  userId = buyer.id;
});
afterAll(() => database.close());

test('last sighting, including a refreshed trace, determines expiry across batches', async () => {
  const cutoff = now.getTime() - RETENTION.tracesMs;
  await db.insert(accountTraces).values(
    Array.from({ length: 502 }, (_, i) => ({
      userId,
      kind: i % 2 ? ('device' as const) : ('ip' as const),
      value: String(i),
      firstSeenAt: old,
      lastSeenAt: new Date(cutoff + (i === 0 ? 1 : -1)),
    }))
  );
  expect(await deleteOldTraces(db, now)).toBe(501);
  expect(await db.select().from(accountTraces)).toMatchObject([{ value: '0' }]);
});

test('closure controls expiry even after an admin note, and messages cascade only for expired tickets', async () => {
  const cutoff = Date.parse('2038-03-01T00:00:00Z');
  const base = { userId, type: 'other' as const, reason: 'help', createdAt: old };
  const rows = await db
    .insert(tickets)
    .values([
      { ...base, status: 'resolved', updatedAt: now },
      { ...base, status: 'rejected', updatedAt: new Date(cutoff + 1) },
      { ...base, status: 'open', updatedAt: old },
      { ...base, status: 'rejected', updatedAt: new Date(cutoff - 1) },
    ])
    .returning();
  await db.insert(adminAuditLog).values({
    action: 'update_ticket_status',
    targetType: 'ServiceTicket',
    targetId: rows[0]!.id,
    metadata: { statusBefore: 'in_review', status: 'resolved' },
    createdAt: new Date(cutoff - 1),
  });
  await db.insert(ticketMessages).values(rows.map(({ id }) => ({ ticketId: id, senderId: userId, body: 'reply' })));
  expect(await deleteClosedTickets(db, now)).toEqual({ deleted: 2, failures: 0 });
  const kept = rows
    .slice(1, 3)
    .map((r) => r.id)
    .sort();
  expect((await db.select().from(tickets)).map((r) => r.id).sort()).toEqual(kept);
  expect((await db.select().from(ticketMessages)).map((r) => r.ticketId).sort()).toEqual(kept);
});

test('failed files stay linked for retry, other rules finish and logs omit private data', async () => {
  const storage = createMemoryStorage();
  const files = await db
    .insert(uploads)
    .values(
      ['a', 'b', 'c'].map((name) => ({
        ownerUserId: userId,
        purpose: 'verification_document' as const,
        key: 'private/verification/' + name + '.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1,
        attachedAt: old,
      }))
    )
    .returning();
  for (const file of files) await storage.put(file.key, Buffer.from('x'), file.contentType);
  const cutoff = now.getTime() - RETENTION.documentsMs;
  await db.insert(verificationRequests).values([
    {
      userId,
      kind: 'identity',
      status: 'rejected',
      reviewedAt: new Date(cutoff - 1),
      documents: files.slice(0, 2).map((f) => f.id),
    },
    { userId, kind: 'identity', status: 'approved', reviewedAt: new Date(cutoff + 1), documents: [files[2]!.id] },
  ]);
  await db.insert(accountTraces).values({ userId, kind: 'device', value: 'old', lastSeenAt: old });
  await db.insert(tickets).values({ userId, type: 'other', reason: 'help', status: 'resolved', updatedAt: old });
  vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('private failure'));
  const error = vi.fn();
  const log = { error, info: vi.fn() } as unknown as FastifyBaseLogger;
  expect(await runRetention(db, storage, log, now)).toMatchObject({
    documents: { deleted: 1, failures: 1 },
    traces: { deleted: 1 },
    tickets: { deleted: 1 },
    failedRules: ['documents'],
  });
  expect(error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(error.mock.calls)).not.toContain('private');
  const remaining = await db.select().from(uploads);
  expect(remaining).toHaveLength(2);
  const failed = remaining.find((f) => f.id !== files[2]!.id)!;
  expect(storage.objects.has(failed.key)).toBe(true);
  expect(await db.select().from(verificationRequests)).toContainEqual(
    expect.objectContaining({ status: 'rejected', documents: [failed.id] })
  );
  expect(await deleteVerificationFiles(db, now, storage)).toEqual({ deleted: 1, failures: 0 });
  expect([...storage.objects.keys()]).toEqual([files[2]!.key]);
  expect(await db.select().from(verificationRequests)).toContainEqual(
    expect.objectContaining({ status: 'rejected', documents: [], reviewedAt: new Date(cutoff - 1) })
  );
});

test('even after seven years the entire sale and its document survive retention', async () => {
  const seller = await makeUser(db);
  const auction = await makeAuction(db, await makeCar(db, seller));
  const auctionId = auction.id;
  await recordBid(db, auction, buyer, 1100);
  const [deal] = await db
    .insert(deals)
    .values({ auctionId, sellerUserId: seller.id, buyerUserId: userId, priceAgorot: 110000, deadlineAt: old })
    .returning();
  const dealId = deal!.id;
  const [fee] = await db
    .insert(fees)
    .values({ dealId, userId, kind: 'buyer_commission', amountAgorot: 100 })
    .returning();
  await db
    .insert(invoices)
    .values({ feeId: fee!.id, userId, description: 'fee', netAgorot: 100, totalAgorot: 100, vatAgorot: 0, vatBps: 0 });
  await db.insert(messages).values({ dealId, auctionId, senderId: userId, receiverId: seller.id, text: 'sold' });
  const storage = createMemoryStorage();
  const key = 'private/deals/sale.pdf';
  await storage.put(key, Buffer.from('x'), 'application/pdf');
  const [file] = await db
    .insert(uploads)
    .values({
      ownerUserId: userId,
      purpose: 'deal_document',
      key,
      contentType: 'application/pdf',
      sizeBytes: 1,
      attachedAt: old,
    })
    .returning();
  await db.insert(dealDocuments).values({ dealId, uploadId: file!.id, uploadedBy: userId, kind: 'other' });
  const info = vi.fn();
  await runRetention(db, storage, { info } as unknown as FastifyBaseLogger, now);
  expect(info).toHaveBeenCalledTimes(1);
  for (const table of [cars, auctions, bids, deals, fees, invoices, messages, dealDocuments, uploads])
    expect(await db.$count(table)).toBe(1);
  expect(storage.objects.has(key)).toBe(true);
});

test('a reference to a file whose record is already gone is dropped, not retried for ever', async () => {
  const storage = createMemoryStorage();
  const [kept] = await db
    .insert(uploads)
    .values({
      ownerUserId: userId,
      purpose: 'verification_document' as const,
      key: 'private/verification/kept.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1,
      attachedAt: old,
    })
    .returning();
  await storage.put(kept!.key, Buffer.from('x'), kept!.contentType);
  const gone = '00000000-0000-4000-8000-000000000001';
  const [request] = await db
    .insert(verificationRequests)
    .values({
      userId,
      kind: 'identity',
      status: 'approved',
      reviewedAt: new Date(now.getTime() - RETENTION.documentsMs - 1),
      documents: [gone, kept!.id],
    })
    .returning();

  expect(await deleteVerificationFiles(db, now, storage)).toEqual({ deleted: 1, failures: 0 });
  const [after] = await db.select().from(verificationRequests);
  expect(after).toMatchObject({ id: request!.id, status: 'approved', documents: [] });
  expect(storage.objects.size).toBe(0);
  // Nothing is left to do on the next run.
  expect(await deleteVerificationFiles(db, now, storage)).toEqual({ deleted: 0, failures: 0 });
});
