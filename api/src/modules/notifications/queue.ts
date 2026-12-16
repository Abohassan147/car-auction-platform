/**
 * Emails and texts about what happened to a user's auctions and deals.
 *
 * Nothing is sent from inside a request. Every change already records an event in the
 * outbox; a job turns each event into rows in `notifications` (who should hear of it,
 * and how), and another pass sends the rows that are due. A row has a key that says
 * what it is about, so the same news is never queued twice, and a send that fails is
 * tried again later without holding anything else up.
 */
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { agorotToShekels } from '@shared';
import type { Db, DbOrTx } from '../../db/client.ts';
import { auctions, cars, deals, notifications, outbox, users, type NotificationChannel } from '../../db/schema.ts';
import { recordApiCall } from '../../services/apiLog.ts';
import type { Mailer } from '../../services/mailer.ts';
import type { SmsSender } from '../../services/sms.ts';
import type { MailDomainCheck } from '../auth/delivery.ts';
import {
  isNotificationKind,
  notificationEmail,
  notificationSms,
  type NotificationFacts,
  type NotificationKind,
} from './texts.ts';

/** An event older than this is not announced: it is no longer news. */
export const STALE_EVENT_MS = 6 * 60 * 60 * 1000;
/** At most one "you were outbid" email per auction in this long, however fast the bidding. */
export const OUTBID_QUIET_MS = 30 * 60 * 1000;
/** At most one "new message" email per conversation in this long. */
export const MESSAGE_QUIET_MS = 60 * 60 * 1000;
export const MAX_SEND_ATTEMPTS = 6;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;

export interface NewNotification {
  userId: string;
  kind: NotificationKind;
  channel: NotificationChannel;
  auctionId?: string;
  dealId?: string;
  ticketId?: string;
  dedupeKey: string;
}

const id = z.string().min(1);
const shapes = {
  'bid.placed': z.object({ auctionId: id, leaderUserId: id, previousBidderUserId: id.nullable().optional() }),
  'auction.closed': z.object({
    auctionId: id,
    status: z.string(),
    winnerUserId: id.nullable(),
    sellerUserId: id,
    /** Everyone who bid and did not win. Absent on events recorded before this was added. */
    loserUserIds: z.array(id).optional(),
  }),
  'auction.cancelled': z.object({
    auctionId: id,
    sellerUserId: id,
    bidderUserIds: z.array(id).optional(),
    reviewRejected: z.boolean().optional(),
  }),
  'auction.approved': z.object({ auctionId: id, sellerUserId: id }),
  'deal.updated': z.object({
    dealId: id,
    auctionId: id,
    state: z.string(),
    buyerUserId: id,
    sellerUserId: id,
    secondChance: z.boolean().optional(),
    buyerConfirmed: z.boolean().optional(),
    sellerConfirmed: z.boolean().optional(),
    reportedBy: id.nullable().optional(),
    quiet: z.boolean().optional(),
  }),
  'message.sent': z.object({ dealId: id, auctionId: id, receiverUserId: id }),
  'ticket.updated': z.object({ ticketId: id, userId: id }),
  'fee.failed': z.object({ feeId: id, userId: id }),
  'verification.decided': z.object({ userId: id, status: z.string() }),
};

/**
 * Who should be told about one recorded event, and how. An event of a kind nobody is
 * told about, or one with an unexpected shape, gives nothing.
 * @param eventId - the outbox row's id, which makes each notification's key unique.
 * @param at - when the event was recorded.
 */
export function planNotifications(topic: string, payload: unknown, eventId: number, at: Date): NewNotification[] {
  const plan: NewNotification[] = [];
  const tell = (
    userId: string,
    kind: NotificationKind,
    channels: NotificationChannel[],
    about: Pick<NewNotification, 'auctionId' | 'dealId' | 'ticketId'>,
    key = `event:${eventId}`
  ) => {
    for (const channel of channels) {
      plan.push({ userId, kind, channel, ...about, dedupeKey: `${kind}:${key}:${userId}:${channel}` });
    }
  };

  switch (topic) {
    case 'bid.placed': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      const { auctionId, leaderUserId, previousBidderUserId: previous } = e.data;
      if (previous && previous !== leaderUserId) {
        const window = Math.floor(at.getTime() / OUTBID_QUIET_MS);
        tell(previous, 'outbid', ['email'], { auctionId }, `auction:${auctionId}:${window}`);
      }
      break;
    }
    case 'auction.closed': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      const { auctionId, status, winnerUserId, sellerUserId, loserUserIds = [] } = e.data;
      if (status === 'sold') {
        // Winning is the one piece of news worth a text: the clock on the sale has started.
        if (winnerUserId) tell(winnerUserId, 'won', ['email', 'sms'], { auctionId });
        tell(sellerUserId, 'sold', ['email'], { auctionId });
      } else if (status === 'ended') {
        tell(sellerUserId, 'unsold', ['email'], { auctionId });
      }
      // The others who bid would otherwise only find out by coming back to look.
      if (status === 'sold' || status === 'ended') {
        for (const userId of new Set(loserUserIds)) {
          if (userId !== winnerUserId && userId !== sellerUserId) tell(userId, 'lost', ['email'], { auctionId });
        }
      }
      break;
    }
    case 'auction.approved': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      tell(e.data.sellerUserId, 'listing_approved', ['email'], { auctionId: e.data.auctionId });
      break;
    }
    case 'auction.cancelled': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      const { auctionId, sellerUserId, bidderUserIds = [], reviewRejected } = e.data;
      if (reviewRejected) tell(sellerUserId, 'listing_rejected', ['email'], { auctionId });
      for (const userId of new Set(bidderUserIds)) {
        if (userId !== sellerUserId) tell(userId, 'auction_cancelled', ['email'], { auctionId });
      }
      break;
    }
    case 'deal.updated': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success || e.data.quiet) break;
      const { dealId, auctionId, state, buyerUserId, sellerUserId, secondChance, reportedBy } = e.data;
      const { buyerConfirmed = false, sellerConfirmed = false } = e.data;
      const about = { dealId, auctionId };
      if (state === 'offered') {
        tell(buyerUserId, 'deal_offer', ['email', 'sms'], about);
      } else if (state === 'pending' && buyerConfirmed !== sellerConfirmed) {
        // One side said the sale happened. When the time runs out that stands for both,
        // so the other side is told while there is still time to confirm or object.
        tell(buyerConfirmed ? sellerUserId : buyerUserId, 'deal_confirm_waiting', ['email'], about, `deal:${dealId}`);
      } else if (state === 'pending' && secondChance) {
        // Once per deal: later changes while it is pending (a confirmation) say nothing new.
        tell(sellerUserId, 'deal_offer_accepted', ['email'], about, `deal:${dealId}`);
      } else if (state === 'disputed') {
        for (const userId of [buyerUserId, sellerUserId]) {
          if (userId !== reportedBy) tell(userId, 'deal_disputed', ['email'], about, `deal:${dealId}`);
        }
      } else if (state === 'completed' || state === 'cancelled') {
        const kind = state === 'completed' ? 'deal_completed' : 'deal_cancelled';
        for (const userId of [buyerUserId, sellerUserId]) tell(userId, kind, ['email'], about, `deal:${dealId}`);
      }
      break;
    }
    case 'message.sent': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      const { dealId, auctionId, receiverUserId } = e.data;
      const window = Math.floor(at.getTime() / MESSAGE_QUIET_MS);
      tell(receiverUserId, 'message', ['email'], { dealId, auctionId }, `deal:${dealId}:${window}`);
      break;
    }
    case 'fee.failed': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      // Once per fee: paying it and failing again later is a new fee event anyway.
      tell(e.data.userId, 'fee_failed', ['email'], {}, `fee:${e.data.feeId}`);
      break;
    }
    case 'ticket.updated': {
      const e = shapes[topic].safeParse(payload);
      if (e.success) tell(e.data.userId, 'ticket_update', ['email'], { ticketId: e.data.ticketId });
      break;
    }
    case 'verification.decided': {
      const e = shapes[topic].safeParse(payload);
      if (!e.success) break;
      if (e.data.status === 'approved') tell(e.data.userId, 'verification_approved', ['email'], {});
      if (e.data.status === 'rejected') tell(e.data.userId, 'verification_rejected', ['email'], {});
      break;
    }
    default:
  }
  return plan;
}

/** Writes notifications, due at once, skipping any whose key is already there. */
export async function queueNotifications(
  tx: DbOrTx,
  items: readonly NewNotification[],
  now: Date = new Date()
): Promise<void> {
  if (items.length === 0) return;
  await tx
    .insert(notifications)
    .values(items.map((item) => ({ ...item, nextAttemptAt: now })))
    .onConflictDoNothing({ target: notifications.dedupeKey });
}

/**
 * Turns the events not yet looked at into notifications. Safe on several instances:
 * each takes different rows.
 * @returns how many events were looked at.
 */
export async function queueFromOutbox(db: Db, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const events = await tx
      .select()
      .from(outbox)
      .where(isNull(outbox.notifiedAt))
      .orderBy(asc(outbox.id))
      .limit(200)
      .for('update', { skipLocked: true });
    if (events.length === 0) return 0;
    const fresh = events.filter((event) => now.getTime() - event.createdAt.getTime() <= STALE_EVENT_MS);
    await queueNotifications(
      tx,
      fresh.flatMap((event) => planNotifications(event.topic, event.payload, event.id, event.createdAt)),
      now
    );
    await tx
      .update(outbox)
      .set({ notifiedAt: now })
      .where(
        inArray(
          outbox.id,
          events.map((event) => event.id)
        )
      );
    return events.length;
  });
}

export interface NotifierDeps {
  db: Db;
  mailer: Mailer;
  sms: SmsSender;
  canReceiveMail: MailDomainCheck;
  /** The address of the client app, which the links point at. */
  clientUrl: string;
  log?: FastifyBaseLogger;
}

/** What a notification's text needs, read at the moment of sending. Null when what it was about is gone. */
async function factsFor(
  db: Db,
  clientUrl: string,
  row: typeof notifications.$inferSelect
): Promise<NotificationFacts | null> {
  if (row.kind === 'fee_failed') {
    return { car: '', price: null, link: `${clientUrl}/billing` };
  }
  if (row.kind === 'ticket_update') {
    return row.ticketId ? { car: '', price: null, link: `${clientUrl}/account/tickets/${row.ticketId}` } : null;
  }
  if (row.kind === 'verification_approved' || row.kind === 'verification_rejected') {
    return { car: '', price: null, link: `${clientUrl}/verification` };
  }
  if (!row.auctionId) return null;
  const [found] = await db
    .select({ auction: auctions, car: cars })
    .from(auctions)
    .innerJoin(cars, eq(cars.id, auctions.carId))
    .where(eq(auctions.id, row.auctionId));
  if (!found) return null;
  let priceAgorot = found.auction.currentPriceAgorot ?? found.auction.startPriceAgorot;
  let dealId = row.dealId;
  if (dealId) {
    const [deal] = await db.select({ price: deals.priceAgorot }).from(deals).where(eq(deals.id, dealId));
    if (!deal) return null;
    priceAgorot = deal.price;
  } else if (row.kind === 'won' || row.kind === 'sold') {
    // The sale's own page is where these two lead, when the reader has one.
    const [deal] = await db
      .select({ id: deals.id, price: deals.priceAgorot })
      .from(deals)
      .where(
        and(
          eq(deals.auctionId, row.auctionId),
          row.kind === 'won' ? eq(deals.buyerUserId, row.userId) : eq(deals.sellerUserId, row.userId)
        )
      )
      .orderBy(desc(deals.createdAt))
      .limit(1);
    if (deal) {
      dealId = deal.id;
      priceAgorot = deal.price;
    }
  }
  return {
    car: [found.car.year, found.car.make, found.car.model].filter(Boolean).join(' ') || 'the car',
    price: agorotToShekels(priceAgorot),
    link: dealId ? `${clientUrl}/deals/${dealId}` : `${clientUrl}/auctions/${row.auctionId}`,
  };
}

const retryPause = (attempts: number): number => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1));

/**
 * Sends the notifications that are due. One that cannot be sent to this user at all
 * (they turned the channel off, the address is not confirmed, the account is gone) is
 * marked skipped; a provider failure is tried again later, a few times.
 */
export async function sendDueNotifications(
  deps: NotifierDeps,
  now: Date = new Date()
): Promise<{ sent: number; skipped: number; failed: number }> {
  const { db } = deps;
  const result = { sent: 0, skipped: 0, failed: 0 };
  const due = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.status, 'pending'), lte(notifications.nextAttemptAt, now)))
    .orderBy(asc(notifications.id))
    .limit(50);

  for (const { id: notificationId } of due) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(notifications)
        .where(and(eq(notifications.id, notificationId), eq(notifications.status, 'pending')))
        .for('update', { skipLocked: true });
      if (!row) return;
      const finish = (status: 'sent' | 'skipped', reason?: string) =>
        tx
          .update(notifications)
          .set({ status, lastError: reason ?? null, sentAt: status === 'sent' ? now : null })
          .where(eq(notifications.id, row.id));

      const [user] = await tx.select().from(users).where(eq(users.id, row.userId));
      const email = row.channel === 'email';
      const reachable =
        user &&
        !user.deletedAt &&
        user.status !== 'BANNED' &&
        (email
          ? user.emailNotifications && user.isEmailVerified
          : user.smsNotifications && user.isPhoneVerified && Boolean(user.phone));
      if (!user || !reachable || !isNotificationKind(row.kind)) {
        await finish('skipped', 'recipient cannot be reached on this channel');
        result.skipped += 1;
        return;
      }
      if (email && !(await deps.canReceiveMail(user.email.split('@')[1] ?? ''))) {
        await finish('skipped', 'address cannot receive mail');
        result.skipped += 1;
        return;
      }
      const facts = await factsFor(db, deps.clientUrl, row);
      if (!facts) {
        await finish('skipped', 'what it was about no longer exists');
        result.skipped += 1;
        return;
      }

      try {
        if (email) {
          await deps.mailer.send(notificationEmail(row.kind, user.preferredLanguage, user.email, facts));
        } else {
          await deps.sms.send({ to: user.phone!, body: notificationSms(row.kind, user.preferredLanguage, facts) });
        }
        await finish('sent');
        result.sent += 1;
        await recordApiCall(db, { service: row.channel, ok: true, metadata: { kind: row.kind } });
      } catch (error) {
        const attempts = row.attempts + 1;
        const giveUp = attempts >= MAX_SEND_ATTEMPTS;
        const message = error instanceof Error ? error.message : 'send failed';
        await tx
          .update(notifications)
          .set({
            attempts,
            lastError: message.slice(0, 300),
            status: giveUp ? 'failed' : 'pending',
            nextAttemptAt: new Date(now.getTime() + retryPause(attempts)),
          })
          .where(eq(notifications.id, row.id));
        if (giveUp) result.failed += 1;
        deps.log?.warn({ notificationId: row.id, kind: row.kind, attempts }, 'notification not sent');
        await recordApiCall(db, {
          service: row.channel,
          ok: false,
          errorMessage: message,
          metadata: { kind: row.kind },
        });
      }
    });
  }
  return result;
}

/** Sent and skipped notifications older than 90 days are deleted. */
export async function deleteOldNotifications(db: Db, now: Date = new Date()): Promise<void> {
  await db
    .delete(notifications)
    .where(
      and(
        sql`${notifications.status} <> 'pending'`,
        lte(notifications.createdAt, new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000))
      )
    );
}
