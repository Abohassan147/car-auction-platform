/**
 * Support tickets: something a user asks the administrators for, and the conversation
 * that follows. Ported from server/src/controllers/ticketController.js.
 *
 * What changed on purpose: a sale that did not go through is reported in its deal
 * room, which is where an administrator settles it, so tickets have no such kind any
 * more; and resolving a ticket acts through the same rules as doing the thing by hand
 * (an auction is cancelled, never just relabelled; a car is removed, not erased).
 */
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AUCTION_FINAL_STATUSES, type AuctionStatus } from '@shared';
import {
  auctions,
  cars,
  deals,
  outbox,
  TICKET_STATUSES,
  TICKET_TYPES,
  ticketMessages,
  tickets,
  users,
  type Ticket,
  type TicketStatus,
  type TicketType,
  type User,
} from '../../db/schema.ts';
import type { DbOrTx } from '../../db/client.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { limit, requireRole, requireUser } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { getPagination, paginate } from '../auctions/query.ts';
import { assertOwnerMayCancel, cancelAuction } from '../auctions/service.ts';
import { deleteCar } from '../cars/service.ts';
import type { MarketContext } from '../context.ts';
import { claimUploads, presentAttachments } from '../media/uploads.ts';
import { reportDeal } from '../money/deals.ts';

export const MAX_TICKET_ATTACHMENTS = 5;
export const ADMIN_LIST_LIMIT = 200;
/** Open tickets one user may have that are not about a particular auction. */
export const MAX_OPEN_GENERAL_TICKETS = 5;

const ACTIVE: TicketStatus[] = ['open', 'in_review', 'waiting_for_user'];
const CLOSED: TicketStatus[] = ['resolved', 'rejected'];
/** Only the car's seller may ask for these. */
const OWNER_ONLY: TicketType[] = ['request_auction_stop', 'request_car_removal'];
const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];

/** Text a person typed: markup characters and control characters are dropped, line breaks stay. */
const plainText = (max: number) =>
  z
    .string()
    .max(max * 2)
    // eslint-disable-next-line no-control-regex
    .transform((value) => value.replace(/[<>\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim())
    .pipe(z.string().max(max));

const optionalId = z.preprocess((value) => (value === '' || value === null ? undefined : value), uuid.optional());

const createBody = z.object({
  auctionId: optionalId,
  carId: optionalId,
  reason: plainText(5000).pipe(z.string().min(1, 'reason is required')),
  // Written out so that the old "sale not completed" kind gets its own answer below.
  type: z.enum([...TICKET_TYPES, 'no_completion_of_deal']),
  attachments: z
    .array(z.union([z.string().max(200), z.object({ key: z.string().max(200) }).transform((item) => item.key)]))
    .max(MAX_TICKET_ATTACHMENTS, `At most ${MAX_TICKET_ATTACHMENTS} attachments are allowed`)
    .default([]),
});
const replyBody = z.object({ message: plainText(5000).pipe(z.string().min(1, 'Message is required')) });
const adminReplyBody = z.object({ message: plainText(5000).default(''), internalNote: plainText(5000).default('') });
const statusBody = z.object({
  // 'approved' is the old spelling of 'resolved'.
  status: z.enum([...TICKET_STATUSES, 'approved']).transform((value) => (value === 'approved' ? 'resolved' : value)),
  resolutionNote: plainText(5000).optional(),
});
const reportBody = z.object({ reason: plainText(1000).pipe(z.string().min(10, 'Please describe what happened')) });
const idParams = z.object({ id: uuid });
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
});

const NOT_FOUND = () => new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');

/** Routes under /api: /tickets, /admin/tickets and the report shortcut on an auction. */
export function ticketRoutes(ctx: MarketContext) {
  const { db } = ctx;

  /* ---------- reading ---------- */

  const ticketRows = () =>
    db
      .select({
        ticket: tickets,
        owner: { id: users.id, name: users.name, email: users.email, role: users.role },
        auction: { id: auctions.id, status: auctions.status, endsAt: auctions.endsAt },
        car: { id: cars.id, make: cars.make, model: cars.model, year: cars.year, plateNumber: cars.plateNumber },
      })
      .from(tickets)
      .innerJoin(users, eq(users.id, tickets.userId))
      .leftJoin(auctions, eq(auctions.id, tickets.auctionId))
      .leftJoin(cars, eq(cars.id, tickets.carId));
  type Row = Awaited<ReturnType<typeof ticketRows>>[number];

  const withId = <T extends { id: string }>(row: T | null) => (row ? { _id: row.id, ...row } : null);

  /** A ticket as its owner or an administrator sees it; `forAdmin` adds who the owner is. */
  async function present(row: Row, forAdmin: boolean, withFiles = true) {
    const { ticket } = row;
    return {
      _id: ticket.id,
      id: ticket.id,
      type: ticket.type,
      status: ticket.status,
      reason: ticket.reason,
      attachments: withFiles ? await presentAttachments(ctx.uploads, ticket.attachments) : [],
      resolutionNote: ticket.resolutionNote,
      userId: forAdmin ? withId(row.owner) : ticket.userId,
      auctionId: withId(row.auction),
      carId: withId(row.car),
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      lastMessageAt: ticket.lastMessageAt,
      // An internal note is not the owner's "last message".
      lastMessage:
        ticket.lastMessageAt && (forAdmin || !ticket.lastMessageInternal)
          ? {
              createdAt: ticket.lastMessageAt,
              body: ticket.lastMessageSnippet ?? '',
              internal: ticket.lastMessageInternal,
              by: ticket.lastMessageBy,
            }
          : null,
    };
  }

  async function loadRow(id: string): Promise<Row> {
    const [row] = await ticketRows().where(eq(tickets.id, id));
    if (!row) throw NOT_FOUND();
    return row;
  }

  /** The owner's ticket. Someone else's looks exactly like one that does not exist. */
  async function loadOwn(id: string, user: User): Promise<Row> {
    const row = await loadRow(id);
    if (row.ticket.userId !== user.id) throw NOT_FOUND();
    return row;
  }

  async function conversation(ticketId: string, forAdmin: boolean) {
    const rows = await db
      .select({
        message: ticketMessages,
        sender: { id: users.id, name: users.name, email: users.email, role: users.role },
      })
      .from(ticketMessages)
      .innerJoin(users, eq(users.id, ticketMessages.senderId))
      .where(and(eq(ticketMessages.ticketId, ticketId), forAdmin ? undefined : eq(ticketMessages.internal, false)))
      .orderBy(ticketMessages.createdAt, ticketMessages.id);
    return rows.map(({ message, sender }) => presentMessage(message, sender, forAdmin));
  }

  function presentMessage(
    message: typeof ticketMessages.$inferSelect,
    sender: { id: string; name: string; email: string; role: User['role'] },
    forAdmin: boolean
  ) {
    return {
      _id: message.id,
      id: message.id,
      ticketId: message.ticketId,
      // The owner sees who answered by name; an administrator's address stays inside.
      senderId: {
        _id: sender.id,
        id: sender.id,
        name: sender.name,
        role: sender.role,
        ...(forAdmin ? { email: sender.email } : {}),
      },
      body: message.body,
      internal: message.internal,
      createdAt: message.createdAt,
    };
  }

  /* ---------- writing ---------- */

  /**
   * Adds a message and moves the ticket along: an answer from the user to a ticket
   * waiting for them, or a first answer from staff, puts it in review.
   */
  async function appendMessage(
    tx: DbOrTx,
    ticket: Ticket,
    sender: User,
    body: string,
    options: { internal?: boolean; fromUser?: boolean } = {}
  ) {
    const internal = options.internal === true;
    const [message] = await tx
      .insert(ticketMessages)
      .values({ ticketId: ticket.id, senderId: sender.id, body, internal })
      .returning();
    const moves =
      (options.fromUser && ticket.status === 'waiting_for_user') || (!options.fromUser && ticket.status === 'open');
    const [updated] = await tx
      .update(tickets)
      .set({
        lastMessageAt: message!.createdAt,
        lastMessageBy: sender.id,
        lastMessageSnippet: body.slice(0, 280),
        lastMessageInternal: internal,
        ...(moves ? { status: 'in_review' as const } : {}),
      })
      .where(eq(tickets.id, ticket.id))
      .returning();
    return { message: message!, ticket: updated! };
  }

  const announce = (tx: DbOrTx, ticket: Ticket, kind: 'reply' | 'status') =>
    tx
      .insert(outbox)
      .values({ topic: 'ticket.updated', payload: { ticketId: ticket.id, userId: ticket.userId, kind } });

  /** What a ticket is about. Either may be missing. */
  async function loadSubjects(auctionId?: string, carId?: string) {
    let auction: typeof auctions.$inferSelect | undefined;
    if (auctionId) {
      [auction] = await db.select().from(auctions).where(eq(auctions.id, auctionId));
      if (!auction) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
    }
    const wantedCar = auction?.carId ?? carId;
    let car: typeof cars.$inferSelect | undefined;
    if (wantedCar) {
      [car] = await db.select().from(cars).where(eq(cars.id, wantedCar));
      if (!car) throw new AppError(404, 'CAR_NOT_FOUND', 'Car not found');
    }
    return { auction, car };
  }

  async function createTicket(user: User, body: z.infer<typeof createBody>, now = new Date()) {
    if (body.type === 'no_completion_of_deal') {
      throw new AppError(400, 'USE_DEAL_ROOM', 'Report a sale that did not go through from its deal page.');
    }
    const type: TicketType = body.type;
    const { auction, car } = await loadSubjects(body.auctionId, body.carId);

    if (OWNER_ONLY.includes(type)) {
      if (!car || car.createdBy !== user.id) {
        throw new AppError(403, 'FORBIDDEN', 'Only the owner can request this action');
      }
      if (type === 'request_auction_stop') {
        if (!auction) throw new AppError(400, 'VALIDATION_ERROR', 'Auction is required');
        if (finalStatuses.includes(auction.status)) {
          throw new AppError(400, 'AUCTION_NOT_CANCELLABLE', 'This auction is already over.');
        }
        let mayCancelDirectly = true;
        try {
          assertOwnerMayCancel(auction, user.id, now);
        } catch {
          mayCancelDirectly = false;
        }
        if (mayCancelDirectly) {
          throw new AppError(400, 'NO_TICKET_NEEDED', 'Cancellation still allowed directly; no ticket needed');
        }
      }
    }

    if (!auction) {
      const [open] = await db
        .select({ count: count() })
        .from(tickets)
        .where(and(eq(tickets.userId, user.id), inArray(tickets.status, ACTIVE), sql`${tickets.auctionId} is null`));
      if ((open?.count ?? 0) >= MAX_OPEN_GENERAL_TICKETS) {
        throw new AppError(
          409,
          'TOO_MANY_TICKETS',
          'You have several open tickets already. Please wait for an answer.'
        );
      }
    }

    try {
      return await db.transaction(async (tx) => {
        const files = await claimUploads(tx, user, 'ticket_attachment', body.attachments, now);
        const [ticket] = await tx
          .insert(tickets)
          .values({
            userId: user.id,
            auctionId: auction?.id ?? null,
            carId: car?.id ?? null,
            type,
            reason: body.reason,
            attachments: files.map((file) => file.id),
          })
          .returning();
        return (await appendMessage(tx, ticket!, user, body.reason, { fromUser: true })).ticket;
      });
    } catch (error) {
      if (isUniqueViolation(error, 'tickets_one_active_per_auction')) {
        throw new AppError(409, 'TICKET_EXISTS', 'You already have an active ticket of this type for this auction');
      }
      throw error;
    }
  }

  /** Carries out what a resolved ticket asked for, as the administrator resolving it. */
  async function applyResolution(admin: User, ticket: Ticket): Promise<Record<string, unknown>> {
    if (ticket.type === 'request_auction_stop' && ticket.auctionId) {
      const [auction] = await db.select().from(auctions).where(eq(auctions.id, ticket.auctionId));
      if (!auction || finalStatuses.includes(auction.status)) return { effect: 'none' };
      await cancelAuction(ctx, admin, auction.id);
      return { effect: 'auction_cancelled', auctionId: auction.id };
    }
    if (ticket.type === 'request_car_removal' && ticket.carId) {
      const [car] = await db.select().from(cars).where(eq(cars.id, ticket.carId));
      if (!car || car.deletedAt) return { effect: 'none' };
      const removed = await deleteCar(ctx, admin, car.id);
      return { effect: 'car_removed', carId: car.id, cancelledAuctions: removed.cancelledAuctions };
    }
    return { effect: 'none' };
  }

  const admin = (request: FastifyRequest) => requireRole(request, 'admin');

  return async function routes(app: FastifyInstance): Promise<void> {
    /* ---------- the user's own tickets ---------- */

    app.post('/tickets', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const ticket = await createTicket(user, parse(createBody, request.body));
      return reply.status(201).send(await present(await loadRow(ticket.id), false));
    });

    app.get('/tickets/me', async (request) => {
      const user = requireUser(request);
      const page = getPagination(parse(pageQuery, request.query));
      const [rows, [total]] = await Promise.all([
        ticketRows()
          .where(eq(tickets.userId, user.id))
          .orderBy(sql`coalesce(${tickets.lastMessageAt}, ${tickets.createdAt}) desc`)
          .limit(page.limit)
          .offset(page.offset),
        db.select({ count: count() }).from(tickets).where(eq(tickets.userId, user.id)),
      ]);
      const items = await Promise.all(rows.map((row) => present(row, false, false)));
      return paginate(items, total?.count ?? 0, page);
    });

    app.get('/tickets/:id', async (request) => {
      const user = requireUser(request);
      const row = await loadOwn(parse(idParams, request.params).id, user);
      return { ticket: await present(row, false), messages: await conversation(row.ticket.id, false) };
    });

    app.post('/tickets/:id/reply', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const { ticket } = await loadOwn(parse(idParams, request.params).id, user);
      if (CLOSED.includes(ticket.status)) throw new AppError(400, 'TICKET_CLOSED', 'This ticket is closed');
      const { message } = await db.transaction((tx) =>
        appendMessage(tx, ticket, user, parse(replyBody, request.body).message, { fromUser: true })
      );
      return reply.status(201).send({
        message: presentMessage(message, user, false),
        ticket: await present(await loadRow(ticket.id), false),
      });
    });

    // Where the auction page sends "the sale was not completed": the deal is reported,
    // which is what an administrator settles.
    app.post('/auctions/:id/reports/no-completion', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      const { reason } = parse(reportBody, request.body);
      const [deal] = await db
        .select()
        .from(deals)
        .where(
          and(
            eq(deals.auctionId, id),
            inArray(deals.state, ['pending', 'disputed']),
            sql`${user.id} in (${deals.buyerUserId}, ${deals.sellerUserId})`
          )
        )
        .orderBy(desc(deals.createdAt))
        .limit(1);
      if (!deal) {
        throw new AppError(409, 'NO_OPEN_DEAL', 'There is no sale in progress on this auction that you are part of.');
      }
      const reported = await reportDeal(db, deal.id, user.id, reason);
      return reply.status(201).send({ ok: true, dealId: reported.id, state: reported.state });
    });

    /* ---------- administrators ---------- */

    app.get('/admin/tickets', async (request) => {
      admin(request);
      const [rows, [total]] = await Promise.all([
        ticketRows()
          .orderBy(sql`coalesce(${tickets.lastMessageAt}, ${tickets.createdAt}) desc`)
          .limit(ADMIN_LIST_LIMIT),
        db.select({ count: count() }).from(tickets),
      ]);
      return { items: await Promise.all(rows.map((row) => present(row, true, false))), total: total?.count ?? 0 };
    });

    app.get('/admin/tickets/:id', async (request) => {
      admin(request);
      const row = await loadRow(parse(idParams, request.params).id);
      return { ticket: await present(row, true), messages: await conversation(row.ticket.id, true) };
    });

    app.post('/admin/tickets/:id/reply', async (request, reply) => {
      const actor = admin(request);
      const body = parse(adminReplyBody, request.body);
      if (!body.message && !body.internalNote) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Message or internal note is required');
      }
      const row = await loadRow(parse(idParams, request.params).id);
      const created = await db.transaction(async (tx) => {
        const messages = [];
        let ticket = row.ticket;
        if (body.message) {
          const added = await appendMessage(tx, ticket, actor, body.message);
          ticket = added.ticket;
          messages.push(added.message);
          await announce(tx, ticket, 'reply');
        }
        if (body.internalNote) {
          messages.push((await appendMessage(tx, ticket, actor, body.internalNote, { internal: true })).message);
        }
        await recordAdminAction(tx, request, {
          action: 'reply_service_ticket',
          targetType: 'ServiceTicket',
          targetId: ticket.id,
          metadata: { hasReply: Boolean(body.message), hasInternalNote: Boolean(body.internalNote) },
        });
        return messages;
      });
      return reply.status(201).send({
        messages: created.map((message) => presentMessage(message, actor, true)),
        ticket: await present(await loadRow(row.ticket.id), true),
      });
    });

    app.patch('/admin/tickets/:id/status', async (request) => {
      const actor = admin(request);
      const body = parse(statusBody, request.body);
      const { ticket } = await loadRow(parse(idParams, request.params).id);
      // What the ticket asked for is done first: if it cannot be (the car was sold in
      // the meantime), the ticket stays as it was and the administrator sees why.
      const effect =
        body.status === 'resolved' && ticket.status !== 'resolved' ? await applyResolution(actor, ticket) : {};
      await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(tickets)
          .set({
            status: body.status,
            ...(body.resolutionNote === undefined ? {} : { resolutionNote: body.resolutionNote || null }),
            resolvedBy: CLOSED.includes(body.status) ? actor.id : null,
          })
          .where(eq(tickets.id, ticket.id))
          .returning();
        if (updated!.status !== ticket.status) await announce(tx, updated!, 'status');
        await recordAdminAction(tx, request, {
          action: 'update_ticket_status',
          targetType: 'ServiceTicket',
          targetId: ticket.id,
          metadata: { status: body.status, statusBefore: ticket.status, ...effect },
        });
      });
      return present(await loadRow(ticket.id), true);
    });
  };
}
