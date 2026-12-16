/**
 * Reading, opening, cancelling and removing auctions.
 */
import { and, count, desc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import {
  AUCTION_FINAL_STATUSES,
  DEFAULT_AUCTION_DURATION_MS,
  MAX_AUCTION_DURATION_MS,
  MIN_LISTING_IMAGES,
  PENDING_REVIEW_REASON,
  OWNER_AUCTION_SELF_CANCEL_WINDOW_MS,
  agorotToShekels,
  minimumNextBid,
  shekelsToAgorot,
  type AuctionStatus,
} from '@shared';
import type { DbOrTx } from '../../db/client.ts';
import {
  dealerProfiles,
  auctions,
  bids,
  cars,
  deals,
  outbox,
  proxyBids,
  users,
  voidedBids,
  type Auction,
  type AuctionMedia,
  type User,
} from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { activePlan } from '../money/subscriptions.ts';
import { assertMayList, dealerBadge, loadVerificationSettings, sellerTrust } from '../verification/routes.ts';
import type { MarketContext } from '../context.ts';
import { depositState } from '../money/holds.ts';
import { loadMoneySettings } from '../money/settings.ts';
import { defaultCard, hasUnpaidFees } from '../money/standing.ts';
import { maskContacts } from './contacts.ts';
import { lockAuction, needsRefresh, refreshAuction } from './lifecycle.ts';
import { presentAuction, presentAuctionCard, presentBid, presentCar, presentMedia, type Viewer } from './present.ts';
import { buildAuctionListQuery, getPagination, paginate, type AuctionListQuery } from './query.ts';

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];
const isFinal = (status: AuctionStatus): boolean => finalStatuses.includes(status);

/** Bids shown on an auction page: the most recent ones. `bidsCount` has the total. */
const BID_HISTORY_LIMIT = 200;

export const toViewer = (user: User | null | undefined): Viewer => (user ? { id: user.id, role: user.role } : null);

export async function listAuctions(
  ctx: MarketContext,
  query: AuctionListQuery & { page?: number; limit?: number },
  viewer: Viewer,
  now: Date = new Date(),
  /** Limits the list to one seller's auctions: a dealer's own page. */
  only: { sellerUserId?: string } = {}
) {
  const { where, orderBy } = buildAuctionListQuery(query, now);
  const { page, limit, offset } = getPagination(query);
  // A listing whose car was removed is gone from every list.
  const visible = and(
    where,
    isNull(cars.deletedAt),
    only.sellerUserId ? eq(auctions.sellerUserId, only.sellerUserId) : undefined
  );

  const [rows, totals] = await Promise.all([
    ctx.db
      .select({ auction: auctions, car: cars, dealerName: dealerProfiles.businessName, sellerRole: users.role })
      .from(auctions)
      .innerJoin(cars, eq(cars.id, auctions.carId))
      .innerJoin(users, eq(users.id, auctions.sellerUserId))
      .leftJoin(dealerProfiles, eq(dealerProfiles.userId, auctions.sellerUserId))
      .where(visible)
      .orderBy(...orderBy)
      .limit(limit)
      .offset(offset),
    ctx.db.select({ total: count() }).from(auctions).innerJoin(cars, eq(cars.id, auctions.carId)).where(visible),
  ]);

  return paginate(
    rows.map((row) => presentAuctionCard(row, viewer, ctx.media)),
    totals[0]?.total ?? 0,
    { page, limit }
  );
}

async function loadAuctionWithCar(ctx: MarketContext, auctionId: string) {
  const [row] = await ctx.db
    .select({ auction: auctions, car: cars, sellerName: users.name })
    .from(auctions)
    .innerJoin(cars, eq(cars.id, auctions.carId))
    .innerJoin(users, eq(users.id, cars.createdBy))
    .where(eq(auctions.id, auctionId));
  return row;
}

export async function getAuctionDetail(ctx: MarketContext, auctionId: string, viewer: Viewer, now: Date = new Date()) {
  let row = await loadAuctionWithCar(ctx, auctionId);
  if (row && needsRefresh(row.auction, now)) {
    await refreshAuction(ctx.db, auctionId, now);
    row = await loadAuctionWithCar(ctx, auctionId);
  }
  if (!row) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
  const { auction, car } = row;
  const isAdmin = viewer?.role === 'admin';
  const isSeller = viewer?.id === auction.sellerUserId;
  // Drafts and cancelled auctions are not public; a removed car takes its auctions with it.
  // A listing waiting for an administrator's approval is nobody's business but theirs.
  const hiddenFromPublic =
    car.deletedAt !== null || auction.status === 'draft' || auction.suspensionReason === PENDING_REVIEW_REASON;
  if (hiddenFromPublic && !isAdmin && !isSeller) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');

  const bidRows = await ctx.db
    .select({ bid: bids, bidderName: users.name })
    .from(bids)
    .innerJoin(users, eq(users.id, bids.userId))
    .where(eq(bids.auctionId, auction.id))
    // Each bid is higher than the one before, so this is also newest first.
    .orderBy(desc(bids.amountAgorot))
    .limit(BID_HISTORY_LIMIT);

  const finished = auction.status === 'sold' || auction.status === 'ended';
  const isWinner = viewer !== null && viewer.id === auction.winnerUserId;
  let winnerDisplayName: string | undefined;
  if (finished && auction.winnerUserId && (isAdmin || isSeller || isWinner)) {
    const [winner] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, auction.winnerUserId));
    winnerDisplayName = winner?.name;
  }

  let myMaxAmount: number | null = null;
  if (viewer) {
    const [mine] = await ctx.db
      .select({ max: proxyBids.maxAmountAgorot })
      .from(proxyBids)
      .where(and(eq(proxyBids.auctionId, auction.id), eq(proxyBids.userId, viewer.id)));
    if (mine) myMaxAmount = agorotToShekels(mine.max);
  }

  const money = await loadMoneySettings(ctx.db);

  // The sale that followed, for the two people it is between.
  let deal: { id: string; state: string } | null = null;
  if (viewer && auction.dealStatus !== null) {
    const [mine] = await ctx.db
      .select({ id: deals.id, state: deals.state })
      .from(deals)
      .where(
        and(
          eq(deals.auctionId, auction.id),
          or(
            eq(deals.buyerUserId, viewer.id),
            and(eq(deals.sellerUserId, viewer.id), sql`${deals.state} not in ('offered', 'declined')`)
          )
        )
      )
      .orderBy(desc(deals.createdAt))
      .limit(1);
    deal = mine ?? null;
  }

  return {
    auction: {
      ...presentAuction(auction, viewer),
      winnerBidId: isAdmin || isSeller || isWinner ? auction.winnerBidId : null,
      // The administrators' note is for them and the seller.
      suspensionReason: isAdmin || isSeller ? auction.suspensionReason : null,
      media: presentMedia(auction, ctx.media),
      // Who a private seller is, is for the winner (and the administrators) to know. A
      // dealer's trading name is public and comes separately, in `dealer`.
      carId: {
        ...presentCar(car, ctx.media, {
          id: car.createdBy,
          name: isAdmin || isSeller || isWinner ? row.sellerName : null,
        }),
        // A phone number or an address in the text would let the two sides meet off the
        // site before the sale. The seller sees what they wrote; the winner is given
        // the seller's details by the deal anyway.
        description: isAdmin || isSeller || isWinner ? car.description : maskContacts(car.description),
      },
    },
    bids: bidRows.map(({ bid, bidderName }) => presentBid(bid, viewer, ctx.env.AUTH_SECRET, bidderName)),
    ...(winnerDisplayName ? { winnerDisplayName } : {}),
    /** Set when the seller is a verified dealer: what they trade as, and the id of their page. */
    dealer: await dealerBadge(ctx.db, auction.sellerUserId),
    /** What a buyer can know about the seller before bidding. */
    sellerTrust: await sellerTrust(ctx.db, auction.sellerUserId),
    /** The viewer's own automatic-bidding ceiling on this auction, if they set one. */
    myMaxAmount,
    deal,
    /** What featuring this listing costs, in shekels, when the viewer is its seller and may still buy it. */
    featureFee:
      isSeller && money.enabled && money.featuredFee > 0 && auction.featuredAt === null && !finished
        ? money.featuredFee
        : null,
    /** True when the seller's dealer plan still includes a featured listing, so this one costs nothing more. */
    featureIncluded:
      isSeller && viewer !== null && auction.featuredAt === null && !finished
        ? ((await activePlan(ctx.db, viewer.id, now, money))?.featuredLeft ?? 0) > 0
        : false,
    /** Whether bidding needs a deposit, how much, and whether the viewer's is in place. */
    deposit: await depositState(ctx.db, auction, viewer?.id ?? null, money),
    /** Lets the page run its countdown on the server's clock, not the visitor's. */
    serverTime: now.toISOString(),
  };
}

export interface CreateAuctionInput {
  carId: string;
  startsAt?: Date;
  endsAt?: Date;
  /** Whole shekels, as are the two below. */
  startPrice: number;
  reservePrice?: number | null;
  buyNowPrice?: number | null;
  media?: AuctionMedia[];
}

export async function createAuction(ctx: MarketContext, user: User, input: CreateAuctionInput, now: Date = new Date()) {
  const [car] = await ctx.db
    .select()
    .from(cars)
    .where(and(eq(cars.id, input.carId), isNull(cars.deletedAt)));
  if (!car) throw new AppError(400, 'CAR_NOT_FOUND', 'Car missing');
  if (car.createdBy !== user.id && user.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'You can only create auctions for your own cars');
  }
  if (!car.governmentVerified) {
    throw new AppError(400, 'CAR_NOT_VERIFIED', 'Car plate must be government-verified before creating an auction');
  }
  // The form asks for a photo, but a direct request could skip it and put a car
  // nobody can see up for bidding.
  if (car.images.length < MIN_LISTING_IMAGES) {
    throw new AppError(400, 'CAR_NEEDS_PHOTOS', 'Add at least one photo of the car before opening an auction');
  }
  if (car.status === 'sold') throw new AppError(409, 'CAR_SOLD', 'This car was already sold in an auction');
  // The car is marked sold only when its deal completes. Until then it is promised to
  // that buyer, and a second auction would promise it to someone else as well.
  const [openSale] = await ctx.db
    .select({ id: deals.id })
    .from(deals)
    .innerJoin(auctions, eq(auctions.id, deals.auctionId))
    .where(and(eq(auctions.carId, car.id), inArray(deals.state, ['offered', 'pending', 'disputed'])))
    .limit(1);
  if (openSale) {
    throw new AppError(409, 'CAR_SALE_PENDING', 'This car has a sale in progress and cannot be listed again yet');
  }
  await assertMayList(ctx.db, user);

  // A seller is charged a commission when the car sells and a fee if they back out,
  // so there has to be a card to charge before the listing goes up.
  if (user.role !== 'admin' && (await loadMoneySettings(ctx.db)).enabled) {
    if (await hasUnpaidFees(ctx.db, user.id)) {
      throw new AppError(403, 'OUTSTANDING_FEES', 'You have an unpaid fee. Pay it before listing a car.');
    }
    if (!(await defaultCard(ctx.db, user.id))) {
      throw new AppError(402, 'PAYMENT_METHOD_REQUIRED', 'Add a payment card before listing a car.');
    }
  }

  // A start time in the past means "now".
  const startsAt = input.startsAt && input.startsAt > now ? input.startsAt : now;
  const endsAt = input.endsAt ?? new Date(startsAt.getTime() + DEFAULT_AUCTION_DURATION_MS);
  if (endsAt <= startsAt) throw new AppError(400, 'INVALID_SCHEDULE', 'Auction end time must be after the start time');
  if (endsAt.getTime() - startsAt.getTime() > MAX_AUCTION_DURATION_MS) {
    throw new AppError(400, 'INVALID_SCHEDULE', 'Auction duration cannot exceed 30 days');
  }

  const { startPrice } = input;
  const reservePrice = input.reservePrice ?? null;
  const buyNowPrice = input.buyNowPrice ?? null;
  if (reservePrice !== null && reservePrice < startPrice) {
    throw new AppError(400, 'INVALID_PRICE', 'The reserve price cannot be lower than the start price');
  }
  if (buyNowPrice !== null) {
    // A buy-now price a first bid could already reach would be gone at once.
    if (buyNowPrice < minimumNextBid(startPrice)) {
      throw new AppError(400, 'INVALID_PRICE', 'The buy-now price must be higher than the first possible bid');
    }
    if (reservePrice !== null && buyNowPrice < reservePrice) {
      throw new AppError(400, 'INVALID_PRICE', 'The buy-now price cannot be lower than the reserve price');
    }
  }

  // At most one cover image.
  let coverSeen = false;
  const media = (input.media ?? []).map((item) => {
    const cover = item.cover === true && !coverSeen;
    coverSeen ||= cover;
    return { type: item.type, key: item.key, cover };
  });
  // The gallery shows the car's own photos; no other uploaded file can be put in it.
  if (media.some((item) => !item.key.startsWith('/') && !car.images.includes(item.key))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Auction media must be photos of the listed car');
  }

  // With review switched on, a listing by anyone but an administrator is created held
  // and shown to nobody else until an administrator lets it through.
  const held = user.role !== 'admin' && (await loadVerificationSettings(ctx.db)).listingReviewRequired;

  try {
    const auction = await ctx.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(auctions)
        .values({
          carId: car.id,
          sellerUserId: car.createdBy,
          startsAt,
          endsAt,
          startPriceAgorot: shekelsToAgorot(startPrice),
          reservePriceAgorot: reservePrice === null ? null : shekelsToAgorot(reservePrice),
          buyNowPriceAgorot: buyNowPrice === null ? null : shekelsToAgorot(buyNowPrice),
          status: held ? 'paused' : startsAt <= now ? 'live' : 'upcoming',
          isSuspended: held,
          suspensionReason: held ? PENDING_REVIEW_REASON : null,
          media,
        })
        .returning();
      if (!created) throw new Error('Auction insert returned no row');
      await tx.insert(outbox).values({
        // A held listing is not announced: there is nothing for anyone to see yet.
        topic: held ? 'auction.review_requested' : 'auction.created',
        payload: { auctionId: created.id, sellerUserId: created.sellerUserId, status: created.status },
      });
      return created;
    });
    return { ...presentAuction(auction, toViewer(user)), carId: car.id, media: presentMedia(auction, ctx.media) };
  } catch (error) {
    // The unique index is what stops two simultaneous requests; this is its message.
    if (isUniqueViolation(error, 'auctions_one_active_per_car')) {
      throw new AppError(
        409,
        'CAR_HAS_ACTIVE_AUCTION',
        'This car already has an active auction. Please cancel or end it first.'
      );
    }
    throw error;
  }
}

/**
 * Cancels an auction.
 *
 * The seller may do it only shortly after creating it and only while nobody has bid:
 * once bids are in, calling the sale off because the price is disappointing is exactly
 * what bidders must be protected from, so it takes an administrator.
 */
export async function cancelAuction(ctx: MarketContext, user: User, auctionId: string, now: Date = new Date()) {
  return ctx.db.transaction(async (tx) => {
    const auction = await lockAuction(tx, auctionId);
    if (!auction) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');

    if (user.role === 'admin') {
      if (isFinal(auction.status)) {
        throw new AppError(
          400,
          'AUCTION_NOT_CANCELLABLE',
          `Auction cannot be cancelled. Current status: ${auction.status}`
        );
      }
    } else {
      assertOwnerMayCancel(auction, user.id, now);
    }

    const [cancelled] = await tx
      .update(auctions)
      .set({ status: 'cancelled', winnerBidId: null, winnerUserId: null })
      .where(eq(auctions.id, auction.id))
      .returning();
    if (!cancelled) throw new Error(`Auction ${auction.id} disappeared while locked`);
    const bidders = await tx.selectDistinct({ userId: bids.userId }).from(bids).where(eq(bids.auctionId, cancelled.id));
    await tx.insert(outbox).values({
      topic: 'auction.cancelled',
      payload: {
        auctionId: cancelled.id,
        sellerUserId: cancelled.sellerUserId,
        bidsCount: cancelled.bidsCount,
        bidderUserIds: bidders.map((b) => b.userId),
        // An administrator turning a new listing down, as opposed to calling off a sale.
        reviewRejected: auction.suspensionReason === PENDING_REVIEW_REASON,
      },
    });
    return { before: auction, auction: cancelled };
  });
}

/** @throws AppError when the seller may not cancel this auction themselves. */
export function assertOwnerMayCancel(auction: Auction, userId: string, now: Date = new Date()): void {
  if (auction.sellerUserId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'You are not allowed to cancel this auction');
  }
  if (auction.status === 'ended' || auction.status === 'sold') {
    throw new AppError(400, 'AUCTION_NOT_CANCELLABLE', 'Auction already ended');
  }
  if (auction.status === 'cancelled') {
    throw new AppError(400, 'AUCTION_NOT_CANCELLABLE', 'Auction cannot be cancelled. Current status: cancelled');
  }
  if (auction.endsAt <= now) throw new AppError(400, 'AUCTION_NOT_CANCELLABLE', 'Auction has already ended');
  if (now.getTime() - auction.createdAt.getTime() > OWNER_AUCTION_SELF_CANCEL_WINDOW_MS) {
    throw new AppError(403, 'CANCEL_WINDOW_EXPIRED', 'Cancellation window expired. Please open a service ticket.');
  }
  if (auction.bidsCount > 0) {
    throw new AppError(
      403,
      'AUCTION_HAS_BIDS',
      'This auction already has bids and can no longer be cancelled by the seller. Please open a service ticket.'
    );
  }
}

/**
 * Removes an auction for good. Only one that nobody bid on: bids are part of the
 * record, and an auction that has them is cancelled, not erased.
 */
export async function deleteAuction(ctx: MarketContext, auctionId: string): Promise<Auction> {
  return ctx.db.transaction(async (tx) => {
    const auction = await lockAuction(tx, auctionId);
    if (!auction) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(bids)
      .where(eq(bids.auctionId, auctionId));
    // Bids that were voided are records too: who bid, how much, and why it was undone.
    const [{ voided } = { voided: 0 }] = await tx
      .select({ voided: count() })
      .from(voidedBids)
      .where(eq(voidedBids.auctionId, auctionId));
    if (total > 0 || voided > 0) {
      throw new AppError(
        409,
        'AUCTION_HAS_BIDS',
        'An auction with bids cannot be deleted; its records are kept. Cancel it instead.'
      );
    }
    await tx.delete(auctions).where(eq(auctions.id, auctionId));
    return auction;
  });
}

/** The non-final auction of a car, if it has one. */
export async function findActiveAuction(db: DbOrTx, carId: string) {
  const [row] = await db
    .select({ id: auctions.id, status: auctions.status, bidsCount: auctions.bidsCount })
    .from(auctions)
    .where(and(eq(auctions.carId, carId), notInArray(auctions.status, finalStatuses)));
  return row;
}
