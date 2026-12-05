/**
 * Turns an auction's stored status plus its timestamps into the state a caller should
 * act on. Pure: no database. Ported from server/src/services/auctionStatus.js.
 */
import type { AuctionStatus } from './enums.ts';

export interface AuctionClock {
  status: AuctionStatus;
  startsAt: Date | string;
  endsAt: Date | string;
  isSuspended?: boolean;
}

const ms = (value: Date | string | number): number => new Date(value).getTime();

/** True once an auction reached a final outcome or its end time passed. */
export function isAuctionOver(auction: AuctionClock, now: Date | number = Date.now()): boolean {
  if (auction.status === 'ended' || auction.status === 'sold') return true;
  return ms(auction.endsAt) <= ms(now);
}

/** True while a stored draft/upcoming auction should already be live. */
export function isDueToGoLive(auction: AuctionClock, now: Date | number = Date.now()): boolean {
  if (auction.status !== 'draft' && auction.status !== 'upcoming') return false;
  const t = ms(now);
  return t >= ms(auction.startsAt) && t < ms(auction.endsAt);
}

/** The state an auction is effectively in right now, whether or not the closer has run. */
export function effectiveAuctionStatus(auction: AuctionClock, now: Date | number = Date.now()): AuctionStatus {
  if (auction.status === 'sold' || auction.status === 'cancelled') return auction.status;
  if (auction.isSuspended || auction.status === 'paused') return 'paused';
  if (isAuctionOver(auction, now)) return 'ended';
  if (isDueToGoLive(auction, now)) return 'live';
  return auction.status;
}
