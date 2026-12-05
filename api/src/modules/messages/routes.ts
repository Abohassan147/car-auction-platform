/**
 * Messages between the two sides of a deal.
 *
 * A conversation belongs to a deal, not to an auction: when a winner backs out and the
 * next bidder takes the car, the seller has two conversations and neither buyer can
 * see the other's. The routes still accept an auction id, the way the chat panel on
 * the auction page asks, and find the caller's deal on it.
 */
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.ts';
import {
  cars,
  auctions,
  deals,
  messages,
  outbox,
  users,
  type Deal,
  type DealState,
  type User,
} from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { limit, requireUser } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import type { MarketContext } from '../context.ts';

/** The newest messages of a conversation that a page loads. */
export const MESSAGE_LIST_LIMIT = 500;
export const MESSAGE_MAX_LENGTH = 2000;

/** Deals whose two sides were, at some point, put in touch with each other. */
const CONVERSATION_STATES: DealState[] = ['pending', 'disputed', 'completed', 'cancelled'];
/** While the sale is in progress or done. A deal that fell through can be read, not added to. */
const WRITABLE_STATES: DealState[] = ['pending', 'disputed', 'completed'];

const emptyAsMissing = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());

const where = z.object({
  dealId: emptyAsMissing(uuid),
  auctionId: emptyAsMissing(uuid),
  /** Older names for the auction id, still sent by the chat panel. */
  context: emptyAsMissing(uuid),
  carId: emptyAsMissing(uuid),
  /** The other side, for a seller who has had more than one buyer on an auction. */
  withUserId: emptyAsMissing(uuid),
  receiverId: emptyAsMissing(uuid),
});

const sendBody = where.extend({
  text: z
    .string()
    .max(MESSAGE_MAX_LENGTH * 2)
    // Line breaks are kept; other control characters have no place in a message.
    // eslint-disable-next-line no-control-regex
    .transform((value) => value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim())
    .pipe(z.string().min(1, 'Message is required').max(MESSAGE_MAX_LENGTH)),
});

type Where = z.infer<typeof where>;

const NO_CONVERSATION = () =>
  new AppError(403, 'CHAT_UNAVAILABLE', 'Messages are available to the buyer and the seller once an auction is sold.');

/** The caller's conversations on an auction (or the one named), newest deal first. */
async function conversations(db: Db, user: User, query: Where): Promise<Deal[]> {
  const auctionId = query.auctionId ?? query.context;
  if (!query.dealId && !auctionId) {
    throw new AppError(400, 'VALIDATION_ERROR', 'A deal or an auction is required');
  }
  const peer = query.withUserId ?? query.receiverId;
  const rows = await db
    .select()
    .from(deals)
    .where(
      and(
        query.dealId ? eq(deals.id, query.dealId) : eq(deals.auctionId, auctionId!),
        inArray(deals.state, CONVERSATION_STATES),
        // An administrator settling a dispute reads what the two sides wrote.
        user.role === 'admin' && query.dealId
          ? undefined
          : or(eq(deals.buyerUserId, user.id), eq(deals.sellerUserId, user.id)),
        peer ? or(eq(deals.buyerUserId, peer), eq(deals.sellerUserId, peer)) : undefined
      )
    )
    .orderBy(desc(deals.createdAt));
  return rows;
}

const isParty = (deal: Deal, user: User): boolean => deal.buyerUserId === user.id || deal.sellerUserId === user.id;

/** Routes under /api/messages. */
export function messageRoutes(ctx: MarketContext) {
  const { db } = ctx;
  const sender = alias(users, 'sender');
  const receiver = alias(users, 'receiver');

  const person = (row: { id: string; name: string; profilePictureKey: string | null }) => ({
    _id: row.id,
    id: row.id,
    name: row.name,
    profilePicture: row.profilePictureKey ? ctx.media(row.profilePictureKey) : null,
  });

  async function load(dealId: string, messageId?: string) {
    const rows = await db
      .select({ message: messages, sender, receiver })
      .from(messages)
      .innerJoin(sender, eq(sender.id, messages.senderId))
      .innerJoin(receiver, eq(receiver.id, messages.receiverId))
      .where(and(eq(messages.dealId, dealId), messageId ? eq(messages.id, messageId) : undefined))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(MESSAGE_LIST_LIMIT);
    return rows.reverse().map((row) => ({
      _id: row.message.id,
      id: row.message.id,
      dealId: row.message.dealId,
      auctionId: row.message.auctionId,
      text: row.message.text,
      createdAt: row.message.createdAt,
      senderId: person(row.sender),
      receiverId: person(row.receiver),
    }));
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.get('/', limit(120), async (request) => {
      const user = requireUser(request);
      const [deal] = await conversations(db, user, parse(where, request.query));
      if (!deal) throw NO_CONVERSATION();
      return {
        items: await load(deal.id),
        dealId: deal.id,
        canSend: isParty(deal, user) && WRITABLE_STATES.includes(deal.state),
      };
    });

    app.get('/threads', limit(120), async (request) => {
      const user = requireUser(request);
      const mine = (await conversations(db, user, parse(where, request.query))).filter((deal) => isParty(deal, user));
      if (mine.length === 0) throw NO_CONVERSATION();
      const peerOf = (deal: Deal) => (deal.buyerUserId === user.id ? deal.sellerUserId : deal.buyerUserId);
      const [people, stats] = await Promise.all([
        db
          .select({ id: users.id, name: users.name, profilePictureKey: users.profilePictureKey })
          .from(users)
          .where(inArray(users.id, mine.map(peerOf))),
        db
          .select({
            dealId: messages.dealId,
            count: sql<number>`count(*)::int`,
            lastMessageAt: sql<Date | null>`max(${messages.createdAt})`,
          })
          .from(messages)
          .where(
            inArray(
              messages.dealId,
              mine.map((deal) => deal.id)
            )
          )
          .groupBy(messages.dealId),
      ]);
      return {
        items: mine.map((deal) => {
          const peer = people.find((row) => row.id === peerOf(deal));
          const stat = stats.find((row) => row.dealId === deal.id);
          return {
            // The chat panel names a conversation by the other person.
            _id: peerOf(deal),
            dealId: deal.id,
            user: peer ? person(peer) : null,
            count: stat?.count ?? 0,
            lastMessageAt: stat?.lastMessageAt ?? null,
          };
        }),
      };
    });

    // How to reach the other side. Only while the sale is in progress or done: a deal
    // that fell through no longer gives out anyone's phone number.
    app.get('/contact', limit(120), async (request) => {
      const user = requireUser(request);
      const found = (await conversations(db, user, parse(where, request.query))).filter((deal) => isParty(deal, user));
      const deal = found[0];
      if (!deal) throw NO_CONVERSATION();
      const role = deal.sellerUserId === user.id ? 'seller' : 'winner';
      if (!WRITABLE_STATES.includes(deal.state)) return { role, contact: null };
      const [other] = await db
        .select()
        .from(users)
        .where(eq(users.id, role === 'seller' ? deal.buyerUserId : deal.sellerUserId));
      if (!other) return { role, contact: null };
      return {
        role,
        contact: { ...person(other), email: other.email, phone: other.isPhoneVerified ? other.phone : null },
      };
    });

    app.post('/', limit(30), async (request, reply) => {
      const user = requireUser(request);
      const body = parse(sendBody, request.body);
      const [deal] = (await conversations(db, user, body)).filter((candidate) => isParty(candidate, user));
      if (!deal) throw NO_CONVERSATION();
      if (!WRITABLE_STATES.includes(deal.state)) {
        throw new AppError(409, 'CHAT_CLOSED', 'This sale did not go through; the conversation is closed.');
      }
      const receiverId = deal.buyerUserId === user.id ? deal.sellerUserId : deal.buyerUserId;
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(messages)
          .values({ dealId: deal.id, auctionId: deal.auctionId, senderId: user.id, receiverId, text: body.text })
          .returning({ id: messages.id });
        await tx.insert(outbox).values({
          topic: 'message.sent',
          payload: { dealId: deal.id, auctionId: deal.auctionId, senderUserId: user.id, receiverUserId: receiverId },
        });
        return row!.id;
      });
      const [message] = await load(deal.id, id);
      return reply.status(201).send(message);
    });
  };
}

/** For the bell: the newest message someone else sent the user in each deal. */
export async function messageNotifications(db: Db, userId: string, since: Date) {
  const rows = await db
    .selectDistinctOn([messages.dealId], {
      dealId: messages.dealId,
      auctionId: messages.auctionId,
      at: messages.createdAt,
      year: cars.year,
      make: cars.make,
      model: cars.model,
    })
    .from(messages)
    .innerJoin(auctions, eq(auctions.id, messages.auctionId))
    .innerJoin(cars, eq(cars.id, auctions.carId))
    .where(and(eq(messages.receiverId, userId), gte(messages.createdAt, since)))
    .orderBy(asc(messages.dealId), desc(messages.createdAt));
  return rows.map((row) => ({
    type: 'message',
    at: row.at,
    amount: null,
    auctionId: row.auctionId,
    dealId: row.dealId,
    title: [row.year, row.make, row.model].filter(Boolean).join(' ') || 'Car',
  }));
}
