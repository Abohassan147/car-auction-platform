import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../utils/formatMoney';

/**
 * Ranks the auctions that have attracted the most bids. Renders only what it is
 * given: when there is no data yet it shows an empty state instead of sample rows.
 *
 * @param {Object} props
 * @param {Array<{id: string, name: string, bids: number, volume: number}>} props.items - Auctions already sorted by bid count, best first.
 * @param {Function} [props.onSelect] - Called with the clicked row.
 */
export default function Leaderboard({ items = [], onSelect }) {
  const { t } = useTranslation();

  return (
    <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-3 min-w-0 w-full max-w-full">
      <div className="flex items-center justify-between min-w-0 gap-2">
        <h4 className="text-sm font-semibold text-foreground break-words shrink-0">{t('home.bidderMomentum')}</h4>
        <span className="text-[11px] text-muted-foreground uppercase tracking-[0.2em] shrink-0">{t('home.leaderboard.top3')}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('home.leaderboard.empty')}</p>
      ) : (
        <div className="space-y-2 min-w-0">
          {items.map((row, idx) => (
            <button
              key={row.id || row.name}
              type="button"
              onClick={() => onSelect && onSelect(row)}
              className="w-full min-h-tap text-start flex items-center justify-between gap-3 rounded-lg bg-white/5 border border-white/5 px-3 py-2 min-w-0 hover:bg-white/10 hover:border-white/20 transition"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="w-8 h-8 rounded-full bg-gradient-to-br from-cyan-500/30 to-indigo-500/30 text-foreground grid place-items-center text-sm font-bold shrink-0">
                  {idx + 1}
                </span>
                <div className="min-w-0 overflow-hidden">
                  <div className="font-semibold text-foreground break-words truncate">{row.name}</div>
                  <div className="text-[11px] text-muted-foreground">{t('home.leaderboard.bidsPlaced', { count: row.bids })}</div>
                </div>
              </div>
              <div className="text-end shrink-0">
                <div className="text-sm font-semibold text-link">{formatMoney(row.volume)}</div>
                <div className="text-[11px] text-muted-foreground">{t('home.leaderboard.currentPrice')}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
