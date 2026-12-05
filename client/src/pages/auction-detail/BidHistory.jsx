import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../utils/formatMoney';
import { formatDateTime } from '../../utils/formatTime';
import { bidderLabel } from '../../utils/bidderLabel';

const NONE = new Set();

/**
 * The list of bids, newest first, with the viewer's own bids marked. A bid that
 * arrived after the page first loaded flashes once (see useLiveSignals). How the
 * list is kept current is said by the chip next to the countdown (ConnectionChip).
 * @param {Object} props
 * @param {object[]} props.bids
 * @param {Set<string>} [props.freshBidIds] - Ids of the bids that have just arrived.
 */
export default function BidHistory({ bids, freshBidIds = NONE }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-6">
      <h2 className="text-lg font-bold text-white mb-3">{t('auctionDetail.bidHistory')}</h2>
      {bids.length === 0 ? (
        <div className="text-slate-400 text-sm">{t('auctionDetail.noBidsYet')}</div>
      ) : (
        <ul className="space-y-2">
          {bids.map((b) => (
            <li
              key={b._id}
              className={`flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/5 px-3 py-2 text-sm text-white ${freshBidIds.has(String(b._id)) ? 'animate-bid-flash' : ''}`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div aria-hidden="true" className="h-8 w-8 shrink-0 rounded-full bg-cyan-500/20 flex items-center justify-center text-xs font-bold text-cyan-100">
                  {(b.bidderName || b.bidderTag || 'B')[0].toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="font-semibold break-words">
                    {bidderLabel(b, t)}
                    {b.isOwn && <span className="ms-2 text-[11px] font-normal text-cyan-300">({t('auctionDetail.you')})</span>}
                    {b.automatic && <span className="ms-2 text-[11px] font-normal text-slate-400">({t('auctionDetail.automaticBid')})</span>}
                  </div>
                  <div className="text-[11px] text-slate-400">{formatDateTime(b.createdAt, i18n.language)}</div>
                </div>
              </div>
              <div className="font-semibold shrink-0">{formatMoney(b.amount)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
