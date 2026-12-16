import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AuctionCard from '../components/AuctionCard';
import SectionTag from '../components/SectionTag';
import useWatchlistToggle from '../hooks/useWatchlistToggle';
import { idOf } from '../utils/ids';
import { carTitle } from '../utils/carTitle';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Watchlist page (route: /watchlist, protected). Displays the auctions the user
 * has saved, loaded via the useWatchlist hook, as a grid of AuctionCards. Users
 * can open an auction or remove it from their watchlist.
 */
export default function Watchlist() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { watchlistItems, watchlistLoading, watchlistError, watchError, toggle, isPending } = useWatchlistToggle();
  const combinedError = watchError || watchlistError;
  usePageTitle(t('nav.watchlist'));

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-7xl mx-auto space-y-8">
      <div className="space-y-2">
        <SectionTag label={t('nav.watchlist')} />
        <h1 className="text-3xl font-bold text-white">{t('watchlist.title')}</h1>
        <p className="text-slate-400 text-sm">{t('watchlist.browseAuctions')}</p>
      </div>

      {/* The cards are headed at level 3: this keeps the outline from skipping a level. */}
      <h2 className="sr-only">{t('nav.watchlist')}</h2>

      {combinedError && (
        <div role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl p-3">
          {combinedError}
        </div>
      )}

      {watchlistLoading ? (
        <div role="status" className="text-sm text-slate-300">{t('common.loading')}</div>
      ) : watchlistItems.length === 0 ? (
        <div className="text-sm text-slate-400 bg-slate-900/60 border border-white/5 rounded-xl p-4">
          {t('watchlist.empty')}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 min-w-0">
          {watchlistItems.map((auction, index) => {
            const id = idOf(auction);
            if (!id) return null;
            const busy = isPending(id);
            return (
              <div key={id} className="border-animated rounded-2xl">
                <AuctionCard
                  index={index}
                  auction={auction}
                  onClick={() => navigate(`/auctions/${id}`)}
                  action={(
                    <button
                      type="button"
                      aria-label={busy ? undefined : t('a11y.pages.actionOn', { action: t('common.remove'), target: carTitle(auction.carId, t) })}
                      className="min-h-tap sm:min-h-0 px-3 py-1 text-xs font-semibold rounded-full border border-white/50 bg-slate-900/80 text-white hover:bg-white hover:text-slate-900 transition disabled:opacity-60"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(auction);
                      }}
                      disabled={busy}
                    >
                      {busy ? t('common.loading') : t('common.remove')}
                    </button>
                  )}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
