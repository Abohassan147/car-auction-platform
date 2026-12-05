import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import SectionTag from '../components/SectionTag';
import { useRealtimeEvent } from '../hooks/useRealtime';
import { backend } from '../services/backend';
import { formatMoney } from '../utils/formatMoney';
import { formatDateTime } from '../utils/formatTime';
import { getErrorMessage } from '../utils/errorHandler';
import { DEAL_STATE_TONE } from './DealRoom';
import usePageTitle from '../hooks/usePageTitle';

/**
 * My deals (route: /deals, protected; new server only). Every sale the user is part
 * of, as buyer or seller, newest first, with a link into its deal room. Offers made
 * to the user after a winner backed out are listed here too.
 */
export default function Deals() {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  usePageTitle(t('deals.title'));

  const load = useCallback(async () => {
    try {
      const res = await backend.myDeals({ limit: 50 });
      setItems(res?.items || []);
      setError('');
    } catch (err) {
      setItems([]);
      setError(getErrorMessage(err, t('deals.failedToLoad')));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);
  useRealtimeEvent('me:deal', load);

  const open = (deal) => ['offered', 'pending', 'disputed'].includes(deal.state);

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-4xl mx-auto space-y-6">
      <div className="space-y-2">
        <SectionTag label={t('nav.deals')} />
        <h1 className="text-3xl font-bold text-white">{t('deals.title')}</h1>
        <p className="text-slate-400 text-sm">{t('deals.subtitle')}</p>
      </div>

      {error && <div role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl p-3">{error}</div>}

      {items === null ? (
        <div role="status" className="text-sm text-slate-300">{t('common.loading')}</div>
      ) : items.length === 0 ? (
        <div className="text-sm text-slate-400 bg-slate-900/60 border border-white/5 rounded-xl p-4">{t('deals.empty')}</div>
      ) : (
        <ul className="space-y-3">
          {items.map((deal) => (
            <li key={deal.id}>
              <Link
                to={`/deals/${deal.id}`}
                className="flex items-center gap-4 rounded-2xl border border-white/10 bg-slate-900/70 p-3 sm:p-4 hover:border-cyan-400/40 transition min-w-0"
              >
                {deal.auction.image && (
                  <img src={deal.auction.image} alt="" className="h-16 w-24 rounded-xl object-cover shrink-0 hidden sm:block" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-white break-words">{deal.auction.title}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {t(deal.role === 'buyer' ? 'deals.youAreBuyer' : 'deals.youAreSeller')}
                    {open(deal) && ` · ${t('deals.until', { until: formatDateTime(deal.deadlineAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) })}`}
                  </div>
                </div>
                <div className="text-end shrink-0">
                  <div className="font-bold text-cyan-200">{formatMoney(deal.price)}</div>
                  <span className={`inline-block mt-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${DEAL_STATE_TONE[deal.state]}`}>
                    {t(`deals.state.${deal.state}`)}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
