/**
 * Turns the public list's query string into SQL conditions. Pure: nothing here talks
 * to the database. Ported from server/src/services/auctionQuery.js.
 */
import { and, asc, desc, eq, gt, gte, inArray, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { AUCTION_HIDDEN_STATUSES, PENDING_REVIEW_REASON, shekelsToAgorot, type AuctionStatus } from '@shared';
import { auctions, cars } from '../../db/schema.ts';

/** The price a card shows: the highest bid, or the start price before any bid. */
export const listedPrice = sql<number>`coalesce(${auctions.currentPriceAgorot}, ${auctions.startPriceAgorot})`;

/** Sort values the list accepts and what each one means. */
export const AUCTION_SORTS = {
  ending: asc(auctions.endsAt),
  'ending-soon': asc(auctions.endsAt),
  newest: desc(auctions.createdAt),
  oldest: asc(auctions.createdAt),
  price_asc: asc(listedPrice),
  'price-asc': asc(listedPrice),
  price_desc: desc(listedPrice),
  'price-desc': desc(listedPrice),
} as const;
export type AuctionSort = keyof typeof AUCTION_SORTS;
export const AUCTION_SORT_VALUES = Object.keys(AUCTION_SORTS) as [AuctionSort, ...AuctionSort[]];

const hidden: AuctionStatus[] = [...AUCTION_HIDDEN_STATUSES];
const notHidden = notInArray(auctions.status, hidden);
/** A listing an administrator has not approved yet is in no public list. */
export const notAwaitingReview = sql`${auctions.suspensionReason} is distinct from ${PENDING_REVIEW_REASON}`;

/**
 * The status and time part of the filter. Cancelled and draft auctions never appear
 * in the public list, whatever status is asked for. "live" and "ended" go by the
 * clock as well as the stored status, so a row the closer has not reached yet is
 * still filed correctly.
 */
export function statusCondition(status: AuctionStatus | undefined, now: Date): SQL {
  switch (status) {
    case 'live':
      return and(
        eq(auctions.status, 'live'),
        lte(auctions.startsAt, now),
        gt(auctions.endsAt, now),
        eq(auctions.isSuspended, false)
      )!;
    case 'ended':
      return and(notHidden, or(inArray(auctions.status, ['ended', 'sold']), lte(auctions.endsAt, now)))!;
    case 'sold':
      return eq(auctions.status, 'sold');
    case 'upcoming':
      return and(notHidden, gt(auctions.startsAt, now))!;
    case 'paused':
      return eq(auctions.status, 'paused');
    case 'cancelled':
    case 'draft':
      return sql`false`;
    default:
      return notHidden;
  }
}

/** "Lot #646b2b" or "#646b2b": a search for one auction by a fragment of its id. */
const LOT_TOKEN = /^(?:lot\s*#?|#)\s*([0-9a-f]{4,12})$/i;
const HEX_FRAGMENT = /^[0-9a-f]{4,12}$/i;
const MAX_SEARCH_WORDS = 6;

export function parseLotSearch(q: string | undefined): string | null {
  const match = (q ?? '').trim().match(LOT_TOKEN);
  return match ? match[1]!.toLowerCase() : null;
}

/** Escapes the characters LIKE treats specially, so the visitor's text matches literally. */
export function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

const auctionIdText = sql`replace(${auctions.id}::text, '-', '')`;

/**
 * The search box. A lot reference finds that auction. Anything else must match the
 * car word by word: every word has to appear in the make, model, trade name, plate or
 * description.
 */
export function searchCondition(q: string | undefined): SQL | undefined {
  const cleaned = (q ?? '').trim();
  if (!cleaned) return undefined;

  const lot = parseLotSearch(cleaned);
  if (lot) return sql`${auctionIdText} ilike ${likePattern(lot)}`;

  const words = cleaned.split(/\s+/).slice(0, MAX_SEARCH_WORDS);
  return and(
    ...words.map((word) => {
      const pattern = likePattern(word);
      return or(
        sql`${cars.make} ilike ${pattern}`,
        sql`${cars.model} ilike ${pattern}`,
        sql`${cars.kinuyMishari} ilike ${pattern}`,
        sql`${cars.plateNumber} ilike ${pattern}`,
        sql`${cars.description} ilike ${pattern}`,
        // A bare id fragment also finds its lot, without hiding cars that match the text.
        HEX_FRAGMENT.test(word) ? sql`${auctionIdText} ilike ${pattern}` : undefined
      );
    })
  );
}

/** Price bounds in shekels, compared with the price a card shows. */
export function priceCondition(minPrice: number | undefined, maxPrice: number | undefined): SQL | undefined {
  return and(
    minPrice === undefined ? undefined : gte(listedPrice, shekelsToAgorot(minPrice)),
    maxPrice === undefined ? undefined : lte(listedPrice, shekelsToAgorot(maxPrice))
  );
}

export interface AuctionListQuery {
  status?: AuctionStatus;
  q?: string;
  sort?: AuctionSort;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
}

export function buildAuctionListQuery(query: AuctionListQuery, now: Date): { where: SQL; orderBy: SQL[] } {
  const where = and(
    notAwaitingReview,
    statusCondition(query.status, now),
    searchCondition(query.q),
    query.category ? eq(cars.categoryId, query.category) : undefined,
    priceCondition(query.minPrice, query.maxPrice)
  )!;
  // The id breaks ties, so paging never repeats or skips a row.
  // Featured listings lead the default order (soonest to end); a visitor who picked
  // another order gets exactly that.
  const sort = query.sort ?? 'ending';
  const featuredFirst =
    sort === 'ending' || sort === 'ending-soon'
      ? [sql`(${auctions.featuredAt} is null or ${auctions.status} not in ('live', 'upcoming'))`]
      : [];
  return { where, orderBy: [...featuredFirst, AUCTION_SORTS[sort], asc(auctions.id)] };
}

/** Page and page size from a query string, clamped: page >= 1, 1 <= limit <= 50 (default 12). */
export function getPagination(query: { page?: number; limit?: number }) {
  const page = Math.max(1, Math.trunc(query.page ?? 1) || 1);
  const limit = Math.min(50, Math.max(1, Math.trunc(query.limit ?? 12) || 12));
  return { page, limit, offset: (page - 1) * limit };
}

export function paginate<T>(items: T[], total: number, { page, limit }: { page: number; limit: number }) {
  return { items, total, page, pages: Math.ceil(total / limit) };
}
