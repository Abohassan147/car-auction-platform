/**
 * Field projections shared by the auction list endpoints (GET /auctions and the
 * watchlist), so the card payload is identical wherever an auction list is built.
 */
export const AUCTION_LIST_FIELDS = [
  'carId',
  'startsAt',
  'endsAt',
  'startPrice',
  'currentPrice',
  'status',
  'bidsCount',
  'winnerUserId',
  'sellerUserId',
  'createdAt',
  'updatedAt',
  'isSuspended',
].join(' ');

export const CAR_LIST_FIELDS = 'make model year mileage plateNumber images categoryId createdBy';
