import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { useAuth } from '../../context/AuthContext';
import { getErrorMessage } from '../../utils/errorHandler';
import { formatMoney } from '../../utils/formatMoney';
import { formatDateTime } from '../../utils/formatTime';
import { carTitle } from '../../utils/carTitle';

const EMPTY_LISTS = { users: [], auctions: [], tickets: [], auditLogs: [], apiLogs: [] };

/**
 * Data and actions for the admin dashboard: loads every dataset in parallel, exposes
 * the moderation handlers (each one reloads and sets a flash or error), and derives
 * the overview cards and the report drill-downs.
 */
export default function useAdminDashboard() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [serverStatus, setServerStatus] = useState({ services: [] });
  const [lists, setLists] = useState(EMPTY_LISTS);
  const [config, setConfig] = useState(null);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedReport, setSelectedReport] = useState(null);
  const [clearedReports, setClearedReports] = useState({});

  const isAdmin = Boolean(user) && user.role === 'admin';
  // A staff administrator has the daily tools; the logs are the owners'.
  const isOwner = isAdmin && user.adminLevel !== 'staff';

  // Loads every dataset in parallel; admin lists arrive as { items, total }.
  const load = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [statsRes, usersRes, auctionsRes, ticketsRes, auditRes, apiRes, statusRes, configRes] = await Promise.all([
        backend.adminStats(),
        backend.adminUsers(),
        backend.adminAuctions(),
        backend.adminTickets(),
        isOwner ? backend.adminAuditLogs() : { items: [] },
        isOwner ? backend.adminApiLogs() : { items: [] },
        backend.adminServerStatus(),
        backend.adminConfig(),
      ]);
      setStats(statsRes);
      setLists({
        users: usersRes?.items || [],
        auctions: auctionsRes?.items || [],
        tickets: ticketsRes?.items || [],
        auditLogs: auditRes?.items || [],
        apiLogs: apiRes?.items || [],
      });
      setServerStatus(statusRes || { services: [] });
      setConfig(configRes);
      setError('');
      setFlash('');
      setClearedReports({});
    } catch (e) {
      setError(getErrorMessage(e, t('admin.errors.failedToLoad')));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isOwner, t]);

  useEffect(() => { load(); }, [load]);

  // Runs a moderation call, then reloads and shows the given flash. A deletion is
  // confirmed in its own table row before it gets here.
  const act = useCallback(async (call, flashKey, errorKey) => {
    try {
      await call();
      setError('');
      await load();
      setFlash(t(flashKey));
    } catch (e) {
      setError(getErrorMessage(e, t(errorKey)));
    }
  }, [load, t]);

  const actions = useMemo(() => ({
    updateUser: (id, payload) => act(() => backend.adminUpdateUser(id, payload), 'admin.flash.userUpdated', 'admin.errors.failedToUpdateUser'),
    setAdminLevel: (id, adminLevel) => act(() => backend.adminSetLevel(id, adminLevel), 'admin.flash.userUpdated', 'admin.errors.failedToUpdateUser'),
    deleteUser: (id) => act(() => backend.adminDeleteUser(id), 'admin.flash.userDeleted', 'admin.errors.failedToDeleteUser'),
    suspendAuction: (id, isSuspended) => act(
      () => backend.adminSuspendAuction(id, { isSuspended, reason: isSuspended ? t('admin.reasons.manualSuspension') : '' }),
      isSuspended ? 'admin.flash.auctionSuspended' : 'admin.flash.auctionResumed',
      'admin.errors.failedToUpdateAuction'
    ),
    deleteAuction: (id) => act(() => backend.deleteAuction(id), 'admin.flash.auctionDeleted', 'admin.errors.failedToDeleteAuction'),
    pauseAll: () => act(() => backend.adminPauseAll(), 'admin.flash.allAuctionsPaused', 'admin.errors.failedToPause'),
    resumeAll: () => act(() => backend.adminResumeAll(), 'admin.flash.auctionsResumed', 'admin.errors.failedToResume'),
    updateTicketStatus: (id, status) => act(() => backend.adminUpdateTicketStatus(id, { status }), 'admin.flash.ticketUpdated', 'admin.errors.failedToUpdateTicket'),
    saveConfig: () => config && act(
      () => backend.adminUpdateConfig({ auctionsPaused: config.auctionsPaused, maintenanceMode: config.maintenanceMode, settings: config.settings }),
      'admin.flash.configUpdated',
      'admin.errors.failedToUpdateConfig'
    ),
  }), [act, config, t]);

  const overviewCards = useMemo(() => ([
    { label: t('admin.stats.totalUsers'), value: stats?.totals?.users || 0 },
    { label: t('admin.stats.totalAuctions'), value: stats?.totals?.auctions || 0 },
    { label: t('admin.stats.liveAuctions'), value: stats?.liveAuctions || 0 },
    { label: t('admin.stats.newUsersToday'), value: stats?.newUsersToday || 0 },
  ]), [stats, t]);

  // Maps an audit-log target type to its localized label.
  const formatTargetType = useCallback((targetType) => {
    const map = {
      User: t('admin.logs.audit.targetTypes.user'),
      SystemConfig: t('admin.logs.audit.targetTypes.systemConfig'),
      Auction: t('admin.logs.audit.targetTypes.auction'),
      Car: t('admin.logs.audit.targetTypes.car'),
      Ticket: t('admin.logs.audit.targetTypes.ticket'),
      ServiceTicket: t('admin.logs.audit.targetTypes.ticket'),
      Category: t('admin.logs.audit.targetTypes.category'),
    };
    return map[targetType] || targetType || t('common.all');
  }, [t]);

  // Derives the detail list for the currently selected report card.
  const reportDetails = useMemo(() => {
    if (!selectedReport) return null;
    const cleared = (title) => ({ title, items: [], empty: t('admin.reports.clearedRefresh') });
    if (selectedReport === 'pending') {
      if (clearedReports.pending) return cleared(t('admin.reports.pendingCleared'));
      return {
        title: t('admin.reports.pendingTitle'),
        items: lists.auditLogs.slice(0, 20).map((log) => ({
          id: log._id,
          primary: log.action,
          secondary: log.targetType ? formatTargetType(log.targetType) : t('common.all'),
          meta: formatDateTime(log.createdAt, i18n.language),
        })),
        empty: t('admin.reports.noAdminActions'),
      };
    }
    if (selectedReport === 'errors') {
      if (clearedReports.errors) return cleared(t('admin.reports.errorsCleared'));
      const errored = lists.apiLogs.filter((l) => l.status === 'error' || l.responseCode >= 400);
      return {
        title: t('admin.reports.errorsTitle'),
        items: errored.slice(0, 20).map((log) => ({
          id: log._id,
          primary: `${log.service} — ${log.status || log.responseCode || t('admin.status.error')}`,
          secondary: log.errorMessage || t('admin.reports.noMessage'),
          meta: log.createdAt ? formatDateTime(log.createdAt, i18n.language) : '',
        })),
        empty: t('admin.reports.noApiErrors'),
      };
    }
    if (clearedReports.live) return cleared(t('admin.reports.liveCleared'));
    const liveAuctions = lists.auctions.filter((a) => a.status === 'live' && !a.isSuspended);
    return {
      title: t('admin.reports.liveTitle'),
      items: liveAuctions.slice(0, 20).map((a) => ({
        id: a._id,
        primary: carTitle({ make: a.carId?.make || t('admin.reports.car'), model: a.carId?.model }, t),
        secondary: `${t('admin.reports.endsAt')} ${formatDateTime(a.endsAt, i18n.language)}`,
        meta: `${t('admin.reports.current')} ${formatMoney(a.currentPrice || a.startPrice)}`,
      })),
      empty: t('admin.reports.noLiveAuctions'),
    };
  }, [clearedReports, formatTargetType, i18n.language, lists, selectedReport, t]);

  const clearSelectedReport = useCallback(() => {
    if (selectedReport) setClearedReports((prev) => ({ ...prev, [selectedReport]: true }));
  }, [selectedReport]);

  return {
    user,
    isAdmin,
    isOwner,
    stats,
    serverStatus,
    ...lists,
    config,
    setConfig,
    error,
    flash,
    loading,
    load,
    actions,
    overviewCards,
    formatTargetType,
    selectedReport,
    setSelectedReport,
    reportDetails,
    clearSelectedReport,
  };
}
