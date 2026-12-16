import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AuctionCard from '../components/AuctionCard';
import SectionTag from '../components/SectionTag';
import { backend } from '../services/backend';
import { formatMoney } from '../utils/formatMoney';
import { getErrorMessage } from '../utils/errorHandler';
import { idOf } from '../utils/ids';
import usePageTitle from '../hooks/usePageTitle';

const TABS = [
  { key: 'bids', label: 'activity.tabBids', empty: 'activity.emptyBids', load: (p) => backend.myBids(p) },
  { key: 'purchases', label: 'activity.tabPurchases', empty: 'activity.emptyPurchases', load: (p) => backend.myPurchases(p) },
  { key: 'sales', label: 'activity.tabSales', empty: 'activity.emptySales', load: (p) => backend.mySales(p) },
];

const STANDING_STYLE = {
  leading: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  won: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  outbid: 'bg-red-500/20 text-red-200 border-red-400/40',
  lost: 'bg-slate-500/20 text-slate-200 border-slate-400/40',
  closed: 'bg-slate-500/20 text-slate-200 border-slate-400/40',
};

/**
 * My activity page (route: /my-activity, protected). Three read-only tabs: the
 * auctions the user bid on (with their highest bid and standing), the auctions
 * they won, and the auctions they sell. The tab lives in `?tab=` so links from
 * the notification bell open the right one.
 */
export default function MyActivity() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = TABS.find((x) => x.key === searchParams.get('tab')) || TABS[0];
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  usePageTitle(t('nav.myActivity'));

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    tab.load({ limit: 50 })
      .then((res) => { if (!cancelled) setItems(res?.items || []); })
      .catch((err) => { if (!cancelled) { setItems([]); setError(getErrorMessage(err, t('account.somethingWentWrong'))); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tab, t]);

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-7xl mx-auto space-y-8">
      <div className="space-y-2">
        <SectionTag label={t('nav.myActivity')} />
        <h1 className="text-3xl font-bold text-white">{t('activity.title')}</h1>
        <p className="text-slate-400 text-sm">{t('activity.subtitle')}</p>
        <Link to="/deals" className="inline-block text-sm font-semibold text-cyan-300 hover:underline">{t('deals.allDeals')}</Link>
      </div>

      <div role="group" aria-label={t('activity.title')} className="flex flex-wrap gap-2">
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            aria-pressed={x.key === tab.key}
            onClick={() => setSearchParams({ tab: x.key })}
            className={`px-4 py-2 rounded-full text-sm font-semibold border transition ${
              x.key === tab.key ? 'bg-white text-slate-900 border-white' : 'text-slate-200 border-white/20 hover:bg-white/10'
            }`}
          >
            {t(x.label)}
          </button>
        ))}
      </div>

      {/* The cards are headed at level 3: the open tab is the level between them and the page title. */}
      <h2 className="sr-only">{t(tab.label)}</h2>

      {error && (
        <div role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl p-3">{error}</div>
      )}

      {loading ? (
        <div role="status" className="text-sm text-slate-300">{t('common.loading')}</div>
      ) : items.length === 0 ? (
        <div className="text-sm text-slate-400 bg-slate-900/60 border border-white/5 rounded-xl p-4">{t(tab.empty)}</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 min-w-0">
          {items.map((auction, index) => {
            const id = idOf(auction);
            if (!id) return null;
            return (
              <div key={id} className="border-animated rounded-2xl">
                <AuctionCard
                  index={index}
                  auction={auction}
                  onClick={() => navigate(`/auctions/${id}`)}
                  action={auction.deal ? (
                    <Link
                      to={`/deals/${auction.deal.id}`}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/15 text-emerald-100 text-xs font-semibold"
                    >
                      {t('deals.openRoom')}
                      <span className="font-normal text-emerald-200/80">· {t(`deals.state.${auction.deal.state}`)}</span>
                    </Link>
                  ) : auction.standing && (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className={`px-2.5 py-1 rounded-full border font-semibold ${STANDING_STYLE[auction.standing]}`}>
                        {t(`activity.standing.${auction.standing}`)}
                      </span>
                      <span className="text-slate-300">
                        {t('activity.myHighest')}: <b className="text-white">{formatMoney(auction.myHighest)}</b>
                        {' · '}
                        {t('activity.myBidsCount', { count: auction.myBids })}
                      </span>
                    </div>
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
