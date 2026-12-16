/**
 * Taking a banned account's bids out of the auctions that are still open.
 *
 * Banning a shill stops them bidding again, and closing an auction already passes
 * over a banned bidder. But while the auction runs, the price they pushed up stays,
 * and honest bidders have to beat it. This removes their bids, so the price falls
 * back to the highest bid that is left.
 *
 * What it does not do: undo what honest bidders did in answer. Someone who bid 1,300
 * to beat a fake 1,200 still has a bid of 1,300. Nobody can know what they would have
 * bid otherwise, and a bid is binding.
 */
import { and, count, desc, eq, inArray, max } from 'drizzle-orm';
import { AUCTION_FINAL_STATUSES, type AuctionStatus } from '@shared';
import type { Tx } from '../../db/client.ts';
import { auctions, bids, outbox, proxyBids, voidedBids } from '../../db/schema.ts';
import { lockAuction } from '../auctions/lifecycle.ts';

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];

/**
 * Moves every bid of the account on an auction that is not over into `voided_bids`,
 * drops its automatic maximums there, and sets each auction's price and count to what
 * the remaining bids make them. An auction left with no bids goes back to having none.
 * Auctions that are over are not touched: their winner and their deal stand as they are.
 *
 * @param reason - kept with each voided bid, for whoever reads the record later.
 * @returns the ids of the auctions that changed.
 */
export async function voidBidsOf(tx: Tx, userId: string, reason: string, now: Date = new Date()): Promise<string[]> {
  const open = await tx
    .selectDistinct({ auctionId: bids.auctionId })
    .from(bids)
    .innerJoin(auctions, eq(auctions.id, bids.auctionId))
    .where(and(eq(bids.userId, userId), inArray(auctions.status, ['live', 'upcoming', 'paused', 'draft'])));

  const changed: string[] = [];
  // In a fixed order, so two calls never lock the same auctions the other way round.
  for (const auctionId of open.map((row) => row.auctionId).sort()) {
    const auction = await lockAuction(tx, auctionId);
    // It may have closed while this waited for the lock.
    if (!auction || finalStatuses.includes(auction.status)) continue;

    const theirs = await tx
      .delete(bids)
      .where(and(eq(bids.auctionId, auctionId), eq(bids.userId, userId)))
      .returning();
    if (theirs.length === 0) continue;
    await tx.insert(voidedBids).values(
      theirs.map((bid) => ({
        id: bid.id,
        auctionId: bid.auctionId,
        userId: bid.userId,
        amountAgorot: bid.amountAgorot,
        source: bid.source,
        placedAt: bid.createdAt,
        voidedAt: now,
        reason,
      }))
    );
    await tx.delete(proxyBids).where(and(eq(proxyBids.auctionId, auctionId), eq(proxyBids.userId, userId)));

    const [left] = await tx
      .select({ top: max(bids.amountAgorot), n: count() })
      .from(bids)
      .where(eq(bids.auctionId, auctionId));
    const [leader] = await tx
      .select({ userId: bids.userId })
      .from(bids)
      .where(eq(bids.auctionId, auctionId))
      .orderBy(desc(bids.amountAgorot))
      .limit(1);
    const currentPriceAgorot = left?.top ?? null;
    const bidsCount = left?.n ?? 0;
    await tx.update(auctions).set({ currentPriceAgorot, bidsCount }).where(eq(auctions.id, auctionId));
    await tx.insert(outbox).values({
      topic: 'bids.voided',
      payload: {
        auctionId,
        // The price a page shows: the highest bid left, or the start price again.
        priceAgorot: currentPriceAgorot ?? auction.startPriceAgorot,
        bidsCount,
        leaderUserId: leader?.userId ?? null,
        endsAt: auction.endsAt.toISOString(),
      },
    });
    changed.push(auctionId);
  }
  return changed;
}
