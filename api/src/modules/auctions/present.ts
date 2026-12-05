/**
 * The shapes auctions, cars and bids leave the server in.
 *
 * They keep the field names the client already reads (`_id`, a nested `carId`,
 * prices in whole shekels), so the pages did not have to change when the server did.
 * What a caller sees depends on who they are: the reserve price is for the seller,
 * the winner's identity for the two parties to the sale, bidder names for nobody but
 * administrators.
 */
import { createHmac } from 'node:crypto';
import { agorotToShekels, type UserRole } from '@shared';
import type { Auction, Bid, Car } from '../../db/schema.ts';
import { resolveImages, type MediaResolver } from '../../services/media.ts';
import { availableBuyNowPrice } from '../bids/buyNow.ts';

/** Who is asking; null for a visitor who is not signed in. */
export type Viewer = { id: string; role: UserRole } | null;

const shekelsOrNull = (agorot: number | null): number | null => (agorot === null ? null : agorotToShekels(agorot));

export function isReserveMet(auction: Auction): boolean {
  if (auction.reservePriceAgorot === null) return true;
  return auction.bidsCount > 0 && (auction.currentPriceAgorot ?? 0) >= auction.reservePriceAgorot;
}

export function presentAuction(auction: Auction, viewer: Viewer) {
  const isAdmin = viewer?.role === 'admin';
  const isSeller = viewer?.id === auction.sellerUserId;
  const isWinner = viewer !== null && viewer.id === auction.winnerUserId;
  return {
    _id: auction.id,
    id: auction.id,
    startsAt: auction.startsAt,
    endsAt: auction.endsAt,
    startPrice: agorotToShekels(auction.startPriceAgorot),
    // Until the first bid the price on show is the start price.
    currentPrice: agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot),
    status: auction.status,
    bidsCount: auction.bidsCount,
    sellerUserId: auction.sellerUserId,
    // Who won is between the seller, the winner and the administrators.
    winnerUserId: isAdmin || isSeller || isWinner ? auction.winnerUserId : null,
    hasWinner: auction.winnerUserId !== null,
    isSuspended: auction.isSuspended,
    featured: auction.featuredAt !== null,
    buyNowPrice: availableBuyNowPrice(auction),
    // Bidders learn that a reserve exists and whether it is met, never the figure.
    hasReserve: auction.reservePriceAgorot !== null,
    reserveMet: isReserveMet(auction),
    ...(isAdmin || isSeller ? { reservePrice: shekelsOrNull(auction.reservePriceAgorot) } : {}),
    createdAt: auction.createdAt,
    updatedAt: auction.updatedAt,
  };
}

/** The car as it appears on a card in a list. */
export function presentCarSummary(car: Car, media: MediaResolver) {
  return {
    _id: car.id,
    id: car.id,
    make: car.make,
    model: car.model,
    year: car.year,
    mileage: car.mileage,
    plateNumber: car.plateNumber,
    images: resolveImages(car.images, media),
    categoryId: car.categoryId,
    createdBy: car.createdBy,
  };
}

/** The whole car. `seller`, when given, replaces the owner id by `{ _id, name }`. */
export function presentCar(car: Car, media: MediaResolver, seller?: { id: string; name: string | null }) {
  return {
    ...presentCarSummary(car, media),
    vin: car.vin,
    hand: car.hand,
    color: car.color,
    fuelType: car.fuelType,
    kinuyMishari: car.kinuyMishari,
    description: car.description,
    status: car.status,
    isDamaged: car.isDamaged,
    governmentalMeta: {
      ownership: car.govOwnership ?? '',
      licenseValidUntil: car.govLicenseValidUntil ?? '',
    },
    governmentVerified: car.governmentVerified,
    governmentVerifiedAt: car.governmentVerifiedAt,
    createdBy: seller ? { _id: seller.id, id: seller.id, name: seller.name } : car.createdBy,
    createdAt: car.createdAt,
    updatedAt: car.updatedAt,
  };
}

export function presentAuctionCard(
  row: { auction: Auction; car: Car; dealerName?: string | null; sellerRole?: string },
  viewer: Viewer,
  media: MediaResolver
) {
  return {
    ...presentAuction(row.auction, viewer),
    carId: presentCarSummary(row.car, media),
    /** Set when the seller is a verified dealer: who they trade as, and the id of their page. */
    dealer:
      row.sellerRole === 'dealer' && row.dealerName
        ? { id: row.auction.sellerUserId, businessName: row.dealerName }
        : null,
  };
}

export function presentMedia(auction: Auction, media: MediaResolver) {
  return auction.media.flatMap((item) => {
    const url = media(item.key);
    return url === null ? [] : [{ type: item.type, key: item.key, url, cover: item.cover === true }];
  });
}

/**
 * A label for a bidder on one auction's public page, e.g. "4F2A". The same bidder
 * keeps it throughout that auction, but it cannot be matched to their label on
 * another auction or traced back to their account.
 */
export function bidderTag(secret: string, auctionId: string, userId: string): string {
  return createHmac('sha256', secret).update(`bidder:${auctionId}:${userId}`).digest('hex').slice(0, 4).toUpperCase();
}

export function presentBid(bid: Bid, viewer: Viewer, secret: string, bidderName?: string) {
  return {
    _id: bid.id,
    id: bid.id,
    amount: agorotToShekels(bid.amountAgorot),
    createdAt: bid.createdAt,
    /** Placed by the system for a bidder who set a maximum. */
    automatic: bid.source === 'proxy',
    bidderTag: bidderTag(secret, bid.auctionId, bid.userId),
    isOwn: viewer !== null && viewer.id === bid.userId,
    ...(viewer?.role === 'admin' ? { bidderName, userId: bid.userId } : {}),
  };
}
