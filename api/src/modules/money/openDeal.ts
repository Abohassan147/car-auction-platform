/**
 * Opening the deal that follows a sold auction. Called in the transaction that marks
 * the auction sold, under its row lock, so an auction is never sold without a deal.
 */
import { and, eq } from 'drizzle-orm';
import { dealDeadline } from '@shared';
import type { Tx } from '../../db/client.ts';
import { deals, depositHolds, outbox, type Auction, type Deal } from '../../db/schema.ts';
import { loadMoneySettings } from './settings.ts';
import { currentTerms } from './terms.ts';

export async function openDeal(tx: Tx, auction: Auction, now: Date): Promise<Deal> {
  if (!auction.winnerUserId || auction.currentPriceAgorot === null) {
    throw new Error(`Auction ${auction.id} has no winner to open a deal for`);
  }
  const settings = await loadMoneySettings(tx);
  const [hold] = await tx
    .select({ id: depositHolds.id })
    .from(depositHolds)
    .where(
      and(
        eq(depositHolds.auctionId, auction.id),
        eq(depositHolds.userId, auction.winnerUserId),
        eq(depositHolds.status, 'held')
      )
    );
  const [deal] = await tx
    .insert(deals)
    .values({
      auctionId: auction.id,
      sellerUserId: auction.sellerUserId,
      buyerUserId: auction.winnerUserId,
      bidId: auction.winnerBidId,
      priceAgorot: auction.currentPriceAgorot,
      state: 'pending',
      depositHoldId: hold?.id ?? null,
      deadlineAt: dealDeadline(now, settings),
      terms: await currentTerms(tx, auction.sellerUserId, settings, now),
    })
    .returning();
  if (!deal) throw new Error('Deal insert returned no row');
  await tx.insert(outbox).values({ topic: 'deal.updated', payload: dealEvent(deal) });
  return deal;
}

/** What the two sides' pages are told when a deal changes. */
export function dealEvent(deal: Deal): Record<string, unknown> {
  return {
    dealId: deal.id,
    auctionId: deal.auctionId,
    state: deal.state,
    buyerUserId: deal.buyerUserId,
    sellerUserId: deal.sellerUserId,
    // For the emails: which kind of news this is.
    secondChance: deal.secondChance,
    buyerConfirmed: deal.buyerConfirmedAt !== null,
    sellerConfirmed: deal.sellerConfirmedAt !== null,
    outcome: deal.outcome,
    reportedBy: deal.reportedBy,
  };
}
