import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';
import { formatMoney } from '../../utils/formatMoney';
import { formatDateTime } from '../../utils/formatTime';
import { AdminSection } from './AdminSections';

const FILTERS = ['disputed', 'open', 'all'];
const OUTCOMES = [
  { outcome: 'completed', tone: 'bg-emerald-700 text-white' },
  { outcome: 'buyer_fault', tone: 'bg-rose-600 text-white' },
  { outcome: 'seller_fault', tone: 'bg-orange-700 text-white' },
  { outcome: 'no_fault', tone: 'bg-slate-600 text-white' },
];
const STATE_TONE = {
  offered: 'text-amber-700 bg-amber-50 border-amber-200',
  pending: 'text-cyan-700 bg-cyan-50 border-cyan-200',
  disputed: 'text-red-700 bg-red-100 border-red-200',
  completed: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  cancelled: 'text-slate-600 bg-slate-100 border-slate-200',
  declined: 'text-slate-600 bg-slate-100 border-slate-200',
};

const Person = ({ label, person }) =>
  person ? (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-slate-600">{label}</div>
      <div className="font-semibold truncate">{person.name}</div>
      <div className="text-xs text-slate-600 truncate" dir="ltr">{person.email}{person.phone ? ` · ${person.phone}` : ''}</div>
    </div>
  ) : null;

/**
 * The administrators' view of deals (new server only): the ones a side reported, and
 * on request every open or past deal. A reported deal waits here for a decision: the
 * sale happened, one side is at fault (which charges that side and gives it a
 * strike), or nobody is. Loads by itself; renders nothing on the old server.
 */
export default function AdminDeals() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState('disputed');
  const [data, setData] = useState(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState({});
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await backend.adminDeals({ state: filter, limit: 50 }));
      setError('');
    } catch (err) {
      if (err?.response?.status === 404) setMissing(true);
      else setError(getErrorMessage(err, t('admin.deals.failedToLoad')));
    }
  }, [filter, t]);
  useEffect(() => { load(); }, [load]);

  const resolve = async (deal, outcome) => {
    setBusyId(deal.id);
    setError('');
    try {
      await backend.adminResolveDeal(deal.id, { outcome, note: notes[deal.id] || null });
      setNotes((prev) => ({ ...prev, [deal.id]: '' }));
      await load();
    } catch (err) {
      setError(getErrorMessage(err, t('admin.deals.failedToSave')));
    } finally {
      setBusyId(null);
    }
  };

  if (missing) return null;
  const items = data?.items || [];

  return (
    <AdminSection
      id="deals"
      title={`${t('admin.deals.title')}${data?.disputed ? ` (${data.disputed})` : ''}`}
      description={t('admin.deals.description')}
      action={<button type="button" onClick={load} className="min-h-tap sm:min-h-0 text-xs font-semibold text-indigo-600 flex-shrink-0">{t('common.refresh')}</button>}
    >
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`px-3 py-1 rounded-full text-xs font-semibold border ${filter === key ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            {t(`admin.deals.filter.${key}`)}
          </button>
        ))}
      </div>

      {error && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 px-3 py-2 rounded">{error}</div>}

      {!data ? (
        <div role="status" className="text-sm text-slate-600">{t('common.loading')}</div>
      ) : items.length === 0 ? (
        <div className="text-sm text-slate-600">{t('admin.deals.empty')}</div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {items.map((deal) => {
            const open = deal.state === 'disputed' || deal.state === 'pending';
            return (
              <li key={deal.id} className="py-3 space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATE_TONE[deal.state]}`}>
                    {t(`deals.state.${deal.state}`)}
                  </span>
                  <Link to={`/auctions/${deal.auction.id}`} className="font-semibold text-indigo-600 hover:underline">{deal.auction.title}</Link>
                  <span className="font-bold">{formatMoney(deal.price)}</span>
                  {deal.secondChance && <span className="text-xs text-slate-600">{t('admin.deals.secondChance')}</span>}
                  <span className="text-xs text-slate-600">
                    {deal.closedAt
                      ? formatDateTime(deal.closedAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
                      : t('deals.until', { until: formatDateTime(deal.deadlineAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) })}
                  </span>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <Person label={`${t('deals.buyerSide')}${deal.buyerConfirmed ? ` · ${t('deals.confirmed')}` : ''}`} person={deal.buyer} />
                  <Person label={`${t('deals.sellerSide')}${deal.sellerConfirmed ? ` · ${t('deals.confirmed')}` : ''}`} person={deal.seller} />
                </div>
                {deal.reported && (
                  <div className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-800 break-words">
                    <b>{t('admin.deals.reportedBy', { side: t(deal.reported.by === 'buyer' ? 'deals.buyerSide' : 'deals.sellerSide') })}</b>{' '}
                    {deal.reported.reason}
                  </div>
                )}
                {deal.outcome && (
                  <div className="text-xs text-slate-600">
                    {t(`deals.outcome.${deal.outcome}`)}{deal.resolutionNote ? ` — ${deal.resolutionNote}` : ''}
                  </div>
                )}
                {open && (
                  <div className="space-y-2">
                    <input
                      value={notes[deal.id] || ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [deal.id]: e.target.value }))}
                      maxLength={1000}
                      placeholder={t('admin.deals.notePlaceholder')}
                      aria-label={t('a11y.pages.actionOn', { action: t('admin.deals.notePlaceholder'), target: deal.auction.title })}
                      className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                    />
                    <div className="flex flex-wrap gap-2">
                      {OUTCOMES.map(({ outcome, tone }) => (
                        <button
                          key={outcome}
                          type="button"
                          disabled={busyId === deal.id}
                          onClick={() => resolve(deal, outcome)}
                          aria-label={t('a11y.pages.actionOn', { action: t(`admin.deals.outcome.${outcome}`), target: deal.auction.title })}
                          className={`min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-60 ${tone}`}
                        >
                          {t(`admin.deals.outcome.${outcome}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </AdminSection>
  );
}
