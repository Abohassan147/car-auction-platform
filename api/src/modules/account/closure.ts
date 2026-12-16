/**
 * Closing an account and handing a user their own information.
 *
 * Both are things the privacy policy says a user can ask for. An administrator can
 * close an account from the admin pages; the account's owner can do it themselves
 * from their settings. The two go through the same code, so what "deleted" means is
 * one thing.
 */
import { and, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { agorotToShekels } from '@shared';
import type { DbOrTx, Tx } from '../../db/client.ts';
import {
  auctions,
  bids,
  cars,
  deals,
  fees,
  messages,
  paymentMethods,
  proxyBids,
  ticketMessages,
  tickets,
  uploads,
  users,
  verificationCodes,
  verificationRequests,
  watchlistItems,
  type Upload,
  type User,
} from '../../db/schema.ts';
import { revokeAllSessions } from '../auth/sessions.ts';

/**
 * What still ties an account to other people: it cannot be closed while any of these
 * is open, because someone else is waiting on it.
 * @returns a phrase for each kind of open business; empty when the account is free to close.
 */
export async function openBusiness(tx: DbOrTx, userId: string): Promise<string[]> {
  const [[selling], [dealing], [owing], [bidding]] = await Promise.all([
    tx
      .select({ n: count() })
      .from(auctions)
      .where(and(eq(auctions.sellerUserId, userId), sql`${auctions.status} not in ('ended', 'sold', 'cancelled')`)),
    tx
      .select({ n: count() })
      .from(deals)
      .where(
        and(
          inArray(deals.state, ['offered', 'pending', 'disputed']),
          or(eq(deals.buyerUserId, userId), eq(deals.sellerUserId, userId))
        )
      ),
    tx
      .select({ n: count() })
      .from(fees)
      .where(and(eq(fees.userId, userId), inArray(fees.status, ['pending', 'failed']))),
    tx
      .select({ n: count() })
      .from(bids)
      .innerJoin(auctions, eq(auctions.id, bids.auctionId))
      .where(and(eq(bids.userId, userId), sql`${auctions.status} not in ('ended', 'sold', 'cancelled')`)),
  ]);
  return [
    ...(selling!.n > 0 ? ['auctions that are still open'] : []),
    ...(dealing!.n > 0 ? ['a sale in progress'] : []),
    ...(owing!.n > 0 ? ['fees that are not settled'] : []),
    ...(bidding!.n > 0 ? ['bids on auctions that are still open'] : []),
  ];
}

/**
 * Wipes what says who the person is, and every way of signing in. Bids, sales and
 * fees refer to the account, so the row stays, without a name, an address or a phone.
 *
 * Identity documents the account sent in for verification are personal too: their
 * details are cleared here and their files are returned for deletion.
 *
 * @returns the uploaded files to delete once the transaction has committed.
 */
export async function wipeAccount(tx: Tx, target: User, now: Date = new Date()): Promise<Pick<Upload, 'id' | 'key'>[]> {
  const requests = await tx
    .select({ documents: verificationRequests.documents })
    .from(verificationRequests)
    .where(eq(verificationRequests.userId, target.id));
  const documentIds = requests.flatMap((request) => request.documents);

  const files = await tx
    .select({ id: uploads.id, key: uploads.key })
    .from(uploads)
    .where(
      or(
        documentIds.length > 0 ? inArray(uploads.id, documentIds) : undefined,
        target.profilePictureKey ? eq(uploads.key, target.profilePictureKey) : undefined
      ) ?? sql`false`
    );

  await tx
    .update(users)
    .set({
      name: 'Deleted user',
      email: `deleted-${target.id}@deleted.invalid`,
      phone: null,
      passwordHash: null,
      isEmailVerified: false,
      isPhoneVerified: false,
      profilePictureKey: null,
      tokenVersion: target.tokenVersion + 1,
      deletedAt: now,
    })
    .where(eq(users.id, target.id));
  await revokeAllSessions(tx, target.id);
  await tx.delete(verificationCodes).where(eq(verificationCodes.userId, target.id));
  await tx.delete(watchlistItems).where(eq(watchlistItems.userId, target.id));
  await tx.delete(proxyBids).where(eq(proxyBids.userId, target.id));
  await tx
    .update(verificationRequests)
    .set({ details: {}, documents: [] })
    .where(eq(verificationRequests.userId, target.id));
  await tx
    .update(paymentMethods)
    .set({ removedAt: now, isDefault: false })
    .where(and(eq(paymentMethods.userId, target.id), isNull(paymentMethods.removedAt)));
  return files;
}

const shekels = (agorot: number | null): number | null => (agorot === null ? null : agorotToShekels(agorot));

/**
 * Everything the site holds that the user gave or did, as plain data they can keep:
 * the account, the cars and auctions they listed, their bids, their deals, what they
 * wrote to the other side of a deal and to support. Other people's details are left
 * out: the other party of a deal appears only as an id.
 */
export async function exportAccount(db: DbOrTx, user: User) {
  const [myCars, myAuctions, myBids, myDeals, myMessages, myTickets, myTicketMessages] = await Promise.all([
    db.select().from(cars).where(eq(cars.createdBy, user.id)),
    db.select().from(auctions).where(eq(auctions.sellerUserId, user.id)),
    db.select().from(bids).where(eq(bids.userId, user.id)),
    db
      .select()
      .from(deals)
      .where(or(eq(deals.buyerUserId, user.id), eq(deals.sellerUserId, user.id))),
    db.select().from(messages).where(eq(messages.senderId, user.id)),
    db.select().from(tickets).where(eq(tickets.userId, user.id)),
    db.select().from(ticketMessages).where(eq(ticketMessages.senderId, user.id)),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    account: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      language: user.preferredLanguage,
      emailVerified: user.isEmailVerified,
      phoneVerified: user.isPhoneVerified,
      identityVerifiedAt: user.identityVerifiedAt,
      termsVersion: user.termsVersion,
      termsAcceptedAt: user.termsAcceptedAt,
      createdAt: user.createdAt,
    },
    cars: myCars.map((car) => ({
      id: car.id,
      plateNumber: car.plateNumber,
      make: car.make,
      model: car.model,
      year: car.year,
      mileage: car.mileage,
      description: car.description,
      createdAt: car.createdAt,
    })),
    auctions: myAuctions.map((auction) => ({
      id: auction.id,
      carId: auction.carId,
      status: auction.status,
      startPrice: shekels(auction.startPriceAgorot),
      finalPrice: shekels(auction.currentPriceAgorot),
      startsAt: auction.startsAt,
      endsAt: auction.endsAt,
    })),
    bids: myBids.map((bid) => ({
      id: bid.id,
      auctionId: bid.auctionId,
      amount: shekels(bid.amountAgorot),
      placedAt: bid.createdAt,
    })),
    deals: myDeals.map((deal) => ({
      id: deal.id,
      auctionId: deal.auctionId,
      yourSide: deal.buyerUserId === user.id ? 'buyer' : 'seller',
      price: shekels(deal.priceAgorot),
      state: deal.state,
      outcome: deal.outcome,
      openedAt: deal.createdAt,
      closedAt: deal.closedAt,
    })),
    messages: myMessages.map((message) => ({
      id: message.id,
      dealId: message.dealId,
      auctionId: message.auctionId,
      text: message.text,
      sentAt: message.createdAt,
    })),
    supportRequests: myTickets.map((ticket) => ({
      id: ticket.id,
      type: ticket.type,
      status: ticket.status,
      reason: ticket.reason,
      openedAt: ticket.createdAt,
    })),
    supportMessages: myTicketMessages.map((message) => ({
      id: message.id,
      ticketId: message.ticketId,
      text: message.body,
      sentAt: message.createdAt,
    })),
  };
}
