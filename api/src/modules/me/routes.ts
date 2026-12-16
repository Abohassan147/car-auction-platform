/**
 * The signed-in user's own corner: the auctions they follow, bid on, won and sell,
 * and a notification feed built from those. Ported from the old watchlist and
 * activity controllers. Nothing here changes an auction or a bid.
 */
import { and, count, desc, eq, gte, inArray, isNull, max, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AUCTION_FINAL_STATUSES, agorotToShekels, isAuctionOver, type AuctionStatus } from '@shared';
import {
  auctions,
  bids,
  cars,
  deals,
  users,
  watchlistItems,
  type Auction,
  type Car,
  type Deal,
  type User,
} from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { clearSessionCookie, limit, requireUser } from '../../http/security.ts';
import { existingPassword, parse, uuid } from '../../http/validation.ts';
import { exportAccount, openBusiness, wipeAccount } from '../account/closure.ts';
import { needsRefresh, refreshAuction } from '../auctions/lifecycle.ts';
import { verifyPassword } from '../auth/passwords.ts';
import { deleteUploads } from '../media/uploads.ts';
import { presentAuctionCard, type Viewer } from '../auctions/present.ts';
import { getPagination, paginate } from '../auctions/query.ts';
import { messageNotifications } from '../messages/routes.ts';
import type { MarketContext } from '../context.ts';

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];
/** Not shown in a watchlist, and not addable to one. Draft and paused may come back. */
const unwatchable: AuctionStatus[] = [...finalStatuses, 'draft', 'paused'];

/** How far back the notification feed looks, and how long it gets. */
const NOTIFICATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_NOTIFICATIONS = 30;

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
});
const watchParams = z.object({ auctionId: uuid });
const closeBody = z.object({ password: existingPassword });

type Standing = 'won' | 'lost' | 'leading' | 'outbid' | 'closed';

/** Where a bidder stands on an auction they bid on. */
function bidStanding(auction: Auction, myHighestAgorot: number, userId: string): Standing {
  if (auction.status === 'sold') return auction.winnerUserId === userId ? 'won' : 'lost';
  if (auction.status === 'ended' || auction.status === 'cancelled') return 'closed';
  return myHighestAgorot >= (auction.currentPriceAgorot ?? 0) ? 'leading' : 'outbid';
}

const carTitle = (car: Car): string => [car.year, car.make, car.model].filter(Boolean).join(' ') || 'Car';

/** Routes under /api/me. */
export function meRoutes(ctx: MarketContext) {
  const { db, media } = ctx;
  const viewerOf = (user: User): Viewer => ({ id: user.id, role: user.role });

  const auctionsWithCars = () =>
    db.select({ auction: auctions, car: cars }).from(auctions).innerJoin(cars, eq(cars.id, auctions.carId));

  /** The followed auctions that are still worth showing, soonest end first. */
  async function loadWatchlist(userId: string, viewer: Viewer, now: Date) {
    const rows = await db
      .select({ auction: auctions, car: cars })
      .from(watchlistItems)
      .innerJoin(auctions, eq(auctions.id, watchlistItems.auctionId))
      .innerJoin(cars, eq(cars.id, auctions.carId))
      .where(eq(watchlistItems.userId, userId))
      .orderBy(auctions.endsAt);

    const isGone = ({ auction, car }: { auction: Auction; car: Car }) =>
      car.deletedAt !== null || finalStatuses.includes(auction.status) || isAuctionOver(auction, now);
    // Auctions that can never come back are dropped from the stored list as well.
    const gone = rows.filter(isGone).map((row) => row.auction.id);
    if (gone.length > 0) {
      await db
        .delete(watchlistItems)
        .where(and(eq(watchlistItems.userId, userId), inArray(watchlistItems.auctionId, gone)));
    }
    return rows
      .filter((row) => !isGone(row) && !row.auction.isSuspended && !unwatchable.includes(row.auction.status))
      .map((row) => presentAuctionCard(row, viewer, media));
  }

  /** One row per auction the user bid on, most recently bid first. */
  function myBidSummaries(userId: string) {
    const lastBidAt = max(bids.createdAt);
    return db
      .select({
        auctionId: bids.auctionId,
        myHighestAgorot: sql<number>`max(${bids.amountAgorot})`.mapWith(Number),
        myBids: count(),
        lastBidAt,
      })
      .from(bids)
      .where(eq(bids.userId, userId))
      .groupBy(bids.auctionId)
      .orderBy(desc(lastBidAt), desc(bids.auctionId));
  }

  /** The user's latest deal on each of these auctions: `{ id, state }` by auction id. */
  async function dealsByAuction(userId: string, auctionIds: string[]) {
    const byAuction = new Map<string, { id: string; state: Deal['state'] }>();
    if (auctionIds.length === 0) return byAuction;
    const rows = await db
      .select({ id: deals.id, auctionId: deals.auctionId, state: deals.state })
      .from(deals)
      .where(
        and(
          inArray(deals.auctionId, auctionIds),
          or(
            eq(deals.buyerUserId, userId),
            and(eq(deals.sellerUserId, userId), sql`${deals.state} not in ('offered', 'declined')`)
          )
        )
      )
      .orderBy(deals.createdAt);
    // Later rows replace earlier ones, so the newest deal wins.
    for (const row of rows) byAuction.set(row.auctionId, { id: row.id, state: row.state });
    return byAuction;
  }

  /** What happened lately on the user's deals, as notification items. */
  async function dealNotifications(userId: string, since: Date) {
    const rows = await db
      .select({ deal: deals, car: cars })
      .from(deals)
      .innerJoin(auctions, eq(auctions.id, deals.auctionId))
      .innerJoin(cars, eq(cars.id, auctions.carId))
      .where(and(or(eq(deals.buyerUserId, userId), eq(deals.sellerUserId, userId)), gte(deals.updatedAt, since)));
    const items: { type: string; at: Date; amount: number | null; auctionId: string; dealId: string; title: string }[] =
      [];
    for (const { deal, car } of rows) {
      const isBuyer = deal.buyerUserId === userId;
      const add = (type: string, at: Date | null) => {
        if (!at) return;
        items.push({
          type,
          at,
          amount: agorotToShekels(deal.priceAgorot),
          auctionId: deal.auctionId,
          dealId: deal.id,
          title: carTitle(car),
        });
      };
      if (deal.state === 'offered') {
        if (isBuyer) add('dealOffer', deal.createdAt);
      } else if (deal.state === 'pending') {
        // The other side said "done" and this one has not answered.
        const theirs = isBuyer ? deal.sellerConfirmedAt : deal.buyerConfirmedAt;
        const mine = isBuyer ? deal.buyerConfirmedAt : deal.sellerConfirmedAt;
        // A deal that just opened is already announced as "won" or "sold".
        if (theirs && !mine) add('dealConfirmNeeded', theirs);
      } else if (deal.state === 'disputed') {
        add('dealDisputed', deal.reportedAt);
      } else if (deal.state === 'completed') {
        add('dealCompleted', deal.closedAt);
      } else if (deal.state === 'cancelled') {
        add('dealCancelled', deal.closedAt);
      }
    }
    return items;
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    // Everything the site holds that this user gave or did, as a file they can keep.
    app.get('/export', limit(5, 15), async (request, reply) => {
      const user = requireUser(request);
      void reply.header('content-disposition', 'attachment; filename="my-data.json"');
      void reply.header('cache-control', 'no-store');
      return exportAccount(db, user);
    });

    // The user closes their own account. The password is asked for again, because a
    // session left open on a shared computer should not be enough to do this.
    app.post('/account/close', limit(5, 15), async (request, reply) => {
      const user = requireUser(request);
      const { password } = parse(closeBody, request.body);
      if (user.role === 'admin') {
        throw new AppError(403, 'FORBIDDEN', 'An administrator account is closed by another administrator.');
      }
      if (!(await verifyPassword(user.passwordHash, password))) {
        throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
      }
      const files = await db.transaction(async (tx) => {
        const open = await openBusiness(tx, user.id);
        if (open.length > 0) {
          throw new AppError(409, 'USER_HAS_OPEN_BUSINESS', `This account still has ${open.join(', ')}.`, { open });
        }
        return wipeAccount(tx, user);
      });
      await deleteUploads(ctx.uploads, files);
      clearSessionCookie(reply, ctx.env);
      return { ok: true };
    });

    app.get('/watchlist', async (request) => {
      const user = requireUser(request);
      const { page, limit: size, offset } = getPagination(parse(pageQuery, request.query));
      const items = await loadWatchlist(user.id, viewerOf(user), new Date());
      return paginate(items.slice(offset, offset + size), items.length, { page, limit: size });
    });

    app.post('/watchlist/:auctionId', limit(60), async (request) => {
      const user = requireUser(request);
      const { auctionId } = parse(watchParams, request.params);
      const now = new Date();
      const load = async () => (await auctionsWithCars().where(eq(auctions.id, auctionId)))[0];
      let row = await load();
      if (row && needsRefresh(row.auction, now)) {
        await refreshAuction(db, auctionId, now);
        row = await load();
      }
      if (!row || row.car.deletedAt !== null) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
      const { auction } = row;
      if (unwatchable.includes(auction.status) || auction.isSuspended || isAuctionOver(auction, now)) {
        throw new AppError(400, 'AUCTION_NOT_WATCHABLE', 'Cannot add ended or unavailable auctions to watchlist');
      }
      await db.insert(watchlistItems).values({ userId: user.id, auctionId }).onConflictDoNothing();
      return { items: await loadWatchlist(user.id, viewerOf(user), now) };
    });

    app.delete('/watchlist/:auctionId', limit(60), async (request) => {
      const user = requireUser(request);
      const { auctionId } = parse(watchParams, request.params);
      await db
        .delete(watchlistItems)
        .where(and(eq(watchlistItems.userId, user.id), eq(watchlistItems.auctionId, auctionId)));
      return { items: await loadWatchlist(user.id, viewerOf(user), new Date()) };
    });

    app.get('/bids', async (request) => {
      const user = requireUser(request);
      const { page, limit: size, offset } = getPagination(parse(pageQuery, request.query));
      const summaries = await myBidSummaries(user.id);
      const pageRows = summaries.slice(offset, offset + size);
      const rows = pageRows.length
        ? await auctionsWithCars().where(
            inArray(
              auctions.id,
              pageRows.map((row) => row.auctionId)
            )
          )
        : [];
      const byId = new Map(rows.map((row) => [row.auction.id, row]));
      const items = pageRows.flatMap((summary) => {
        const row = byId.get(summary.auctionId);
        if (!row) return [];
        return [
          {
            ...presentAuctionCard(row, viewerOf(user), media),
            myHighest: agorotToShekels(summary.myHighestAgorot),
            myBids: summary.myBids,
            lastBidAt: summary.lastBidAt,
            standing: bidStanding(row.auction, summary.myHighestAgorot, user.id),
          },
        ];
      });
      return paginate(items, summaries.length, { page, limit: size });
    });

    app.get('/purchases', async (request) => {
      const user = requireUser(request);
      const { page, limit: size, offset } = getPagination(parse(pageQuery, request.query));
      const where = and(eq(auctions.winnerUserId, user.id), eq(auctions.status, 'sold'));
      const [rows, totals] = await Promise.all([
        auctionsWithCars().where(where).orderBy(desc(auctions.endsAt)).limit(size).offset(offset),
        db.select({ total: count() }).from(auctions).where(where),
      ]);
      const dealOf = await dealsByAuction(
        user.id,
        rows.map((row) => row.auction.id)
      );
      return paginate(
        rows.map((row) => ({
          ...presentAuctionCard(row, viewerOf(user), media),
          deal: dealOf.get(row.auction.id) ?? null,
        })),
        totals[0]?.total ?? 0,
        { page, limit: size }
      );
    });

    app.get('/sales', async (request) => {
      const user = requireUser(request);
      const { page, limit: size, offset } = getPagination(parse(pageQuery, request.query));
      const where = eq(auctions.sellerUserId, user.id);
      const [rows, totals] = await Promise.all([
        auctionsWithCars().where(where).orderBy(desc(auctions.createdAt)).limit(size).offset(offset),
        db.select({ total: count() }).from(auctions).where(where),
      ]);
      const dealOf = await dealsByAuction(
        user.id,
        rows.map((row) => row.auction.id)
      );
      return paginate(
        rows.map((row) => ({
          ...presentAuctionCard(row, viewerOf(user), media),
          deal: dealOf.get(row.auction.id) ?? null,
        })),
        totals[0]?.total ?? 0,
        { page, limit: size }
      );
    });

    // Derived on each read from the user's bids and listings over the last 30 days:
    // outbid on an open auction, won one, a listing sold, a listing ended unsold.
    app.get('/notifications', async (request) => {
      const user = requireUser(request);
      const since = new Date(Date.now() - NOTIFICATION_WINDOW_MS);
      const [summaries, dealItems, messageItems, sales] = await Promise.all([
        myBidSummaries(user.id),
        dealNotifications(user.id, since),
        messageNotifications(db, user.id, since),
        auctionsWithCars().where(
          and(
            eq(auctions.sellerUserId, user.id),
            inArray(auctions.status, ['sold', 'ended']),
            gte(auctions.endsAt, since),
            isNull(cars.deletedAt)
          )
        ),
      ]);
      const bidOn = summaries.length
        ? await auctionsWithCars().where(
            and(
              inArray(
                auctions.id,
                summaries.map((row) => row.auctionId)
              ),
              gte(auctions.updatedAt, since)
            )
          )
        : [];
      const highest = new Map(summaries.map((row) => [row.auctionId, row.myHighestAgorot]));

      const items: {
        type: string;
        at: Date;
        amount: number | null;
        auctionId: string;
        dealId?: string;
        title: string;
        unread?: boolean;
      }[] = [...dealItems, ...messageItems];
      for (const { auction, car } of bidOn) {
        const standing = bidStanding(auction, highest.get(auction.id) ?? 0, user.id);
        if (standing !== 'outbid' && standing !== 'won') continue;
        items.push({
          type: standing,
          at: standing === 'won' ? auction.endsAt : auction.updatedAt,
          amount: agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot),
          auctionId: auction.id,
          title: carTitle(car),
        });
      }
      for (const { auction, car } of sales) {
        // A sale that fell through is told by its deal, not as "nobody bid".
        if (auction.dealStatus === 'failed') continue;
        const sold = auction.status === 'sold';
        items.push({
          type: sold ? 'sold' : 'endedNoBids',
          at: auction.endsAt,
          amount: sold ? agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot) : null,
          auctionId: auction.id,
          title: carTitle(car),
        });
      }

      // "Won" and "sold" lead to the deal room when there is one.
      const dealOf = await dealsByAuction(
        user.id,
        items.filter((item) => item.type === 'won' || item.type === 'sold').map((item) => item.auctionId)
      );
      for (const item of items) {
        if (item.type === 'won' || item.type === 'sold') item.dealId = dealOf.get(item.auctionId)?.id;
      }

      items.sort((a, b) => b.at.getTime() - a.at.getTime());
      const feed = items.slice(0, MAX_NOTIFICATIONS);
      const seenAt = user.notificationsSeenAt?.getTime() ?? 0;
      for (const item of feed) item.unread = item.at.getTime() > seenAt;
      return { items: feed, unread: feed.filter((item) => item.unread).length };
    });

    app.post('/notifications/seen', async (request) => {
      const user = requireUser(request);
      await db.update(users).set({ notificationsSeenAt: new Date() }).where(eq(users.id, user.id));
      return { ok: true };
    });
  };
}
