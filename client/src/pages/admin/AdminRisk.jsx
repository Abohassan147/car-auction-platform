import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';
import { formatDateTime } from '../../utils/formatTime';
import Modal from '../../components/Modal';
import { AdminSection } from './AdminSections';
import InlineConfirm from './InlineConfirm';

const TH = 'px-3 py-2 text-start';
const FILTERS = ['OPEN', 'CONFIRMED', 'DISMISSED', 'ALL'];
const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const SEVERITY_TONE = {
  CRITICAL: 'text-red-700 bg-red-100 border-red-200',
  HIGH: 'text-orange-700 bg-orange-50 border-orange-200',
  MEDIUM: 'text-amber-700 bg-amber-50 border-amber-200',
  LOW: 'text-slate-600 bg-slate-100 border-slate-200',
};
const STATUS_TONE = {
  ACTIVE: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  LIMITED: 'text-amber-700 bg-amber-50 border-amber-200',
  UNDER_REVIEW: 'text-orange-700 bg-orange-50 border-orange-200',
  SUSPENDED: 'text-rose-700 bg-rose-50 border-rose-200',
  BANNED: 'text-red-700 bg-red-100 border-red-200',
};
const USER_ACTIONS = [
  { action: 'MARK_SAFE', tone: 'bg-emerald-700 text-white' },
  { action: 'LIMIT', tone: 'bg-amber-700 text-white' },
  { action: 'UNDER_REVIEW', tone: 'bg-orange-700 text-white' },
  { action: 'SUSPEND', tone: 'bg-rose-600 text-white' },
  { action: 'BAN', tone: 'bg-red-700 text-white' },
];
/** The decisions that take something away from an account: their question is drawn as a warning. */
const DANGER_ACTIONS = ['SUSPEND', 'BAN'];
const SMALL_ACTION = 'min-h-tap sm:min-h-0 font-semibold disabled:opacity-60';

const Tag = ({ tone, children }) => (
  <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{children}</span>
);

/**
 * What a signal's numbers mean, in words.
 * @param {object} signal
 * @param {Function} t
 * @returns {string}
 */
function explain(signal, t) {
  const details = signal.details || {};
  const shared = (details.shared || []).map((kind) => t(`admin.risk.shared.${kind}`)).join(' + ');
  return t(`admin.risk.explain.${signal.type}`, {
    ...details,
    shared,
    percent: Math.round((details.share || 0) * 100),
    defaultValue: '',
  });
}

/**
 * One account in a signal: name, status and score. Clicking opens the closer look.
 */
function AccountChip({ account, onOpen }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onOpen(account.id)}
      className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 text-start"
    >
      <span className="min-w-0">
        <span className="block font-semibold truncate max-w-[180px]">
          {account.name}
          {account.isSeller && <span className="ms-1 font-normal text-indigo-600">({t('admin.risk.seller')})</span>}
        </span>
        <span className="block text-slate-600 truncate max-w-[180px]">{account.email}</span>
      </span>
      <Tag tone={STATUS_TONE[account.status] || STATUS_TONE.ACTIVE}>{t(`admin.risk.status.${account.status}`)}</Tag>
      <span className="text-slate-600">{account.riskScore}</span>
    </button>
  );
}

/**
 * A closer look at one account: who it is, what it did, which other accounts share
 * its device or address, the signals about it, and the decisions an admin can take.
 */
function AccountReview({ data, onClose, onAction, busy, ask, error }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const { user, activity, linked, signals, traces } = data;
  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      bare
      labelledBy={titleId}
      className="bg-white text-slate-900 rounded-2xl shadow-xl max-h-[90vh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={titleId} className="text-lg font-bold truncate">{user.name}</h3>
          <div className="text-xs text-slate-600 truncate">{user.email}{user.phone ? ` · ${user.phone}` : ''}</div>
        </div>
        <button type="button" onClick={onClose} className="min-h-tap sm:min-h-0 text-sm font-semibold text-slate-600 hover:text-slate-800">
          {t('common.close')}
        </button>
      </div>

      <div className="grid sm:grid-cols-2 gap-3 text-sm">
        <div className="rounded-xl border border-slate-100 p-3 space-y-1">
          <div className="flex items-center gap-2">
            <Tag tone={STATUS_TONE[user.status] || STATUS_TONE.ACTIVE}>{t(`admin.risk.status.${user.status}`)}</Tag>
            <span>{t('admin.risk.score')}: <b>{user.riskScore}</b></span>
          </div>
          {user.statusReason && (
            <div className="text-xs text-slate-600">
              {user.statusReason === 'RISK_ENGINE' ? t('admin.risk.byEngine') : user.statusReason}
            </div>
          )}
          <div className="text-xs text-slate-600">{t('admin.risk.memberSince')}: {formatDateTime(user.createdAt, i18n.language)}</div>
        </div>
        <div className="rounded-xl border border-slate-100 p-3 text-xs text-slate-600 space-y-1">
          <div>{t('admin.risk.activity.bids', { bids: activity.bids, auctions: activity.auctionsBidOn })}</div>
          <div>{t('admin.risk.activity.won', { count: activity.auctionsWon })}</div>
          <div>{t('admin.risk.activity.listed', { count: activity.auctionsListed })}</div>
          {data.strikes?.length > 0 && (
            <div className="font-semibold text-rose-700">{t('admin.risk.strikes', { count: data.strikes.length })}</div>
          )}
        </div>
      </div>

      <div>
        <h4 className="font-semibold text-sm mb-1">{t('admin.risk.linkedAccounts')}</h4>
        {linked.length === 0 ? (
          <div className="text-xs text-slate-600">{t('admin.risk.noLinked')}</div>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {linked.map((link) => (
              <li key={`${link.user.id}-${link.kind}-${link.value}`} className="py-1.5 flex flex-wrap items-center gap-2">
                <Tag tone={link.kind === 'device' ? SEVERITY_TONE.CRITICAL : SEVERITY_TONE.MEDIUM}>{t(`admin.risk.shared.${link.kind}`)}</Tag>
                <span className="font-semibold">{link.user.name}</span>
                <span className="text-slate-600">{link.user.email}</span>
                <Tag tone={STATUS_TONE[link.user.status] || STATUS_TONE.ACTIVE}>{t(`admin.risk.status.${link.user.status}`)}</Tag>
                <span className="text-slate-600 break-all" dir="ltr">{link.value}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className="font-semibold text-sm mb-1">{t('admin.risk.signalsAbout')}</h4>
        {signals.length === 0 ? (
          <div className="text-xs text-slate-600">{t('admin.risk.empty')}</div>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {signals.map((signal) => (
              <li key={signal.id} className="py-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone={SEVERITY_TONE[signal.severity]}>{t(`admin.risk.severity.${signal.severity}`)}</Tag>
                  <span className="font-semibold">{t(`admin.risk.types.${signal.type}`)}</span>
                  <span className="text-slate-600">{t(`admin.risk.signalStatus.${signal.status}`)}</span>
                  {signal.auction && (
                    <Link to={`/auctions/${signal.auction.id}`} className="text-indigo-600 hover:underline">{signal.auction.title}</Link>
                  )}
                </div>
                <div className="text-slate-600">{explain(signal, t)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className="font-semibold text-sm mb-1">{t('admin.risk.seenFrom')}</h4>
        {traces.length === 0 ? (
          <div className="text-xs text-slate-600">{t('admin.risk.noTraces')}</div>
        ) : (
          <ul className="text-xs text-slate-600 space-y-0.5">
            {traces.map((trace) => (
              <li key={`${trace.kind}-${trace.value}`}>
                {t(`admin.risk.trace.${trace.kind}`)}: <span dir="ltr" className="break-all">{trace.value}</span>
                <span className="text-slate-600"> · {formatDateTime(trace.lastSeenAt, i18n.language)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {user.role !== 'admin' && (
        <div className="pt-2 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap gap-2">
            {USER_ACTIONS.map(({ action, tone }) => (
              <button
                key={action}
                type="button"
                disabled={busy}
                onClick={() => onAction(user, action)}
                className={`min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-60 ${tone}`}
              >
                {t(`admin.risk.actions.${action}`)}
              </button>
            ))}
          </div>
          {ask}
          {error && <div role="alert" className="text-sm text-red-700">{error}</div>}
        </div>
      )}
    </Modal>
  );
}

/**
 * The risk queue on the admin dashboard: what the risk engine noticed (a bidder on the
 * seller's device, two bidders on one device, a suspicious bidding pattern), waiting
 * for an administrator to confirm or dismiss it, and a closer look at any account
 * involved. Loads on its own, apart from the rest of the dashboard.
 */
export default function AdminRisk() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState('OPEN');
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState({});
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(null);
  // The decision waiting for its optional note: { id, key, title, confirmLabel, danger, call, reviewedUserId } | null
  const [pending, setPending] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await backend.adminFraudSignals({ status: filter, limit: 50 });
      setItems(res?.items || []);
      setOpen(res?.open || {});
      setTotal(res?.total || 0);
      setError('');
      setUnavailable(false);
    } catch (e) {
      // The old server has no risk engine.
      if (e?.response?.status === 404) setUnavailable(true);
      else setError(getErrorMessage(e, t('admin.risk.failedToLoad')));
    }
  }, [filter, t]);

  useEffect(() => { load(); }, [load]);

  const openReview = useCallback(async (userId) => {
    try {
      setReview(await backend.adminFraudUser(userId));
      setError('');
    } catch (e) {
      setError(getErrorMessage(e, t('admin.risk.failedToLoad')));
    }
  }, [t]);

  // Runs the decision that is waiting, with its optional note, and refreshes what is on screen.
  const decide = async (note) => {
    if (!pending) return;
    const { call, reviewedUserId } = pending;
    setBusy(true);
    try {
      await call(note.trim() || undefined);
      await load();
      if (reviewedUserId) setReview(await backend.adminFraudUser(reviewedUserId));
      setError('');
      setPending(null);
    } catch (e) {
      setError(getErrorMessage(e, t('admin.risk.failedToSave')));
    } finally {
      setBusy(false);
    }
  };

  const actionOn = (action, target) => t('a11y.pages.actionOn', { action, target });
  /** What a signal is and whom it is about, to tell one row's buttons from the next row's. */
  const signalName = (signal) =>
    [t(`admin.risk.types.${signal.type}`), ...signal.users.map((account) => account.name)].join(', ');

  // A decision is not sent at once: its row (or the closer look) first asks for an optional note.
  const resolve = (signal, decision, label) =>
    setPending({
      id: `signal:${signal.id}:${decision}`,
      key: `signal:${signal.id}`,
      title: actionOn(label, signalName(signal)),
      confirmLabel: label,
      danger: decision === 'CONFIRMED',
      call: (note) => backend.adminResolveFraudSignal(signal.id, { decision, note }),
      reviewedUserId: review?.user?.id,
    });
  const act = (user, action) =>
    setPending({
      id: `user:${user.id}:${action}`,
      key: `user:${user.id}`,
      title: actionOn(t(`admin.risk.actions.${action}`), user.name),
      confirmLabel: t(`admin.risk.actions.${action}`),
      danger: DANGER_ACTIONS.includes(action),
      call: (note) => backend.adminSetFraudUserStatus(user.id, { action, note }),
      reviewedUserId: user.id,
    });

  if (unavailable) return null;

  const ask = pending && (
    <InlineConfirm
      key={pending.id}
      title={pending.title}
      confirmLabel={pending.confirmLabel}
      tone={pending.danger ? 'danger' : 'neutral'}
      noteLabel={t('admin.risk.notePrompt')}
      busy={busy}
      onConfirm={decide}
      onCancel={() => setPending(null)}
    />
  );

  return (
    <AdminSection
      id="risk"
      title={t('admin.risk.title')}
      description={t('admin.risk.description')}
      action={<button type="button" onClick={load} className="min-h-tap sm:min-h-0 text-xs font-semibold text-indigo-600 flex-shrink-0">{t('common.refresh')}</button>}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {SEVERITY_ORDER.filter((severity) => open[severity]).map((severity) => (
          <Tag key={severity} tone={SEVERITY_TONE[severity]}>{t(`admin.risk.severity.${severity}`)}: {open[severity]}</Tag>
        ))}
        <span className="flex-1" />
        {FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
            className={`px-2.5 py-1 rounded-lg font-semibold ${filter === value ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            {t(`admin.risk.filter.${value}`)}
          </button>
        ))}
      </div>

      {/* While the closer look is open it shows the failure itself. */}
      {error && !review && <div role="alert" className="text-sm text-red-700">{error}</div>}

      {items.length === 0 ? (
        <div className="text-sm text-slate-600 py-4 text-center">{t('admin.risk.empty')}</div>
      ) : (
        <div className="overflow-x-auto w-full">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('a11y.pages.admin.risk.caption')}</caption>
            <thead className="bg-slate-50 text-table-header">
              <tr>
                <th scope="col" className={TH}>{t('admin.risk.columns.signal')}</th>
                <th scope="col" className={TH}>{t('admin.risk.columns.accounts')}</th>
                <th scope="col" className={TH}>{t('admin.risk.columns.auction')}</th>
                <th scope="col" className={TH}>{t('admin.risk.columns.decision')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((signal) => {
                const name = signalName(signal);
                return (
                  <React.Fragment key={signal.id}>
                    <tr className="border-b last:border-0 align-top">
                      <td className="px-3 py-2 min-w-[220px] max-w-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Tag tone={SEVERITY_TONE[signal.severity]}>{t(`admin.risk.severity.${signal.severity}`)}</Tag>
                          <span className="font-semibold">{t(`admin.risk.types.${signal.type}`)}</span>
                        </div>
                        <div className="text-xs text-slate-600 mt-1">{explain(signal, t)}</div>
                        <div className="text-[11px] text-slate-600 mt-1">{formatDateTime(signal.createdAt, i18n.language)}</div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-col gap-1">
                          {signal.users.map((account) => <AccountChip key={account.id} account={account} onOpen={openReview} />)}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {signal.auction ? (
                          <Link to={`/auctions/${signal.auction.id}`} className="text-indigo-600 hover:underline">{signal.auction.title}</Link>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {signal.status === 'OPEN' ? (
                          <div className="flex flex-col gap-1 items-start">
                            <button type="button" disabled={busy} onClick={() => resolve(signal, 'CONFIRMED', t('admin.risk.confirm'))} aria-label={actionOn(t('admin.risk.confirm'), name)} className={`${SMALL_ACTION} text-red-600`}>
                              {t('admin.risk.confirm')}
                            </button>
                            <button type="button" disabled={busy} onClick={() => resolve(signal, 'DISMISSED', t('admin.risk.dismiss'))} aria-label={actionOn(t('admin.risk.dismiss'), name)} className={`${SMALL_ACTION} text-slate-600`}>
                              {t('admin.risk.dismiss')}
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <div className="font-semibold">{t(`admin.risk.signalStatus.${signal.status}`)}</div>
                            {signal.resolutionNote && <div className="text-slate-600 whitespace-normal max-w-[180px]">{signal.resolutionNote}</div>}
                            <button type="button" disabled={busy} onClick={() => resolve(signal, 'OPEN', t('admin.risk.reopen'))} aria-label={actionOn(t('admin.risk.reopen'), name)} className={`${SMALL_ACTION} text-indigo-600`}>
                              {t('admin.risk.reopen')}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                    {pending?.key === `signal:${signal.id}` && (
                      <tr className="border-b last:border-0">
                        <td colSpan={4} className="px-3 py-2">{ask}</td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          {total > items.length && <div className="text-xs text-slate-600 pt-2">{t('admin.risk.showing', { shown: items.length, total })}</div>}
        </div>
      )}

      {review && (
        <AccountReview
          data={review}
          busy={busy}
          onClose={() => {
            setReview(null);
            setPending(null);
          }}
          onAction={act}
          ask={pending?.key === `user:${review.user.id}` ? ask : null}
          error={error}
        />
      )}
    </AdminSection>
  );
}
