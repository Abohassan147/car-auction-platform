import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../utils/formatMoney';

/**
 * Renders a compact summary bar for an auction's bidding metrics: the current/final bid
 * (label adapts to status), the total bid count, and the starting price. Used on cards
 * and detail views.
 *
 * @param {Object} props
 * @param {number} props.currentBid - Current bid amount (falls back to startBid if absent).
 * @param {number} props.startBid - Opening/starting bid amount.
 * @param {number} [props.bidsCount] - Total number of bids placed.
 * @param {('live'|'ended'|'sold'|string)} [props.status] - Auction status that selects the primary label.
 */
export default function BidMetaBar({ currentBid, startBid, bidsCount = 0, status = 'live' }) {
  const { t } = useTranslation();
  const labelMap = {
    ended: t('auctionDetail.finalPrice'),
    sold: t('auctionDetail.finalPrice'),
    live: t('auctionDetail.currentBid'),
  };
  const label = labelMap[status] || t('auctionDetail.openingBid');
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 flex items-center justify-between gap-3 text-sm text-slate-100 min-w-0 max-w-full">
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-[0.2em] text-muted-foreground truncate">{label}</p>
        <p className="text-lg font-bold text-link truncate">{formatMoney(currentBid || startBid)}</p>
      </div>
      <div className="text-end shrink-0">
        <p className="text-[11px] uppercase tracking-[0.2em] text-muted-foreground">{t('auctionDetail.bids')}</p>
        <p className="text-base font-semibold">{bidsCount}</p>
        <p className="text-[10px] text-muted-foreground">{t('auctionDetail.start')} {formatMoney(startBid)}</p>
      </div>
    </div>
  );
}
