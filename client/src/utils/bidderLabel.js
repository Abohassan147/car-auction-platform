/**
 * Display name for a bid's author. The backend only sends real names to admins;
 * everyone else sees the stable anonymous tag.
 * @param {{bidderName?: string, bidderTag?: string}} bid
 * @param {Function} t
 * @returns {string}
 */
export function bidderLabel(bid, t) {
  if (bid.bidderName) return bid.bidderName;
  if (bid.bidderTag) return `${t('auctionDetail.bidder')} #${bid.bidderTag}`;
  return t('auctionDetail.anonymousBidder');
}
