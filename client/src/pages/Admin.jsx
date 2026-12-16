import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import TicketTable from '../components/TicketTable';
import { getTicketStatusOptions } from '../utils/ticketUtils';
import usePageTitle from '../hooks/usePageTitle';
import { useAuth } from '../context/AuthContext';
import TwoFactorSetupNotice from './TwoFactorSetupNotice';
import useAdminDashboard from './admin/useAdminDashboard';
import AdminRisk from './admin/AdminRisk';
import AdminDeals from './admin/AdminDeals';
import AdminVerification from './admin/AdminVerification';
import AdminMoney from './admin/AdminMoney';
import {
  AdminAuctionsTable,
  AdminLogs,
  AdminReports,
  AdminSection,
  AdminSettings,
  AdminUsersTable,
  OverviewCards,
  ServerStatusCard,
} from './admin/AdminSections';

/**
 * Admin dashboard page (route: /admin, admin-only; the route guard handles the
 * role). A control center for admins: overview stats, user management, support
 * tickets, auction moderation, audit/API logs, system settings, and reports. The
 * data and handlers live in useAdminDashboard; each section is its own component.
 * The risk review (AdminRisk) loads by itself and exists only on the new server.
 *
 * An administrator who has not turned on two-step sign-in yet is an ordinary user to
 * the server, which would refuse every request of the dashboard (403
 * TWO_FACTOR_REQUIRED). For them none of it is mounted, so nothing is requested, and a
 * notice points to the account page. When the signed-in user is read again after they
 * turn it on, the dashboard mounts and loads without a reload.
 */
/** Sections only an administrator with full access sees: they read or change what staff may not. */
const OWNER_SECTIONS = ['money', 'logs', 'settings', 'reports'];

export default function Admin() {
  const { user } = useAuth();
  if (user?.role === 'admin' && user.twoFactorRequired) return <TwoFactorSetupNotice />;
  return <AdminDashboard />;
}

/** The dashboard itself; mounted only for an administrator the server accepts as one. */
function AdminDashboard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dash = useAdminDashboard();
  const [activeSection, setActiveSection] = useState('overview');
  const ticketStatusOptions = useMemo(() => getTicketStatusOptions(t), [t]);
  usePageTitle(t('admin.title'));

  const navItems = useMemo(() => [
    { id: 'overview', label: t('admin.nav.overview') },
    { id: 'users', label: t('admin.nav.users') },
    { id: 'risk', label: t('admin.nav.risk') },
    { id: 'deals', label: t('admin.nav.deals') },
    { id: 'verification', label: t('admin.nav.verification') },
    { id: 'money', label: t('admin.nav.money') },
    { id: 'tickets', label: t('admin.ticketsNav') },
    { id: 'auctions', label: t('admin.nav.auctions') },
    { id: 'logs', label: t('admin.nav.logs') },
    { id: 'settings', label: t('admin.nav.settings') },
    { id: 'reports', label: t('admin.nav.reports') },
  ].filter((item) => dash.isOwner || !OWNER_SECTIONS.includes(item.id)), [t, dash.isOwner]);

  useEffect(() => {
    if (!navItems.some((item) => item.id === activeSection)) setActiveSection(navItems[0].id);
  }, [activeSection, navItems]);

  // Activates a dashboard section and smooth-scrolls to its anchor.
  const handleNav = (id) => {
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!dash.user) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="surface-card rounded-2xl shadow p-6 text-center space-y-2">
          <h1 className="text-xl font-bold">{t('admin.title')}</h1>
          <div className="text-gray-600">{t('admin.loginRequired')}</div>
        </div>
      </div>
    );
  }

  const liveCount = dash.stats?.liveAuctions || 0;
  const paused = Boolean(dash.serverStatus?.auctionsPaused);

  return (
    <section className="w-full max-w-full min-w-0 min-h-screen bg-slate-50 text-slate-900 overflow-x-hidden">
      <div className="w-full max-w-full min-w-0 lg:max-w-7xl mx-auto py-8 px-4 md:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-[240px,1fr] gap-4 sm:gap-6">
        <aside className="surface-card rounded-2xl shadow-sm border border-slate-100 p-4 h-fit sticky top-4 w-full lg:w-auto">
          <div className="text-lg font-bold mb-2">{t('admin.control')}</div>
          <div className="text-xs text-slate-600 mb-4">{t('admin.role')}: {dash.user.role}{dash.isOwner ? '' : ` (${t('admin.users.levelStaff')})`}</div>
          <nav aria-label={t('a11y.pages.admin.sectionsNav')} className="space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                aria-current={activeSection === item.id ? 'location' : undefined}
                className={`w-full min-h-tap lg:min-h-0 text-start px-3 py-2 rounded-lg text-sm font-semibold transition ${
                  activeSection === item.id ? 'bg-indigo-600 text-white' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="mt-4 text-xs text-slate-600">{t('admin.description.full')}</div>
        </aside>

        <div className="space-y-6 w-full min-w-0">
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-3xl p-6 bg-gradient-to-r from-indigo-600 via-blue-600 to-cyan-700 text-white shadow-lg w-full">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="text-sm uppercase tracking-wide">{t('admin.commandCenter')}</div>
                <h1 className="text-xl md:text-2xl font-extrabold truncate">{t('admin.marketplaceTitle')}</h1>
                <div className="text-sm">{t('admin.commandCenterDesc')}</div>
              </div>
              <div className="flex gap-2 flex-shrink-0">
                <button type="button" onClick={dash.load} className="min-h-tap px-4 py-2 rounded-xl border border-white/60 text-white font-semibold hover:bg-white/10">
                  {t('common.refresh')}
                </button>
                {dash.isOwner && <button type="button" onClick={paused ? dash.actions.resumeAll : dash.actions.pauseAll} className="min-h-tap px-4 py-2 rounded-xl bg-white text-indigo-700 font-semibold shadow">
                  {paused ? t('admin.actions.resumeAuctions') : t('admin.actions.pauseAllAuctions')}
                </button>}
              </div>
            </div>
          </motion.div>

          {dash.error && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 px-3 py-2 rounded">{dash.error}</div>}
          {dash.flash && <div role="status" className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 px-3 py-2 rounded">{dash.flash}</div>}
          {dash.loading && <div role="status" className="text-sm text-slate-600">{t('common.loading')}</div>}

          <OverviewCards cards={dash.overviewCards} />
          <ServerStatusCard serverStatus={dash.serverStatus} />
          <AdminUsersTable
            users={dash.users}
            onUpdate={dash.actions.updateUser}
            onDelete={dash.actions.deleteUser}
            onSetLevel={dash.actions.setAdminLevel}
            owner={dash.isOwner}
            selfId={dash.user.id}
          />
          <AdminRisk />
          <AdminDeals />
          <AdminVerification canChangeSettings={dash.isOwner} />
          {dash.isOwner && <AdminMoney />}

          <AdminSection
            id="tickets"
            title={t('admin.ticketsNav')}
            description={t('admin.ticketsPanel.description')}
            action={<button type="button" onClick={dash.load} className="min-h-tap sm:min-h-0 text-xs font-semibold text-indigo-600 flex-shrink-0">{t('common.refresh')}</button>}
          >
            <TicketTable
              admin
              tickets={dash.tickets}
              statusOptions={ticketStatusOptions}
              onStatusChange={dash.actions.updateTicketStatus}
              onOpen={(ticket) => navigate(`/admin/tickets/${ticket._id}`)}
              onViewAuction={(id) => navigate(`/auctions/${id}`)}
              emptyText={t('admin.noTickets')}
            />
          </AdminSection>

          <AdminAuctionsTable
            auctions={dash.auctions}
            liveCount={liveCount}
            onSuspend={dash.actions.suspendAuction}
            onDelete={dash.actions.deleteAuction}
            owner={dash.isOwner}
          />
          {dash.isOwner && <AdminLogs auditLogs={dash.auditLogs} apiLogs={dash.apiLogs} formatTargetType={dash.formatTargetType} />}
          {dash.isOwner && <AdminSettings config={dash.config} setConfig={dash.setConfig} onSave={dash.actions.saveConfig} />}
          {dash.isOwner && (
            <AdminReports
              auditLogs={dash.auditLogs}
              apiLogs={dash.apiLogs}
              liveCount={liveCount}
              selectedReport={dash.selectedReport}
              onSelect={dash.setSelectedReport}
              details={dash.reportDetails}
              onClear={dash.clearSelectedReport}
              onRefresh={dash.load}
            />
          )}
        </div>
      </div>
    </section>
  );
}
