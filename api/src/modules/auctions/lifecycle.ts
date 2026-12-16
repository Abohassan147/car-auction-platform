/**
 * Auction lifecycle writes: going live and closing.
 *
 * Every write here happens while holding the auction's row lock (SELECT ... FOR
 * UPDATE), the same lock a bid takes. A bid and the closer therefore never act on the
 * same auction at once: whichever gets the lock second re-reads the row and sees what
 * the first one did. This replaces the old server's load-then-save finalizer, which
 * could mark an auction sold with a stale top bid while a last-second bid extended it.
 */
import { and, desc, eq, gt, inArray, isNull, lte, min } from 'drizzle-orm';
import { NON_FINALIZABLE_STATUSES, isAuctionOver, isDueToGoLive } from '@shared';
import type { Db, Tx } from '../../db/client.ts';
import { auctions, bids, outbox, systemConfig, users, type Auction } from '../../db/schema.ts';
import { openDeal } from '../money/openDeal.ts';

const nonFinalizable: readonly string[] = NON_FINALIZABLE_STATUSES;

/** Locks and returns one auction row, or undefined if it does not exist. */
export async function lockAuction(tx: Tx, auctionId: string): Promise<Auction | undefined> {
  const rows = await tx.select().from(auctions).where(eq(auctions.id, auctionId)).for('update');
  return rows[0];
}

export async function isMarketplacePaused(tx: Tx | Db): Promise<boolean> {
  const rows = await tx.select({ paused: systemConfig.auctionsPaused }).from(systemConfig).limit(1);
  return rows[0]?.paused ?? false;
}

/**
 * Closes an auction whose end time has passed. The caller must hold the row lock and
 * pass the row it read under that lock.
 *
 * The highest bid wins and the auction becomes 'sold', unless a reserve price was set
 * and not reached, in which case it becomes 'ended' with no winner, as it does when
 * nobody bid. A no-op for auctions that are already final, cancelled, paused,
 * suspended, or not yet over.
 */
export async function finalizeLockedAuction(tx: Tx, auction: Auction, now: Date): Promise<Auction> {
  if (nonFinalizable.includes(auction.status)) return auction;
  if (auction.isSuspended) return auction;
  if (auction.endsAt.getTime() > now.getTime()) return auction;

  // Only an account in good standing can win, the same rule the second-chance offer
  // uses. A bidder who was restricted or removed after bidding is passed over, so the
  // next bidder gets the car instead of a deal that can never complete.
  const [top] = await tx
    .select({ id: bids.id, userId: bids.userId, amountAgorot: bids.amountAgorot })
    .from(bids)
    .innerJoin(users, eq(users.id, bids.userId))
    .where(and(eq(bids.auctionId, auction.id), eq(users.status, 'ACTIVE'), isNull(users.deletedAt)))
    .orderBy(desc(bids.amountAgorot))
    .limit(1);

  const reserveMet = !top || auction.reservePriceAgorot === null || top.amountAgorot >= auction.reservePriceAgorot;
  const sold = Boolean(top) && reserveMet;

  const [updated] = await tx
    .update(auctions)
    .set(
      sold && top
        ? {
            status: 'sold',
            winnerBidId: top.id,
            winnerUserId: top.userId,
            currentPriceAgorot: top.amountAgorot,
            dealStatus: 'pending',
          }
        : { status: 'ended', winnerBidId: null, winnerUserId: null }
    )
    .where(eq(auctions.id, auction.id))
    .returning();
  if (!updated) throw new Error(`Auction ${auction.id} disappeared while locked`);
  // A sold auction always has its deal, opened in the same transaction.
  if (sold) await openDeal(tx, updated, now);

  const bidders = await tx.selectDistinct({ userId: bids.userId }).from(bids).where(eq(bids.auctionId, auction.id));
  const winnerUserId = sold && top ? top.userId : null;

  await tx.insert(outbox).values({
    topic: 'auction.closed',
    payload: {
      auctionId: updated.id,
      status: updated.status,
      winnerUserId: updated.winnerUserId,
      sellerUserId: updated.sellerUserId,
      loserUserIds: bidders.map((b) => b.userId).filter((id) => id !== winnerUserId),
      finalPriceAgorot: sold ? updated.currentPriceAgorot : null,
      reserveMet,
      bidsCount: updated.bidsCount,
      endsAt: updated.endsAt.toISOString(),
    },
  });
  return updated;
}

/**
 * Closes every auction whose end time has passed. Called by the lifecycle job, which
 * wakes at each auction's end time and at least once a second.
 * Does nothing while an administrator has paused the marketplace.
 * @returns ids of the auctions this call closed.
 */
export async function closeDueAuctions(db: Db, now: Date = new Date()): Promise<string[]> {
  if (await isMarketplacePaused(db)) return [];

  const due = await db
    .select({ id: auctions.id })
    .from(auctions)
    .where(
      and(
        inArray(auctions.status, ['live', 'upcoming', 'draft']),
        eq(auctions.isSuspended, false),
        lte(auctions.endsAt, now)
      )
    );

  const closed: string[] = [];
  for (const { id } of due) {
    // One transaction per auction so a failure on one does not hold up the rest.
    const result = await db.transaction(async (tx) => {
      const locked = await lockAuction(tx, id);
      if (!locked) return null;
      const before = locked.status;
      const after = await finalizeLockedAuction(tx, locked, now);
      return after.status !== before ? after.id : null;
    });
    if (result) closed.push(result);
  }
  return closed;
}

/**
 * Moves upcoming and draft auctions whose start time has passed to 'live'.
 * @returns ids of the auctions this call opened.
 */
export async function promoteDueAuctions(db: Db, now: Date = new Date()): Promise<string[]> {
  if (await isMarketplacePaused(db)) return [];

  return db.transaction(async (tx) => {
    const opened = await tx
      .update(auctions)
      .set({ status: 'live' })
      .where(
        and(
          inArray(auctions.status, ['upcoming', 'draft']),
          eq(auctions.isSuspended, false),
          lte(auctions.startsAt, now),
          gt(auctions.endsAt, now)
        )
      )
      .returning({ id: auctions.id, endsAt: auctions.endsAt });

    if (opened.length > 0) {
      await tx.insert(outbox).values(
        opened.map((a) => ({
          topic: 'auction.live',
          payload: { auctionId: a.id, endsAt: a.endsAt.toISOString() },
        }))
      );
    }
    return opened.map((a) => a.id);
  });
}

/**
 * How long until the next auction is due to open or close, in milliseconds, or null
 * when none is scheduled. The lifecycle job sleeps exactly that long, so an auction
 * closes at its end time and not at the next tick after it.
 */
export async function msUntilNextDeadline(db: Db, now: Date = new Date()): Promise<number | null> {
  const [[ending], [starting]] = await Promise.all([
    db
      .select({ at: min(auctions.endsAt) })
      .from(auctions)
      .where(
        and(
          inArray(auctions.status, ['live', 'upcoming', 'draft']),
          eq(auctions.isSuspended, false),
          gt(auctions.endsAt, now)
        )
      ),
    db
      .select({ at: min(auctions.startsAt) })
      .from(auctions)
      .where(
        and(
          inArray(auctions.status, ['upcoming', 'draft']),
          eq(auctions.isSuspended, false),
          gt(auctions.startsAt, now)
        )
      ),
  ]);
  const times = [ending?.at, starting?.at].flatMap((at) => (at ? [at.getTime()] : []));
  return times.length > 0 ? Math.min(...times) - now.getTime() : null;
}

/**
 * Brings one auction's stored status in line with the clock: closes it if its end
 * passed, opens it if its start did. The detail page calls this when it reads a row
 * the periodic job has not reached yet, so a visitor arriving at the final second
 * sees the result, not a stale "live".
 */
export async function refreshAuction(db: Db, auctionId: string, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const auction = await lockAuction(tx, auctionId);
    if (!auction || auction.isSuspended || (await isMarketplacePaused(tx))) return;
    if (isAuctionOver(auction, now)) {
      await finalizeLockedAuction(tx, auction, now);
    } else if (isDueToGoLive(auction, now)) {
      await tx.update(auctions).set({ status: 'live' }).where(eq(auctions.id, auction.id));
      await tx.insert(outbox).values({
        topic: 'auction.live',
        payload: { auctionId: auction.id, endsAt: auction.endsAt.toISOString() },
      });
    }
  });
}

/** True when the stored status no longer matches the clock and refreshAuction would change it. */
export function needsRefresh(auction: Auction, now: Date = new Date()): boolean {
  if (auction.isSuspended || nonFinalizable.includes(auction.status)) return false;
  return isAuctionOver(auction, now) || isDueToGoLive(auction, now);
}
