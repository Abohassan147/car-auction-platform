/**
 * Turns the events the server records (outbox rows) into what browsers are told.
 *
 * This is the one place that decides who hears what, so it is also where privacy is
 * kept: an auction's room and the list room are public and never receive an account
 * id, only the per-auction bidder label the page already shows. Anything about a
 * particular person goes to that person's own room.
 */
import { z } from 'zod';
import { agorotToShekels } from '@shared';
import { bidderTag } from '../modules/auctions/present.ts';

/** One thing to say to everyone in one room. */
export interface RealtimeMessage {
  room: string;
  event: string;
  data: Record<string, unknown>;
}

export const LIST_ROOM = 'auctions';
export const auctionRoom = (auctionId: string): string => `auction:${auctionId}`;
export const userRoom = (userId: string): string => `user:${userId}`;

/** What happened to a signed-in user on an auction they take part in. */
export type ActivityKind = 'leading' | 'outbid' | 'won' | 'lost' | 'sold' | 'unsold' | 'cancelled';

const id = z.string().min(1);
const bidRow = z.object({
  id,
  userId: id,
  amountAgorot: z.number(),
  source: z.string(),
  createdAt: z.string(),
});

const bidPlaced = z.object({
  auctionId: id,
  bidderUserId: id,
  previousBidderUserId: id.nullable().optional(),
  leaderUserId: id,
  amountAgorot: z.number(),
  bidsCount: z.number(),
  endsAt: z.string(),
  extended: z.boolean().optional(),
  bids: z.array(bidRow).optional(),
  reserveMet: z.boolean().optional(),
  buyNowPrice: z.number().nullable().optional(),
});

const bidsVoided = z.object({
  auctionId: id,
  priceAgorot: z.number(),
  bidsCount: z.number(),
  leaderUserId: id.nullable(),
  endsAt: z.string(),
});

const auctionClosed = z.object({
  auctionId: id,
  status: z.string(),
  winnerUserId: id.nullable(),
  sellerUserId: id,
  previousBidderUserId: id.nullable().optional(),
  finalPriceAgorot: z.number().nullable(),
  reserveMet: z.boolean().optional(),
  bidsCount: z.number(),
  endsAt: z.string().optional(),
  bid: bidRow.optional(),
});

const auctionLive = z.object({ auctionId: id, endsAt: z.string() });
const auctionCancelled = z.object({ auctionId: id, sellerUserId: id });
const auctionCreated = z.object({ auctionId: id, status: z.string() });
const dealUpdated = z.object({ dealId: id, auctionId: id, state: z.string(), buyerUserId: id, sellerUserId: id });
const messageSent = z.object({ dealId: id, auctionId: id, senderUserId: id, receiverUserId: id });
const ticketUpdated = z.object({ ticketId: id, userId: id });

type BidRow = z.infer<typeof bidRow>;

/** A bid as an auction's public page shows it: the amount and the bidder's label. */
function publicBid(secret: string, auctionId: string, bid: BidRow) {
  return {
    _id: bid.id,
    id: bid.id,
    amount: agorotToShekels(bid.amountAgorot),
    createdAt: bid.createdAt,
    automatic: bid.source === 'proxy',
    bidderTag: bidderTag(secret, auctionId, bid.userId),
  };
}

const activity = (userId: string, auctionId: string, kind: ActivityKind): RealtimeMessage => ({
  room: userRoom(userId),
  event: 'me:activity',
  data: { auctionId, kind },
});

/** Leaves out the keys that have no value, so a page never overwrites a field with undefined. */
function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

/**
 * The messages one recorded event produces. An event of an unknown kind, or one whose
 * payload does not have the expected shape, produces none.
 * @param secret - AUTH_SECRET, which keys the bidder labels.
 */
export function toMessages(topic: string, payload: unknown, secret: string): RealtimeMessage[] {
  switch (topic) {
    case 'bid.placed': {
      const parsed = bidPlaced.safeParse(payload);
      if (!parsed.success) return [];
      const e = parsed.data;
      const currentPrice = agorotToShekels(e.amountAgorot);
      const involved = new Set([
        e.bidderUserId,
        e.leaderUserId,
        ...(e.previousBidderUserId ? [e.previousBidderUserId] : []),
      ]);
      return [
        {
          room: auctionRoom(e.auctionId),
          event: 'auction:bid',
          data: compact({
            auctionId: e.auctionId,
            currentPrice,
            bidsCount: e.bidsCount,
            endsAt: e.endsAt,
            extended: e.extended ?? false,
            reserveMet: e.reserveMet,
            buyNowPrice: e.buyNowPrice,
            bids: (e.bids ?? []).map((bid) => publicBid(secret, e.auctionId, bid)),
          }),
        },
        {
          room: LIST_ROOM,
          event: 'list:update',
          data: { auctionId: e.auctionId, currentPrice, bidsCount: e.bidsCount, endsAt: e.endsAt },
        },
        ...[...involved].map((userId) =>
          activity(userId, e.auctionId, userId === e.leaderUserId ? 'leading' : 'outbid')
        ),
      ];
    }

    case 'bids.voided': {
      const parsed = bidsVoided.safeParse(payload);
      if (!parsed.success) return [];
      const e = parsed.data;
      const data = {
        auctionId: e.auctionId,
        currentPrice: agorotToShekels(e.priceAgorot),
        bidsCount: e.bidsCount,
        endsAt: e.endsAt,
        // Pages only ever count bids upwards; this says the count really went down.
        voided: true,
      };
      return [
        // The same event a bid sends, so every open page takes the new price the same way.
        { room: auctionRoom(e.auctionId), event: 'auction:bid', data: { ...data, extended: false, bids: [] } },
        { room: LIST_ROOM, event: 'list:update', data },
        ...(e.leaderUserId ? [activity(e.leaderUserId, e.auctionId, 'leading' as const)] : []),
      ];
    }

    case 'auction.closed': {
      const parsed = auctionClosed.safeParse(payload);
      if (!parsed.success) return [];
      const e = parsed.data;
      const sold = e.status === 'sold';
      const state = compact({
        auctionId: e.auctionId,
        status: e.status,
        bidsCount: e.bidsCount,
        endsAt: e.endsAt,
        currentPrice: e.finalPriceAgorot === null ? undefined : agorotToShekels(e.finalPriceAgorot),
      });
      const messages: RealtimeMessage[] = [
        {
          room: auctionRoom(e.auctionId),
          event: 'auction:state',
          data: compact({
            ...state,
            hasWinner: e.winnerUserId !== null,
            reserveMet: e.reserveMet,
            // Nothing can be bought outright once the auction is over.
            buyNowPrice: null,
            bids: e.bid ? [publicBid(secret, e.auctionId, e.bid)] : undefined,
          }),
        },
        { room: LIST_ROOM, event: 'list:update', data: state },
        activity(e.sellerUserId, e.auctionId, sold ? 'sold' : 'unsold'),
      ];
      if (e.winnerUserId) messages.push(activity(e.winnerUserId, e.auctionId, 'won'));
      // Bought outright from under the leading bidder.
      if (e.previousBidderUserId && e.previousBidderUserId !== e.winnerUserId) {
        messages.push(activity(e.previousBidderUserId, e.auctionId, 'lost'));
      }
      return messages;
    }

    case 'auction.live': {
      const parsed = auctionLive.safeParse(payload);
      if (!parsed.success) return [];
      const data = { auctionId: parsed.data.auctionId, status: 'live', endsAt: parsed.data.endsAt };
      return [
        { room: auctionRoom(parsed.data.auctionId), event: 'auction:state', data },
        { room: LIST_ROOM, event: 'list:update', data },
      ];
    }

    case 'auction.paused': {
      const parsed = z.object({ auctionId: id }).safeParse(payload);
      if (!parsed.success) return [];
      const data = { auctionId: parsed.data.auctionId, status: 'paused' };
      return [
        { room: auctionRoom(parsed.data.auctionId), event: 'auction:state', data },
        { room: LIST_ROOM, event: 'list:update', data },
      ];
    }

    case 'auction.cancelled': {
      const parsed = auctionCancelled.safeParse(payload);
      if (!parsed.success) return [];
      const data = { auctionId: parsed.data.auctionId, status: 'cancelled' };
      return [
        { room: auctionRoom(parsed.data.auctionId), event: 'auction:state', data: { ...data, buyNowPrice: null } },
        { room: LIST_ROOM, event: 'list:update', data },
        activity(parsed.data.sellerUserId, parsed.data.auctionId, 'cancelled'),
      ];
    }

    case 'auction.created': {
      const parsed = auctionCreated.safeParse(payload);
      if (!parsed.success) return [];
      return [
        { room: LIST_ROOM, event: 'list:new', data: { auctionId: parsed.data.auctionId, status: parsed.data.status } },
      ];
    }

    case 'deal.updated': {
      const parsed = dealUpdated.safeParse(payload);
      if (!parsed.success) return [];
      const e = parsed.data;
      const data = { dealId: e.dealId, auctionId: e.auctionId, state: e.state };
      // A deal is between two people; nobody else hears of it. The seller is not told
      // about an offer the next bidder has not answered yet.
      const audience =
        e.state === 'offered' || e.state === 'declined' ? [e.buyerUserId] : [e.buyerUserId, e.sellerUserId];
      return audience.map((userId) => ({ room: userRoom(userId), event: 'me:deal', data }));
    }

    case 'message.sent': {
      const parsed = messageSent.safeParse(payload);
      if (!parsed.success) return [];
      const e = parsed.data;
      // Says only that there is something new; the text is fetched by whoever may read it.
      const data = { dealId: e.dealId, auctionId: e.auctionId };
      return [e.receiverUserId, e.senderUserId].map((userId) => ({
        room: userRoom(userId),
        event: 'me:message',
        data: { ...data, mine: userId === e.senderUserId },
      }));
    }

    case 'ticket.updated': {
      const parsed = ticketUpdated.safeParse(payload);
      if (!parsed.success) return [];
      return [{ room: userRoom(parsed.data.userId), event: 'me:ticket', data: { ticketId: parsed.data.ticketId } }];
    }

    case 'verification.decided': {
      const parsed = z.object({ userId: id, kind: z.string(), status: z.string() }).safeParse(payload);
      if (!parsed.success) return [];
      const { userId, kind, status } = parsed.data;
      return [{ room: userRoom(userId), event: 'me:verification', data: { kind, status } }];
    }

    default:
      return [];
  }
}
