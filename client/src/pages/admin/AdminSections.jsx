import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import AdminStatusPill from '../../components/AdminStatusPill';
import { formatMoney } from '../../utils/formatMoney';
import { formatDateTime } from '../../utils/formatTime';
import { carTitle } from '../../utils/carTitle';
import { idOf } from '../../utils/ids';
import InlineConfirm from './InlineConfirm';

const TH = 'px-3 py-2 text-start';
// Row controls are a full touch target on a phone and keep their compact look from the sm breakpoint up.
const ROW_ACTION = 'min-h-tap sm:min-h-0 text-xs';
const ROW_SELECT = 'min-h-tap sm:min-h-0 border rounded px-2 py-1 text-xs';
// Every value the server can hold, so a row never shows a role or status it does not have.
const USER_ROLES = ['user', 'dealer', 'admin'];
const USER_STATUSES = ['ACTIVE', 'LIMITED', 'UNDER_REVIEW', 'SUSPENDED', 'BANNED'];

/**
 * Card wrapper for every dashboard section, with the anchor the sidebar scrolls to.
 */
export function AdminSection({ id, title, description, action, children, className = '' }) {
  return (
    <div id={id} className={`scroll-mt-24 surface-card rounded-2xl border border-slate-100 shadow-sm p-4 space-y-3 w-full ${className}`}>
      {(title || action) && (
        <div className="flex items-center justify-between">
          <div className="min-w-0 flex-1">
            {title && <h2 className="font-bold">{title}</h2>}
            {description && <div className="text-xs text-slate-600">{description}</div>}
          </div>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** Summary stat cards for the overview. */
export function OverviewCards({ cards }) {
  return (
    <div id="overview" className="scroll-mt-24 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 w-full">
      {cards.map((card) => (
        <div key={card.label} className="surface-card rounded-2xl border border-slate-100 shadow-sm p-4">
          <div className="text-slate-600 text-sm">{card.label}</div>
          <div className="text-2xl font-extrabold mt-1">{card.value}</div>
        </div>
      ))}
    </div>
  );
}

/** Health of the core services. */
export function ServerStatusCard({ serverStatus }) {
  const { t } = useTranslation();
  return (
    <AdminSection
      id="server-status"
      title={t('admin.serverStatus.title')}
      description={t('admin.serverStatus.description')}
      action={<AdminStatusPill value={serverStatus?.auctionsPaused ? 'paused' : 'online'} />}
    >
      <div className="grid md:grid-cols-2 gap-3">
        {(serverStatus?.services || []).map((svc) => (
          <div key={svc.key || svc.name} className="border border-slate-100 rounded-xl p-3 flex items-start justify-between">
            <div>
              <div className="font-semibold">{t(`admin.services.${svc.key}`, { defaultValue: svc.name })}</div>
              <div className="text-xs text-slate-600">{svc.detail}</div>
            </div>
            <AdminStatusPill value={svc.status} />
          </div>
        ))}
      </div>
    </AdminSection>
  );
}

/** User table with role/status selects and ban/delete actions. */
/** Why an auction is held, when it was not an administrator's own decision. */
const SUSPENSION_LABELS = {
  PENDING_REVIEW: 'admin.auctions.awaitingReview',
  RISK_HOLD: 'admin.auctions.riskHold',
};

/** What the suspend button of an auction row does: approve a new listing, resume, or suspend. */
const suspendLabel = (auction) =>
  !auction.isSuspended
    ? 'admin.auctions.suspend'
    : auction.suspensionReason === 'PENDING_REVIEW'
      ? 'admin.auctions.approve'
      : 'admin.auctions.resume';

export function AdminUsersTable({ users, onUpdate, onDelete, onSetLevel, owner = true, selfId }) {
  const { t } = useTranslation();
  const [confirmId, setConfirmId] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // A role or status picked in a row waits here until the administrator confirms it:
  // one slip of the mouse should not ban an account or hand out administrator rights.
  const [pendingChange, setPendingChange] = useState(null);
  const [changing, setChanging] = useState(false);
  const ask = (id, patch) => {
    setConfirmId(null);
    setPendingChange({ id, patch });
  };
  const applyChange = async () => {
    setChanging(true);
    try {
      await onUpdate(pendingChange.id, pendingChange.patch);
    } finally {
      setChanging(false);
      setPendingChange(null);
    }
  };

  // The request is the one the button always sent; only the question moved into the row.
  const remove = async (id) => {
    setDeleting(true);
    try {
      await onDelete(id);
    } finally {
      setDeleting(false);
      setConfirmId(null);
    }
  };

  return (
    <AdminSection id="users" title={t('admin.nav.users')} description={t('admin.users.description')}>
      <div className="overflow-x-auto w-full">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('a11y.pages.admin.users.caption')}</caption>
          <thead className="bg-slate-50 text-table-header">
            <tr>
              <th scope="col" className={TH}>{t('account.name')}</th>
              <th scope="col" className={TH}>{t('auth.email')}</th>
              <th scope="col" className={TH}>{t('admin.users.role')}</th>
              <th scope="col" className={TH}>{t('account.status')}</th>
              <th scope="col" className={TH}>{t('admin.users.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const status = u.status || 'ACTIVE';
              const isBanned = status === 'BANNED';
              const name = u.name || u.email;
              return (
                <React.Fragment key={u._id}>
                  <tr className="border-b last:border-0">
                    <td className="px-3 py-2 font-semibold">
                      {u.name}
                      {u.statusReason && <div className="text-[11px] font-normal text-slate-600">{u.statusReason}</div>}
                    </td>
                    <td className="px-3 py-2 text-table-muted">{u.email}</td>
                    <td className="px-3 py-2">
                      <select
                        value={u.role}
                        onChange={(e) => ask(u._id, { role: e.target.value })}
                        aria-label={t('a11y.pages.admin.users.roleOf', { name })}
                        className={ROW_SELECT}
                        // Who is an administrator or a dealer is decided by an owner.
                        disabled={!owner}
                      >
                        {USER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                      {u.role === 'admin' && (
                        owner && u._id !== selfId ? (
                          <select
                            value={u.adminLevel || 'owner'}
                            onChange={(e) => onSetLevel?.(u._id, e.target.value)}
                            aria-label={t('a11y.pages.admin.users.levelOf', { name })}
                            className={`${ROW_SELECT} mt-1`}
                          >
                            <option value="owner">{t('admin.users.levelOwner')}</option>
                            <option value="staff">{t('admin.users.levelStaff')}</option>
                          </select>
                        ) : (
                          <div className="mt-1 text-[11px] text-slate-600">
                            {t(u.adminLevel === 'staff' ? 'admin.users.levelStaff' : 'admin.users.levelOwner')}
                          </div>
                        )
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <select
                        value={status}
                        onChange={(e) => ask(u._id, { status: e.target.value })}
                        aria-label={t('a11y.pages.admin.users.statusOf', { name })}
                        className={ROW_SELECT}
                      >
                        {USER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-2 space-x-2 rtl:space-x-reverse">
                      <button
                        type="button"
                        onClick={() => ask(u._id, { status: isBanned ? 'ACTIVE' : 'BANNED' })}
                        aria-label={t(isBanned ? 'a11y.pages.admin.users.unban' : 'a11y.pages.admin.users.ban', { name })}
                        className={`${ROW_ACTION} font-semibold ${isBanned ? 'text-emerald-700' : 'text-red-600'}`}
                      >
                        {isBanned ? t('admin.users.unban') : t('admin.users.ban')}
                      </button>
                      {owner && (
                        <button
                          type="button"
                          onClick={() => {
                            setPendingChange(null);
                            setConfirmId(confirmId === u._id ? null : u._id);
                          }}
                          disabled={deleting}
                          aria-expanded={confirmId === u._id}
                          aria-label={t('a11y.pages.admin.users.delete', { name })}
                          className={`${ROW_ACTION} text-slate-600 disabled:opacity-60`}
                        >
                          {t('common.delete')}
                        </button>
                      )}
                    </td>
                  </tr>
                  {pendingChange?.id === u._id && (
                    <tr className="border-b last:border-0">
                      <td colSpan={5} className="px-3 py-2">
                        <InlineConfirm
                          title={t('a11y.pages.admin.users.changeTitle', {
                            name,
                            value: pendingChange.patch.role || pendingChange.patch.status,
                          })}
                          body={t(pendingChange.patch.role ? 'a11y.pages.admin.users.changeRoleBody' : 'a11y.pages.admin.users.changeStatusBody')}
                          confirmLabel={t('a11y.pages.admin.users.changeYes')}
                          busy={changing}
                          tone={pendingChange.patch.status === 'ACTIVE' ? 'neutral' : 'danger'}
                          onConfirm={applyChange}
                          onCancel={() => setPendingChange(null)}
                        />
                      </td>
                    </tr>
                  )}
                  {confirmId === u._id && (
                    <tr className="border-b last:border-0">
                      <td colSpan={5} className="px-3 py-2">
                        <InlineConfirm
                          title={t('a11y.pages.admin.users.deleteTitle', { name })}
                          body={t('a11y.pages.admin.users.deleteBody')}
                          confirmLabel={t('a11y.pages.admin.users.deleteYes')}
                          busy={deleting}
                          onConfirm={() => remove(u._id)}
                          onCancel={() => setConfirmId(null)}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </AdminSection>
  );
}

/** Auction table with suspend/resume and delete. */
export function AdminAuctionsTable({ auctions, liveCount, onSuspend, onDelete, owner = true }) {
  const { t, i18n } = useTranslation();
  const [confirmId, setConfirmId] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const actionOn = (action, target) => t('a11y.pages.actionOn', { action, target });

  const remove = async (id) => {
    setDeleting(true);
    try {
      await onDelete(id);
    } finally {
      setDeleting(false);
      setConfirmId(null);
    }
  };

  return (
    <AdminSection
      id="auctions"
      title={t('admin.nav.auctions')}
      description={t('admin.auctions.description')}
      action={<div className="text-xs text-slate-600 flex-shrink-0 ms-2">{liveCount} {t('nav.live')}</div>}
    >
      <div className="overflow-x-auto w-full">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('a11y.pages.admin.auctions.caption')}</caption>
          <thead className="bg-slate-50 text-table-header">
            <tr>
              <th scope="col" className={TH}>{t('admin.auctions.table.car')}</th>
              <th scope="col" className={TH}>{t('account.status')}</th>
              <th scope="col" className={TH}>{t('admin.auctions.table.price')}</th>
              <th scope="col" className={TH}>{t('admin.auctions.table.ends')}</th>
              <th scope="col" className={TH}>{t('admin.auctions.table.winner')}</th>
              <th scope="col" className={TH}>{t('admin.users.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {auctions.map((a) => {
              const title = carTitle({ make: a.carId?.make, model: a.carId?.model }, t);
              return (
                <React.Fragment key={a._id}>
                  <tr className="border-b last:border-0">
                    <td className="px-3 py-2 font-semibold">{title}</td>
                    <td className="px-3 py-2">
                      <AdminStatusPill value={a.isSuspended ? 'paused' : a.status} />
                      {a.isSuspended && (
                        <div className="text-[11px] text-amber-700">
                          {t(SUSPENSION_LABELS[a.suspensionReason] || 'admin.auctions.suspended')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-table-muted">{formatMoney(a.currentPrice || a.startPrice)}</td>
                    <td className="px-3 py-2 text-table-muted text-xs">{formatDateTime(a.endsAt, i18n.language)}</td>
                    <td className="px-3 py-2 text-table-muted text-xs">{idOf(a.winnerUserId) ? `#${idOf(a.winnerUserId).slice(-6)}` : '—'}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-2">
                        {/* A finished auction has nothing left to suspend. */}
                        {!['sold', 'ended', 'cancelled'].includes(a.status) && (
                          <button
                            type="button"
                            onClick={() => onSuspend(a._id, !a.isSuspended)}
                            aria-label={actionOn(t(suspendLabel(a)), title)}
                            className={`${ROW_ACTION} font-semibold ${a.suspensionReason === 'PENDING_REVIEW' ? 'text-emerald-700' : 'text-amber-700'}`}
                          >
                            {t(suspendLabel(a))}
                          </button>
                        )}
                        {owner && (
                          <button
                            type="button"
                            onClick={() => setConfirmId(confirmId === a._id ? null : a._id)}
                            disabled={deleting}
                            aria-expanded={confirmId === a._id}
                            aria-label={actionOn(t('admin.auctions.delete'), title)}
                            className={`${ROW_ACTION} font-semibold text-red-600 disabled:opacity-60`}
                          >
                            {t('admin.auctions.delete')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {confirmId === a._id && (
                    <tr className="border-b last:border-0">
                      <td colSpan={6} className="px-3 py-2">
                        <InlineConfirm
                          title={t('a11y.pages.admin.auctions.deleteTitle', { title })}
                          body={t('a11y.pages.admin.auctions.deleteBody')}
                          confirmLabel={t('a11y.pages.admin.auctions.deleteYes')}
                          busy={deleting}
                          onConfirm={() => remove(a._id)}
                          onCancel={() => setConfirmId(null)}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </AdminSection>
  );
}

/** Audit and outbound API logs side by side. */
export function AdminLogs({ auditLogs, apiLogs, formatTargetType }) {
  const { t, i18n } = useTranslation();
  return (
    <div id="logs" className="scroll-mt-24 grid grid-cols-1 lg:grid-cols-2 gap-4 w-full">
      <AdminSection title={t('admin.logs.audit.title')} description={t('admin.logs.audit.description')}>
        <div className="max-h-72 overflow-auto text-xs space-y-2" tabIndex={0} role="group" aria-label={t('admin.logs.audit.title')}>
          {auditLogs.map((log) => (
            <div key={log._id} className="border border-slate-100 rounded-lg p-2">
              <div className="font-semibold">{log.action}</div>
              <div className="text-slate-600">
                {t('admin.logs.audit.actor')}: <span className="font-medium">{log.actorId?.email || log.actorId?.name || t('tickets.unknown')}</span>
              </div>
              {log.targetType && (
                <div className="text-slate-600">
                  {t('admin.logs.audit.target')}: <span className="font-medium">{formatTargetType(log.targetType)}</span>
                </div>
              )}
              <div className="text-[11px] text-slate-600 mt-1">{formatDateTime(log.createdAt, i18n.language)}</div>
            </div>
          ))}
        </div>
      </AdminSection>
      <AdminSection title={t('admin.logs.api.title')} description={t('admin.logs.api.description')}>
        <div className="max-h-72 overflow-auto text-xs space-y-2" tabIndex={0} role="group" aria-label={t('admin.logs.api.title')}>
          {apiLogs.map((log) => (
            <div key={log._id} className="border border-slate-100 rounded-lg p-2">
              <div className="font-semibold">{log.service}</div>
              <div className="text-slate-600">{t('account.status')}: {log.status} | {t('admin.logs.api.code')}: {log.responseCode || '--'}</div>
              <div className="text-slate-600">{t('admin.status.error')}: {log.errorMessage || t('admin.reports.noMessage')}</div>
              <div className="text-[11px] text-slate-600">{formatDateTime(log.createdAt, i18n.language)}</div>
            </div>
          ))}
        </div>
      </AdminSection>
    </div>
  );
}

/** Global toggles (pause all, maintenance mode). */
export function AdminSettings({ config, setConfig, onSave }) {
  const { t } = useTranslation();
  const toggle = (key) => (e) => setConfig((prev) => ({ ...(prev || {}), [key]: e.target.checked }));
  return (
    <AdminSection
      id="settings"
      title={t('admin.settings.title')}
      description={t('admin.settings.description')}
      action={<AdminStatusPill value={config?.auctionsPaused ? 'paused' : 'running'} />}
    >
      <div className="grid md:grid-cols-2 gap-4">
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={Boolean(config?.auctionsPaused)} onChange={toggle('auctionsPaused')} />
          {t('admin.settings.pauseAllAuctions')}
        </label>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={Boolean(config?.maintenanceMode)} onChange={toggle('maintenanceMode')} />
          {t('admin.settings.maintenanceMode')}
        </label>
      </div>
      <button type="button" onClick={onSave} className="min-h-tap px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold w-fit">
        {t('admin.settings.saveConfig')}
      </button>
    </AdminSection>
  );
}

/** Report cards and the drill-down list under them. */
export function AdminReports({ auditLogs, apiLogs, liveCount, selectedReport, onSelect, details, onClear, onRefresh }) {
  const { t } = useTranslation();
  const card = (key, label, value, hint) => (
    <button
      type="button"
      onClick={() => onSelect(key)}
      aria-pressed={selectedReport === key}
      className={`border rounded-xl p-3 text-start transition hover:border-indigo-200 hover:shadow ${selectedReport === key ? 'border-indigo-300 shadow' : 'border-slate-100'}`}
    >
      <div className="text-slate-600 text-xs">{label}</div>
      <div className="text-xl font-bold">{value}</div>
      <div className="text-slate-600 text-xs">{hint}</div>
    </button>
  );
  return (
    <AdminSection id="reports" title={t('admin.reports.title')} description={t('admin.reports.description')}>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-sm w-full">
        {card('pending', t('admin.reports.pendingActions'), auditLogs.length, t('admin.reports.last200Events'))}
        {card('errors', t('admin.reports.apiErrors'), apiLogs.filter((l) => l.status === 'error').length, t('admin.reports.recentLookups'))}
        {card('live', t('admin.reports.liveAuctions'), liveCount, t('admin.reports.activeBidding'))}
      </div>
      {details && (
        <div className="mt-3 border border-indigo-100 rounded-xl p-4 bg-indigo-50/50">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-slate-900">{details.title}</h3>
            <button type="button" onClick={() => onSelect(null)} className="text-xs text-indigo-600 font-semibold hover:underline">
              {t('common.close')}
            </button>
          </div>
          <div className="flex items-center gap-2 mb-3 text-xs rtl:flex-row-reverse">
            <button type="button" onClick={onClear} className="px-3 py-1 rounded border border-indigo-200 text-indigo-700 font-semibold hover:bg-indigo-100">
              {t('admin.reports.clearView')}
            </button>
            <button type="button" onClick={onRefresh} className="px-3 py-1 rounded border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100">
              {t('common.refresh')}
            </button>
          </div>
          {details.items.length === 0 ? (
            <div className="text-sm text-slate-600">{details.empty}</div>
          ) : (
            <ul className="divide-y divide-slate-200 bg-white/60 rounded-lg border border-slate-200">
              {details.items.map((item) => (
                <li key={item.id} className="p-3">
                  <div className="font-semibold text-slate-900">{item.primary}</div>
                  {item.secondary && <div className="text-sm text-slate-600">{item.secondary}</div>}
                  {item.meta && <div className="text-[11px] text-slate-600 mt-1">{item.meta}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </AdminSection>
  );
}
