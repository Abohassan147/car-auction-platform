/**
 * The money and deal routes: cards on file, deposits, fees and receipts, the deal room
 * and its actions, and what administrators see and decide.
 */
import { and, count, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agorotToShekels, commissionFor, depositFor, type CommissionRule, type MoneySettings } from '@shared';
import {
  DEAL_DOCUMENT_KINDS,
  auctions,
  cars,
  dealDocuments,
  deals,
  outbox,
  uploads,
  depositHolds,
  fees,
  invoices,
  subscriptions,
  users,
  type Deal,
  type Fee,
  type User,
} from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { limit, requireOwner, requireRole, requireUser, requireVerifiedTrader } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { resolveImages } from '../../services/media.ts';
import { PaymentError, SANDBOX_CARDS, type SandboxProvider } from '../../services/payments.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import { getPagination, paginate } from '../auctions/query.ts';
import type { MarketContext } from '../context.ts';
import { claimUploads, deleteUploads, presentAttachments } from '../media/uploads.ts';
import { dealEvent } from './openDeal.ts';
import { addCard, asAppError, listCards, presentCard, removeCard, setDefaultCard } from './cards.ts';
import {
  ADMIN_OUTCOMES,
  acceptOffer,
  cancelDeal,
  confirmDeal,
  declineOffer,
  reportDeal,
  resolveDeal,
  sideOf,
} from './deals.ts';
import { addFee, collectFee, payFee } from './fees.ts';
import { placeDeposit } from './holds.ts';
import { loadMoneySettings, moneySettingsSchema, saveMoneySettings } from './settings.ts';
import { activePlan, setRenewal, subscribe, useIncludedFeature } from './subscriptions.ts';

const idParams = z.object({ id: uuid });
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
});

const carTitle = (car: { year: number | null; make: string | null; model: string | null }): string =>
  [car.year, car.make, car.model].filter(Boolean).join(' ') || 'Car';

const presentFee = (fee: Fee) => ({
  id: fee.id,
  kind: fee.kind,
  amount: agorotToShekels(fee.amountAgorot),
  status: fee.status,
  dealId: fee.dealId,
  auctionId: fee.auctionId,
  createdAt: fee.createdAt,
  paidAt: fee.paidAt,
  ...(fee.status === 'failed' ? { problem: fee.lastError } : {}),
});

/** The parts of the fee schedule a user is shown before they commit to anything. */
export const presentTerms = (settings: MoneySettings) => ({
  enabled: settings.enabled,
  depositTiers: settings.depositTiers,
  buyerCommission: settings.buyerCommission,
  sellerCommission: settings.sellerCommission,
  dealDeadlineDays: settings.dealDeadlineDays,
  secondChanceHours: settings.secondChanceHours,
  featuredFee: settings.featuredFee,
  dealerPlans: settings.dealerPlans,
});

/** Routes under /api/payments. */
export function paymentRoutes(ctx: MarketContext) {
  const { db, payments } = ctx;

  /** The user's plan as the billing page shows it, or null when they have none. */
  async function presentSubscription(userId: string, settings: MoneySettings) {
    const [subscription] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), eq(subscriptions.status, 'active')));
    if (!subscription) return null;
    const plan = settings.dealerPlans.find((candidate) => candidate.id === subscription.planId);
    const active = await activePlan(db, userId, new Date(), settings);
    return {
      id: subscription.id,
      planId: subscription.planId,
      name: plan?.name ?? subscription.planId,
      monthlyFee: plan?.monthlyFee ?? null,
      periodStart: subscription.periodStart,
      periodEnd: subscription.periodEnd,
      renews: !subscription.cancelAtPeriodEnd,
      /** False while the period's fee is unpaid: the plan gives nothing until it is. */
      active: active !== null,
      featuredLeft: active?.featuredLeft ?? 0,
    };
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    // Everything the billing page shows.
    app.get('/', async (request) => {
      const user = requireUser(request);
      const [settings, cards, feeRows, invoiceRows] = await Promise.all([
        loadMoneySettings(db),
        listCards(db, user.id),
        db.select().from(fees).where(eq(fees.userId, user.id)).orderBy(desc(fees.createdAt)).limit(50),
        db.select().from(invoices).where(eq(invoices.userId, user.id)).orderBy(desc(invoices.number)).limit(50),
      ]);
      return {
        terms: presentTerms(settings),
        subscription: await presentSubscription(user.id, settings),
        /** Plans are for verified dealers. */
        canSubscribe: user.role === 'dealer' && settings.enabled && settings.dealerPlans.length > 0,
        provider: payments?.name ?? null,
        // The stand-in's test numbers, so nobody has to guess them or try a real card.
        testCards:
          payments?.name === 'sandbox'
            ? Object.entries(SANDBOX_CARDS).map(([number, card]) => ({ number, brand: card.brand, note: card.note }))
            : [],
        methods: cards.map(presentCard),
        fees: feeRows.map(presentFee),
        unpaid: feeRows.filter((fee) => fee.status === 'failed').length,
        invoices: invoiceRows.map((invoice) => ({
          id: invoice.id,
          number: invoice.number,
          description: invoice.description,
          net: agorotToShekels(invoice.netAgorot),
          vat: agorotToShekels(invoice.vatAgorot),
          total: agorotToShekels(invoice.totalAgorot),
          issuedAt: invoice.issuedAt,
        })),
      };
    });

    // Stands in for the payment provider's own card page, and exists only with the
    // stand-in provider: with a real one the browser gives the card to the provider.
    if (payments?.name === 'sandbox') {
      const card = z.object({
        number: z.string().min(12).max(23),
        expMonth: z.coerce.number().int().min(1).max(12),
        expYear: z.coerce.number().int().min(2000).max(2100),
      });
      app.post('/sandbox/tokenize', limit(20), async (request) => {
        requireUser(request);
        try {
          return { setupToken: (payments as SandboxProvider).tokenize(parse(card, request.body)) };
        } catch (error) {
          throw error instanceof PaymentError ? asAppError(error) : error;
        }
      });
    }

    app.post('/methods', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const { setupToken } = parse(z.object({ setupToken: z.string().min(8).max(2000) }), request.body);
      const card = await addCard(db, payments, user.id, setupToken);
      return reply.status(201).send({ method: presentCard(card) });
    });

    app.post('/methods/:id/default', limit(20), async (request) => {
      const user = requireUser(request);
      await setDefaultCard(db, user.id, parse(idParams, request.params).id);
      return { methods: (await listCards(db, user.id)).map(presentCard) };
    });

    app.delete('/methods/:id', limit(20), async (request) => {
      const user = requireUser(request);
      await removeCard(db, user.id, parse(idParams, request.params).id);
      return { methods: (await listCards(db, user.id)).map(presentCard) };
    });

    app.post('/subscription', limit(5), async (request, reply) => {
      const user = requireVerifiedTrader(request);
      const { planId } = parse(z.object({ planId: z.string().min(1).max(40) }), request.body);
      const subscription = await subscribe(db, user, planId);
      // Charged at once, so the dealer knows where they stand before leaving the page.
      const [fee] = await db.select().from(fees).where(eq(fees.subscriptionId, subscription.id));
      const collected = fee ? await collectFee(db, payments, fee.id) : undefined;
      const settings = await loadMoneySettings(db);
      return reply.status(201).send({
        subscription: await presentSubscription(user.id, settings),
        fee: collected ? presentFee(collected) : null,
      });
    });

    app.post('/subscription/renewal', limit(10), async (request) => {
      const user = requireUser(request);
      const { renew } = parse(z.object({ renew: z.boolean() }), request.body);
      await setRenewal(db, user.id, renew);
      return { subscription: await presentSubscription(user.id, await loadMoneySettings(db)) };
    });

    app.post('/fees/:id/pay', limit(10), async (request) => {
      const user = requireUser(request);
      return { fee: presentFee(await payFee(db, payments, user.id, parse(idParams, request.params).id)) };
    });
  };
}

/** POST /api/auctions/:id/deposit and /feature: registered beside the auction routes. */
export function auctionMoneyRoutes(ctx: MarketContext) {
  const { db, payments } = ctx;

  return async function routes(app: FastifyInstance): Promise<void> {
    app.post('/:id/deposit', limit(10), async (request, reply) => {
      const user = requireVerifiedTrader(request);
      const hold = await placeDeposit(db, payments, user, parse(idParams, request.params).id);
      return reply.status(201).send({
        deposit: {
          required: true,
          amount: agorotToShekels(hold.amountAgorot),
          held: hold.status === 'held',
          // It was just blocked on one.
          hasCard: true,
        },
      });
    });

    // The seller pays to have the listing shown ahead of the others while it runs.
    app.post('/:id/feature', limit(5), async (request) => {
      const user = requireVerifiedTrader(request);
      const { id } = parse(idParams, request.params);
      const settings = await loadMoneySettings(db);
      if (!settings.enabled || settings.featuredFee <= 0) {
        throw new AppError(400, 'FEATURE_NOT_AVAILABLE', 'Featured listings are not available at the moment.');
      }
      const fee = await db.transaction(async (tx) => {
        const auction = await lockAuction(tx, id);
        if (!auction || auction.sellerUserId !== user.id) {
          throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
        }
        if (!['live', 'upcoming'].includes(auction.status)) {
          throw new AppError(400, 'AUCTION_NOT_AVAILABLE', 'Only a running or upcoming auction can be featured.');
        }
        if (auction.featuredAt) throw new AppError(409, 'ALREADY_FEATURED', 'This listing is already featured.');
        // A dealer's plan includes a few of these.
        if (await useIncludedFeature(tx, user.id)) {
          await tx.execute(sql`update auctions set featured_at = now() where id = ${id}::uuid`);
          return null;
        }
        const created = await addFee(tx, {
          userId: user.id,
          kind: 'featured_listing',
          auctionId: auction.id,
          amountAgorot: settings.featuredFee * 100,
        });
        if (created) return created;
        // Asked before and the card refused: the same fee is tried again.
        const [existing] = await tx
          .update(fees)
          .set({ status: 'pending', attempts: 0, nextAttemptAt: new Date() })
          .where(and(eq(fees.auctionId, auction.id), eq(fees.kind, 'featured_listing'), sql`${fees.dealId} is null`))
          .returning();
        if (!existing) throw new Error('Featured fee could not be created');
        return existing;
      });

      if (!fee) return { ok: true, featured: true, fee: null, included: true };

      const collected = await collectFee(db, payments, fee.id);
      if (collected?.status !== 'paid') {
        if (collected?.status === 'pending') {
          throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Payments are temporarily unavailable. Please try again.');
        }
        throw new AppError(402, 'CARD_DECLINED', collected?.lastError ?? 'The card was declined');
      }
      // Paid for; the timestamp of the listing itself is left alone.
      await db.execute(sql`update auctions set featured_at = now() where id = ${id}::uuid and featured_at is null`);
      return { ok: true, featured: true, fee: presentFee(collected) };
    });
  };
}

/* ---------- deals ---------- */

type Party = { id: string; name: string; email: string; phone: string | null };

async function loadDealRows(ctx: MarketContext, where: ReturnType<typeof and>, size = 50, offset = 0) {
  const rows = await ctx.db
    .select({ deal: deals, auction: auctions, car: cars })
    .from(deals)
    .innerJoin(auctions, eq(auctions.id, deals.auctionId))
    .innerJoin(cars, eq(cars.id, auctions.carId))
    .where(where)
    .orderBy(desc(deals.createdAt))
    .limit(size)
    .offset(offset);
  const partyIds = [...new Set(rows.flatMap((row) => [row.deal.buyerUserId, row.deal.sellerUserId]))];
  const people = partyIds.length
    ? await ctx.db
        .select({ id: users.id, name: users.name, email: users.email, phone: users.phone })
        .from(users)
        .where(inArray(users.id, partyIds))
    : [];
  return { rows, people: new Map<string, Party>(people.map((person) => [person.id, person])) };
}

const OPEN_STATES: Deal['state'][] = ['offered', 'pending', 'disputed'];

/**
 * A deal as one of its sides, or an administrator, sees it. Each side learns how to
 * reach the other only once there is a sale to arrange, and never from a mere offer.
 */
function presentDeal(
  ctx: MarketContext,
  row: { deal: Deal; auction: typeof auctions.$inferSelect; car: typeof cars.$inferSelect },
  people: Map<string, Party>,
  viewer: User,
  settings: MoneySettings,
  /** The seller commission the viewer pays, when their dealer plan sets another one. */
  sellerRule: CommissionRule = settings.sellerCommission
) {
  const { deal, car } = row;
  const side = sideOf(deal, viewer.id);
  const isAdmin = viewer.role === 'admin';
  const contactShared = isAdmin || ['pending', 'disputed', 'completed'].includes(deal.state);
  const party = (userId: string) => {
    const person = people.get(userId);
    if (!person) return null;
    return contactShared
      ? { id: person.id, name: person.name, email: person.email, phone: person.phone }
      : { id: person.id, name: person.name };
  };
  const mine = side === 'buyer' ? deal.buyerConfirmedAt : side === 'seller' ? deal.sellerConfirmedAt : null;
  const pending = deal.state === 'pending';
  // A deal shows the rules it was made under; one from before they were recorded shows today's.
  const terms = deal.terms ?? {
    enabled: settings.enabled,
    buyerCommission: settings.buyerCommission,
    sellerCommission: sellerRule,
    depositTiers: settings.depositTiers,
  };
  const deposit = agorotToShekels(depositFor(agorotToShekels(deal.priceAgorot), terms.depositTiers));

  return {
    id: deal.id,
    state: deal.state,
    outcome: deal.outcome,
    role: side ?? 'admin',
    price: agorotToShekels(deal.priceAgorot),
    secondChance: deal.secondChance,
    deadlineAt: deal.deadlineAt,
    createdAt: deal.createdAt,
    closedAt: deal.closedAt,
    buyerConfirmed: deal.buyerConfirmedAt !== null,
    sellerConfirmed: deal.sellerConfirmedAt !== null,
    youConfirmed: mine !== null,
    reported: deal.reportedAt
      ? {
          at: deal.reportedAt,
          byYou: deal.reportedBy === viewer.id,
          by: deal.reportedBy === deal.buyerUserId ? 'buyer' : 'seller',
          // What was written is for the administrators and whoever wrote it.
          ...(isAdmin || deal.reportedBy === viewer.id ? { reason: deal.reportReason } : {}),
        }
      : null,
    resolutionNote: deal.resolutionNote,
    auction: {
      id: deal.auctionId,
      title: carTitle(car),
      plateNumber: car.plateNumber,
      image: resolveImages(car.images, ctx.media)[0] ?? null,
    },
    buyer: side === 'seller' || isAdmin ? party(deal.buyerUserId) : undefined,
    seller: side === 'buyer' || isAdmin ? party(deal.sellerUserId) : undefined,
    /** What each outcome costs the viewer, in shekels; zeros while fees are switched off. */
    costs:
      terms.enabled && settings.enabled
        ? {
            commission: agorotToShekels(
              commissionFor(deal.priceAgorot, side === 'seller' ? terms.sellerCommission : terms.buyerCommission)
            ),
            cancellation: deposit,
            deposit: side === 'seller' ? 0 : deposit,
          }
        : { commission: 0, cancellation: 0, deposit: 0 },
    can: {
      confirm: side !== null && pending && mine === null,
      cancel: side !== null && pending && mine === null,
      report: side !== null && pending,
      accept: side === 'buyer' && deal.state === 'offered',
      decline: side === 'buyer' && deal.state === 'offered',
    },
  };
}

export const MAX_DEAL_DOCUMENTS = 10;

/** Routes under /api/deals. */
export function dealRoutes(ctx: MarketContext) {
  const { db, payments } = ctx;

  /** The deal's papers, each with a short-lived link, for the people allowed to open them. */
  async function presentDocuments(rows: (typeof dealDocuments.$inferSelect)[], deal: Deal, viewer: User) {
    const links = await presentAttachments(
      ctx.uploads,
      rows.map((row) => row.uploadId)
    );
    return rows.flatMap((row) => {
      const link = links.find((candidate) => candidate.id === row.uploadId);
      if (!link) return [];
      return [
        {
          id: row.id,
          kind: row.kind,
          by: row.uploadedBy === deal.buyerUserId ? 'buyer' : 'seller',
          byYou: row.uploadedBy === viewer.id,
          // Only while the sale is open, and only by whoever added it.
          canRemove: row.uploadedBy === viewer.id && ['pending', 'disputed'].includes(deal.state),
          createdAt: row.createdAt,
          url: link.url,
          expiresAt: link.expiresAt,
          contentType: link.contentType,
        },
      ];
    });
  }

  async function present(dealId: string, viewer: User) {
    const { rows, people } = await loadDealRows(ctx, eq(deals.id, dealId), 1);
    const row = rows[0];
    if (!row || (viewer.role !== 'admin' && !sideOf(row.deal, viewer.id))) {
      throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
    }
    // A seller is not shown an offer the next bidder has not taken, by its id either.
    if (
      viewer.role !== 'admin' &&
      row.deal.sellerUserId === viewer.id &&
      (row.deal.state === 'offered' || row.deal.state === 'declined')
    ) {
      throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
    }
    const settings = await loadMoneySettings(db);
    const [documentRows, feeRows, [hold]] = await Promise.all([
      db.select().from(dealDocuments).where(eq(dealDocuments.dealId, dealId)).orderBy(dealDocuments.createdAt),
      db
        .select()
        .from(fees)
        .where(and(eq(fees.dealId, dealId), viewer.role === 'admin' ? undefined : eq(fees.userId, viewer.id))),
      row.deal.depositHoldId && (viewer.role === 'admin' || row.deal.buyerUserId === viewer.id)
        ? db.select().from(depositHolds).where(eq(depositHolds.id, row.deal.depositHoldId))
        : Promise.resolve([]),
    ]);
    return {
      deal: {
        ...presentDeal(
          ctx,
          row,
          people,
          viewer,
          settings,
          (await activePlan(db, viewer.id, new Date(), settings))?.plan.sellerCommission
        ),
        fees: feeRows.map(presentFee),
        documents: await presentDocuments(documentRows, row.deal, viewer),
        canAddDocument:
          sideOf(row.deal, viewer.id) !== null &&
          ['pending', 'disputed', 'completed'].includes(row.deal.state) &&
          ctx.uploads.storage !== null,
        deposit: hold
          ? {
              amount: agorotToShekels(hold.amountAgorot),
              status: hold.status,
              captured: agorotToShekels(hold.capturedAgorot),
            }
          : null,
      },
      serverTime: new Date().toISOString(),
    };
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.get('/', async (request) => {
      const user = requireUser(request);
      const { page, limit: size, offset } = getPagination(parse(pageQuery, request.query));
      // A seller is not shown an offer the next bidder has not answered.
      const where = or(
        eq(deals.buyerUserId, user.id),
        and(eq(deals.sellerUserId, user.id), sql`${deals.state} not in ('offered', 'declined')`)
      );
      const [{ rows, people }, totals, settings] = await Promise.all([
        loadDealRows(ctx, where, size, offset),
        db.select({ total: count() }).from(deals).where(where),
        loadMoneySettings(db),
      ]);
      const sellerRule = (await activePlan(db, user.id, new Date(), settings))?.plan.sellerCommission;
      return paginate(
        rows.map((row) => presentDeal(ctx, row, people, user, settings, sellerRule)),
        totals[0]?.total ?? 0,
        { page, limit: size }
      );
    });

    app.get('/:id', async (request) => present(parse(idParams, request.params).id, requireUser(request)));

    // A paper for the deal: the proof that ownership was transferred, or anything else
    // the two sides want on record. Both sides and the administrators can open it.
    app.post('/:id/documents', limit(20), async (request, reply) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      const body = parse(
        z.object({ uploadId: uuid, kind: z.enum(DEAL_DOCUMENT_KINDS).default('other') }),
        request.body
      );
      await db.transaction(async (tx) => {
        const [deal] = await tx.select().from(deals).where(eq(deals.id, id)).for('update');
        if (!deal || !sideOf(deal, user.id)) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
        if (!['pending', 'disputed', 'completed'].includes(deal.state)) {
          throw new AppError(
            409,
            'DEAL_NOT_OPEN',
            'Documents can be added while the sale is in progress or completed.'
          );
        }
        const [existing] = await tx.select({ n: count() }).from(dealDocuments).where(eq(dealDocuments.dealId, id));
        if ((existing?.n ?? 0) >= MAX_DEAL_DOCUMENTS) {
          throw new AppError(409, 'TOO_MANY_DOCUMENTS', `A deal holds at most ${MAX_DEAL_DOCUMENTS} documents.`);
        }
        const [file] = await claimUploads(tx, user, 'deal_document', [body.uploadId]);
        try {
          await tx
            .insert(dealDocuments)
            .values({ dealId: id, uploadId: file!.id, uploadedBy: user.id, kind: body.kind });
        } catch (error) {
          if (isUniqueViolation(error, 'deal_documents_upload_id_key')) {
            throw new AppError(409, 'INVALID_UPLOAD', 'This file is already attached.');
          }
          throw error;
        }
        await tx.insert(outbox).values({ topic: 'deal.updated', payload: { ...dealEvent(deal), quiet: true } });
      });
      return reply.status(201).send(await present(id, user));
    });

    // Whoever added a paper can take it back while the sale is still open.
    app.delete('/:id/documents/:documentId', limit(20), async (request) => {
      const user = requireUser(request);
      const { id, documentId } = parse(z.object({ id: uuid, documentId: uuid }), request.params);
      const removed = await db.transaction(async (tx) => {
        const [deal] = await tx.select().from(deals).where(eq(deals.id, id)).for('update');
        if (!deal || !sideOf(deal, user.id)) throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found');
        const [document] = await tx
          .select()
          .from(dealDocuments)
          .where(and(eq(dealDocuments.id, documentId), eq(dealDocuments.dealId, id)));
        if (!document || document.uploadedBy !== user.id) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
        }
        if (!['pending', 'disputed'].includes(deal.state)) {
          throw new AppError(409, 'DEAL_NOT_OPEN', 'The sale is closed; its documents stay as they are.');
        }
        await tx.delete(dealDocuments).where(eq(dealDocuments.id, document.id));
        const [file] = await tx
          .select({ id: uploads.id, key: uploads.key })
          .from(uploads)
          .where(eq(uploads.id, document.uploadId));
        await tx.insert(outbox).values({ topic: 'deal.updated', payload: { ...dealEvent(deal), quiet: true } });
        return file;
      });
      if (removed) await deleteUploads(ctx.uploads, [removed]);
      return present(id, user);
    });

    app.post('/:id/confirm', limit(20), async (request) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      await confirmDeal(db, id, user.id);
      return present(id, user);
    });

    app.post('/:id/cancel', limit(10), async (request) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      await cancelDeal(db, id, user.id);
      return present(id, user);
    });

    app.post('/:id/report', limit(10), async (request) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      const { reason } = parse(
        z.object({
          reason: z
            .string()
            .max(2000)
            .transform((value) => value.replace(/[<>]/g, '').trim())
            .pipe(z.string().min(10, 'Please describe what happened (at least 10 characters).').max(1000)),
        }),
        request.body
      );
      await reportDeal(db, id, user.id, reason);
      return present(id, user);
    });

    app.post('/:id/accept', limit(10), async (request) => {
      const user = requireVerifiedTrader(request);
      const { id } = parse(idParams, request.params);
      await acceptOffer(db, payments, id, user);
      return present(id, user);
    });

    app.post('/:id/decline', limit(10), async (request) => {
      const user = requireUser(request);
      const { id } = parse(idParams, request.params);
      await declineOffer(db, id, user.id);
      return present(id, user);
    });
  };
}

/** Routes under /api/admin/deals and /api/admin/money. */
export function adminMoneyRoutes(ctx: MarketContext) {
  const { db } = ctx;
  const listQuery = pageQuery.extend({
    state: z.enum(['disputed', 'pending', 'offered', 'completed', 'cancelled', 'declined', 'open', 'all']).optional(),
  });

  return async function routes(app: FastifyInstance): Promise<void> {
    app.get('/deals', async (request) => {
      const admin = requireRole(request, 'admin');
      const query = parse(listQuery, request.query);
      const { page, limit: size, offset } = getPagination(query);
      const state = query.state ?? 'disputed';
      const where =
        state === 'all' ? sql`true` : state === 'open' ? inArray(deals.state, OPEN_STATES) : eq(deals.state, state);
      const [{ rows, people }, totals, [disputed], settings] = await Promise.all([
        loadDealRows(ctx, and(where), size, offset),
        db.select({ total: count() }).from(deals).where(where),
        db.select({ total: count() }).from(deals).where(eq(deals.state, 'disputed')),
        loadMoneySettings(db),
      ]);
      return {
        ...paginate(
          rows.map((row) => presentDeal(ctx, row, people, admin, settings)),
          totals[0]?.total ?? 0,
          { page, limit: size }
        ),
        disputed: disputed?.total ?? 0,
      };
    });

    app.post('/deals/:id/resolve', limit(30), async (request) => {
      const admin = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const input = parse(
        z.object({
          outcome: z.enum(ADMIN_OUTCOMES),
          note: z
            .string()
            .max(1000)
            .transform((value) => value.replace(/[<>]/g, '').trim() || null)
            .nullish(),
        }),
        request.body
      );
      const { before, deal } = await resolveDeal(db, id, admin, input.outcome, input.note ?? null);
      await recordAdminAction(db, request, {
        action: 'resolve_deal',
        targetType: 'Deal',
        targetId: deal.id,
        metadata: { outcome: input.outcome, stateBefore: before.state, note: input.note ?? null },
      });
      const { rows, people } = await loadDealRows(ctx, eq(deals.id, id), 1);
      return { deal: presentDeal(ctx, rows[0]!, people, admin, await loadMoneySettings(db)) };
    });

    app.get('/money/settings', async (request) => {
      requireRole(request, 'admin');
      return { settings: await loadMoneySettings(db), provider: ctx.payments?.name ?? null };
    });

    app.put('/money/settings', limit(10), async (request) => {
      const admin = requireOwner(request);
      const settings = parse(moneySettingsSchema, request.body);
      if (settings.enabled && !ctx.payments) {
        throw new AppError(
          409,
          'PAYMENTS_UNAVAILABLE',
          'Deposits and fees cannot be switched on while no payment provider is configured.'
        );
      }
      const before = await loadMoneySettings(db);
      await saveMoneySettings(db, settings, admin.id);
      await recordAdminAction(db, request, {
        action: 'update_money_settings',
        targetType: 'SystemConfig',
        metadata: { before, after: settings },
      });
      return { settings };
    });

    // What was charged, what is still being collected and what could not be.
    app.get('/money/summary', async (request) => {
      requireRole(request, 'admin');
      const rows = await db
        .select({
          kind: fees.kind,
          status: fees.status,
          total: sql<number>`sum(${fees.amountAgorot})`.mapWith(Number),
          fees: count(),
        })
        .from(fees)
        .groupBy(fees.kind, fees.status);
      return {
        rows: rows.map((row) => ({
          kind: row.kind,
          status: row.status,
          fees: row.fees,
          total: agorotToShekels(row.total),
        })),
      };
    });
  };
}
