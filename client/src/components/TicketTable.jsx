import React from 'react';
import { useTranslation } from 'react-i18next';
import TicketStatusBadge from './TicketStatusBadge';
import { formatTicketType } from '../utils/ticketUtils';
import { formatDateTime } from '../utils/formatTime';

const TH = 'px-3 py-2 text-start';

/**
 * The support-ticket table used by the account page (own tickets) and the admin
 * dashboard (all tickets, with the requester and a status select).
 *
 * @param {Object} props
 * @param {object[]} props.tickets
 * @param {boolean} [props.admin] - Show requester, created and last-reply columns plus the status select.
 * @param {Function} props.onOpen - Called with the ticket when its row action is clicked.
 * @param {Function} props.onViewAuction - Called with the auction id.
 * @param {Array<{value: string, label: string}>} [props.statusOptions] - Admin only.
 * @param {Function} [props.onStatusChange] - Admin only; called with (ticketId, status).
 * @param {string} props.emptyText
 */
export default function TicketTable({ tickets = [], admin = false, onOpen, onViewAuction, statusOptions = [], onStatusChange, emptyText }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;

  if (!tickets.length) {
    return <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600">{emptyText}</div>;
  }

  return (
    <div className="overflow-x-auto overflow-y-visible w-full max-w-full min-w-0">
      <table className="min-w-full text-sm">
        <thead className="bg-gray-100 text-table-header">
          <tr>
            <th scope="col" className={TH}>{t('admin.ticketsPanel.table.ticket')}</th>
            {admin && <th scope="col" className={TH}>{t('admin.ticketsPanel.table.user')}</th>}
            <th scope="col" className={TH}>{t('account.type')}</th>
            <th scope="col" className={TH}>{admin ? t('admin.ticketsPanel.table.auction') : t('account.relatedAuction')}</th>
            <th scope="col" className={TH}>{t('account.status')}</th>
            {admin && <th scope="col" className={TH}>{t('account.created')}</th>}
            <th scope="col" className={TH}>{admin ? t('admin.ticketsPanel.table.lastReply') : t('account.lastUpdate')}</th>
            <th scope="col"><span className="sr-only">{t('a11y.shell.actions')}</span></th>
          </tr>
        </thead>
        <tbody>
          {tickets.map((ticket) => {
            const lastUpdate = ticket.lastMessage?.createdAt || ticket.lastMessageAt || ticket.updatedAt || ticket.createdAt;
            const shortId = String(ticket._id).slice(-6);
            return (
              <tr key={ticket._id} className="border-b last:border-0">
                <td className="px-3 py-2 font-semibold text-foreground">#{shortId}</td>
                {admin && (
                  <td className="px-3 py-2 text-table-muted">
                    <div className="font-semibold">{ticket.userId?.name || t('tickets.unknown')}</div>
                    <div className="text-xs text-slate-500">{ticket.userId?.email || ''}</div>
                  </td>
                )}
                <td className="px-3 py-2 text-table-muted">{formatTicketType(ticket.type, t)}</td>
                <td className="px-3 py-2 text-table-muted">
                  {ticket.auctionId?._id ? (
                    <button type="button" onClick={() => onViewAuction(ticket.auctionId._id)} className="text-link font-semibold text-xs">
                      {t('admin.ticketsPanel.viewAuction')}
                    </button>
                  ) : (
                    <span className="text-table-muted">—</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <TicketStatusBadge status={ticket.status} />
                    {admin && onStatusChange && (
                      <select
                        value={ticket.status}
                        onChange={(e) => onStatusChange(ticket._id, e.target.value)}
                        aria-label={t('a11y.shell.ticketStatus', { id: shortId })}
                        className="border rounded px-2 py-1 text-xs"
                      >
                        {statusOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    )}
                  </div>
                </td>
                {admin && <td className="px-3 py-2 text-xs text-table-muted">{formatDateTime(ticket.createdAt, locale)}</td>}
                <td className="px-3 py-2 text-xs text-table-muted">
                  {formatDateTime(lastUpdate, locale)}
                  {admin && ticket.lastMessage?.body && (
                    <div className="text-[11px] text-slate-500 truncate max-w-[150px]">{ticket.lastMessage.body}</div>
                  )}
                </td>
                <td className="px-3 py-2 text-end">
                  <button type="button" onClick={() => onOpen(ticket)} className="text-link font-semibold text-sm">
                    {admin ? t('common.open') : t('common.view')}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
