/**
 * What the privacy text promises to delete, and when. One job, once a day:
 * identity documents 30 days after the decision (the decision stays), device and
 * address traces 180 days after they were last seen, support requests three years
 * after they were closed. Business records (listings, bids, deals, fees, receipts,
 * deal messages and documents) are kept seven years and are not touched here.
 */
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db, Tx } from '../../db/client.ts';
import { tickets, uploads, verificationRequests } from '../../db/schema.ts';
import { isStorageKey, type ObjectStorage } from '../../services/storage.ts';

const DAY = 86_400_000;
// legal.privacy.collected.table.rows.*.retention and verification.privacy
export const RETENTION = { documentsMs: 30 * DAY, tracesMs: 180 * DAY, ticketYears: 3 } as const;

export async function deleteOldTraces(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - RETENTION.tracesMs);
  let total = 0;
  for (;;) {
    const removed = await db.execute(sql`
      delete from account_traces where (user_id, kind, value) in (
        select user_id, kind, value from account_traces
        where last_seen_at <= ${cutoff.toISOString()}::timestamptz
        order by last_seen_at limit 500 for update skip locked
      )`);
    total += removed.count;
    if (removed.count < 500) return total;
  }
}

type FileRow = { id: string; files: string[] };
const BATCH = 25;

// Advance even past failed objects. Their references stay available for tomorrow's retry.
async function pruneFiles(
  db: Db,
  storage: ObjectStorage | null,
  purpose: 'verification_document' | 'ticket_attachment',
  load: (tx: Tx, after?: string) => Promise<FileRow[]>
) {
  let after: string | undefined;
  let deleted = 0;
  let failures = 0;
  for (;;) {
    const rows = await db.transaction(async (tx) => {
      const batch = await load(tx, after);
      for (const row of batch) {
        const files = row.files.length
          ? await tx
              .select({ id: uploads.id, key: uploads.key })
              .from(uploads)
              .where(and(inArray(uploads.id, row.files), eq(uploads.purpose, purpose)))
              .for('update')
          : [];
        const removed = new Set<string>();
        for (const file of files) {
          if (!storage || !isStorageKey(file.key)) continue;
          try {
            await storage.delete(file.key);
            removed.add(file.id);
          } catch {
            // Storage errors can contain private object keys. Only count them.
          }
        }
        // A reference whose upload record is already gone points at nothing: drop it.
        // Only a file that is still recorded and could not be removed is kept for a retry.
        const stillStored = new Set(files.filter((file) => !removed.has(file.id)).map((file) => file.id));
        const remaining = row.files.filter((id) => stillStored.has(id));
        failures += remaining.length;
        if (removed.size) await tx.delete(uploads).where(inArray(uploads.id, [...removed]));
        if (purpose === 'verification_document') {
          if (remaining.length !== row.files.length)
            await tx
              .update(verificationRequests)
              .set({ documents: remaining })
              .where(eq(verificationRequests.id, row.id));
          deleted += removed.size;
        } else if (!remaining.length) {
          // ticket_messages.ticket_id cascades.
          await tx.delete(tickets).where(eq(tickets.id, row.id));
          deleted++;
        } else if (remaining.length !== row.files.length) {
          await tx
            .update(tickets)
            .set({ attachments: remaining, updatedAt: sql`updated_at` })
            .where(eq(tickets.id, row.id));
        }
      }
      return batch;
    });
    if (rows.length < BATCH) return { deleted, failures };
    after = rows.at(-1)!.id;
  }
}

export function deleteVerificationFiles(db: Db, now: Date, storage: ObjectStorage | null) {
  const v = verificationRequests;
  return pruneFiles(db, storage, 'verification_document', (tx, after) =>
    tx
      .select({ id: v.id, files: v.documents })
      .from(v)
      .where(
        and(
          after ? gt(v.id, after) : undefined,
          inArray(v.status, ['approved', 'rejected']),
          lte(v.reviewedAt, new Date(now.getTime() - RETENTION.documentsMs)),
          sql`jsonb_array_length(${v.documents}) > 0`
        )
      )
      .orderBy(v.id)
      .limit(BATCH)
      .for('update', { skipLocked: true })
  );
}

export function deleteClosedTickets(db: Db, now: Date, storage: ObjectStorage | null = null) {
  // Admin replies can change updated_at after closure. Prefer the latest transition
  // from active to closed, falling back to the last update for unaudited tickets.
  const closedAt = sql`coalesce((
    select created_at from admin_audit_log
    where action = 'update_ticket_status' and target_type = 'ServiceTicket'
      and target_id = ${tickets.id}::text
      and metadata->>'status' in ('resolved','rejected')
      and metadata->>'statusBefore' in ('open','in_review','waiting_for_user')
    order by id desc limit 1
  ), ${tickets.updatedAt})`;
  return pruneFiles(db, storage, 'ticket_attachment', (tx, after) =>
    tx
      .select({ id: tickets.id, files: tickets.attachments })
      .from(tickets)
      .where(
        and(
          after ? gt(tickets.id, after) : undefined,
          inArray(tickets.status, ['resolved', 'rejected']),
          sql`(${closedAt} at time zone 'UTC') + make_interval(years => ${RETENTION.ticketYears}) <= ${now.toISOString()}::timestamptz at time zone 'UTC'`
        )
      )
      .orderBy(tickets.id)
      .limit(BATCH)
      .for('update', { skipLocked: true })
  );
}

export async function runRetention(db: Db, storage: ObjectStorage | null, log: FastifyBaseLogger, now = new Date()) {
  const failedRules: string[] = [];
  async function run(name: string, rule: () => Promise<{ deleted: number; failures: number }>) {
    try {
      const result = await rule();
      if (result.failures) failedRules.push(name);
      return result;
    } catch (error) {
      // The message of a database or storage error can carry a row or an object key,
      // so only say what kind of error it was.
      failedRules.push(`${name}: ${error instanceof Error ? error.name : 'error'}`);
      return null;
    }
  }
  const documents = await run('documents', () => deleteVerificationFiles(db, now, storage));
  const traces = await run('traces', async () => ({ deleted: await deleteOldTraces(db, now), failures: 0 }));
  const support = await run('tickets', () => deleteClosedTickets(db, now, storage));
  const counts = { documents, traces, tickets: support, failedRules };
  if (failedRules.length) log.error(counts, 'retention finished with failures');
  else log.info(counts, 'retention finished');
  return counts;
}
