/**
 * Forwards recorded events to the browsers.
 *
 * A bid, a closing, a cancellation each write an outbox row in the same transaction
 * as the change itself, so an event exists exactly when its change was committed.
 * This publisher picks the unpublished rows up in order, turns each into messages and
 * hands them to every API instance over a PostgreSQL notification channel; each
 * instance then tells its own connected browsers.
 *
 * Marking a row published and sending its notification happen in one transaction, so
 * a row is announced once. Only one instance publishes at a time (an advisory lock),
 * which keeps the announcements in the order the events were recorded.
 */
import { and, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { outbox } from '../db/schema.ts';
import { toMessages, type RealtimeMessage } from './events.ts';

/** Carries messages for the browsers from the publishing instance to every instance. */
export const MESSAGES_CHANNEL = 'realtime';
/** Signalled by a database trigger whenever outbox rows are committed. */
export const OUTBOX_CHANNEL = 'outbox_new';

/** Arbitrary, but the same on every instance: whoever holds it is the publisher. */
const PUBLISHER_LOCK = 4_871_203;
/** A notification payload must stay under 8000 bytes; leave room for multi-byte text. */
const MAX_NOTIFICATION_CHARS = 2_500;
const BATCH_SIZE = 200;
/** Published rows are kept this long for troubleshooting, then removed. */
export const OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Splits messages into groups that each fit one notification. */
export function chunkMessages(messages: RealtimeMessage[], maxChars = MAX_NOTIFICATION_CHARS): string[] {
  const chunks: string[] = [];
  let current: RealtimeMessage[] = [];
  for (const message of messages) {
    if (current.length > 0 && JSON.stringify([...current, message]).length > maxChars) {
      chunks.push(JSON.stringify(current));
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) chunks.push(JSON.stringify(current));
  return chunks;
}

/**
 * Publishes one batch of pending events.
 * @returns how many rows were published; 0 when there was nothing to do or another
 *   instance is publishing right now.
 */
export async function publishBatch(db: Db, secret: string): Promise<number> {
  return db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(${PUBLISHER_LOCK}) as locked`
    );
    if (!lock?.locked) return 0;

    const rows = await tx.select().from(outbox).where(isNull(outbox.publishedAt)).orderBy(outbox.id).limit(BATCH_SIZE);
    if (rows.length === 0) return 0;

    for (const row of rows) {
      for (const chunk of chunkMessages(toMessages(row.topic, row.payload, secret))) {
        await tx.execute(sql`select pg_notify(${MESSAGES_CHANNEL}, ${chunk})`);
      }
    }
    await tx
      .update(outbox)
      .set({ publishedAt: new Date() })
      .where(
        inArray(
          outbox.id,
          rows.map((row) => row.id)
        )
      );
    return rows.length;
  });
}

/** Publishes until nothing is pending. @returns how many rows were published. */
export async function publishPending(db: Db, secret: string): Promise<number> {
  let total = 0;
  for (;;) {
    const published = await publishBatch(db, secret);
    total += published;
    if (published < BATCH_SIZE) return total;
  }
}

/** Removes events that were published long enough ago. Run periodically. */
export async function deletePublishedEvents(db: Db, now: Date = new Date()): Promise<void> {
  await db
    .delete(outbox)
    .where(and(isNotNull(outbox.publishedAt), lt(outbox.publishedAt, new Date(now.getTime() - OUTBOX_RETENTION_MS))));
}
