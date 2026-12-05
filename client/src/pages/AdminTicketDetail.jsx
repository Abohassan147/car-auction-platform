import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import TicketStatusBadge from '../components/TicketStatusBadge';
import TicketAttachments from '../components/TicketAttachments';
import TicketConversation from '../components/TicketConversation';
import { backend } from '../services/backend';
import { getErrorMessage } from '../utils/errorHandler';
import { formatTicketType, getTicketStatusOptions } from '../utils/ticketUtils';
import { formatDateTime } from '../utils/formatTime';
import { carTitle } from '../utils/carTitle';
import { idOf } from '../utils/ids';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Admin ticket detail page (route: /admin/tickets/:id, admin-only; the route guard
 * handles the role). Shows the conversation (including internal staff-only notes),
 * the requester and linked auction/car details, and controls to reply to the user,
 * add internal notes, and update the ticket status with a resolution note.
 */
export default function AdminTicketDetail() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const statusOptions = useMemo(() => getTicketStatusOptions(t), [t]);

  const [ticket, setTicket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [internalNote, setInternalNote] = useState('');
  const [sending, setSending] = useState(false);
  const [statusValue, setStatusValue] = useState('open');
  const [statusNote, setStatusNote] = useState('');
  const [statusSaving, setStatusSaving] = useState(false);
  const [flash, setFlash] = useState('');
  const uid = useId();
  usePageTitle(`${t('admin.ticketsPanel.table.ticket')} #${String(id || '').slice(-6)}`);

  // Loads the ticket and its messages by id and seeds the status/resolution fields.
  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const res = await backend.adminTicket(id);
      setTicket(res.ticket);
      setMessages(res.messages || []);
      setStatusValue(res.ticket?.status || 'open');
      setStatusNote(res.ticket?.resolutionNote || '');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Sends a user-facing reply and/or an internal note, then updates the thread.
  const handleReply = async () => {
    if (!reply.trim() && !internalNote.trim()) {
      setError('Reply or internal note is required.');
      return;
    }
    setSending(true);
    setError('');
    setFlash('');
    try {
      const res = await backend.adminReplyToTicket(ticket._id, { message: reply.trim(), internalNote: internalNote.trim() });
      if (res.messages?.length) setMessages((prev) => [...prev, ...res.messages]);
      if (res.ticket) {
        setTicket(res.ticket);
        setStatusValue(res.ticket.status);
      }
      setReply('');
      setInternalNote('');
      setFlash('Reply sent');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSending(false);
    }
  };

  // Saves the ticket's status and resolution note.
  const handleStatusSave = async () => {
    if (!ticket) return;
    setStatusSaving(true);
    setError('');
    setFlash('');
    try {
      const updated = await backend.adminUpdateTicketStatus(ticket._id, { status: statusValue, resolutionNote: statusNote });
      setTicket(updated);
      setStatusValue(updated?.status || statusValue);
      setStatusNote(updated?.resolutionNote || statusNote);
      setFlash('Status updated');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setStatusSaving(false);
    }
  };

  if (loading && !ticket) return <div role="status" className="py-10 text-center text-slate-400">Loading ticket...</div>;
  if (error && !ticket) return <div role="alert" className="py-10 text-center text-red-400">{error}</div>;
  if (!ticket) return null;

  const lastUpdate = ticket.lastMessageAt || ticket.updatedAt || ticket.createdAt;
  const typeLabel = formatTicketType(ticket.type, t);
  const linkedAuctionId = ticket.auctionId?._id;

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-8 px-4 sm:px-6 lg:max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <button onClick={() => navigate('/admin')} className="min-h-tap sm:min-h-0 text-sm text-indigo-300 hover:text-indigo-200 font-semibold" type="button">
          <span aria-hidden="true" className="inline-block rtl:rotate-180">←</span> Back to admin
        </button>
        <TicketStatusBadge status={ticket.status} />
      </div>

      <div className="surface-card rounded-2xl shadow p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-600">Ticket #{String(ticket._id).slice(-6)}</div>
            <h1 className="text-2xl font-bold text-slate-900">Support Ticket</h1>
            <div className="text-sm text-slate-600 mt-1">Type: {typeLabel}</div>
          </div>
          <div className="text-end text-sm text-slate-600">
            <div>Created: {formatDateTime(ticket.createdAt, i18n.language)}</div>
            <div>Last update: {formatDateTime(lastUpdate, i18n.language)}</div>
          </div>
        </div>

        {(error || flash) && (
          <div role={error ? 'alert' : 'status'} className={`text-sm px-3 py-2 rounded ${error ? 'text-red-700 bg-red-50 border border-red-100' : 'text-emerald-700 bg-emerald-50 border border-emerald-100'}`}>
            {error || flash}
          </div>
        )}

        <TicketAttachments attachments={ticket.attachments} />

        <div className="grid lg:grid-cols-[2fr,1fr] gap-6">
          <div className="space-y-4">
            <TicketConversation messages={messages} selfId={idOf(ticket.userId)} admin onRefresh={load} title="Conversation" emptyText="No messages yet." />
            <div className="rounded-xl border border-slate-100 bg-white p-4 space-y-3">
              <label htmlFor={`${uid}-reply`} className="block text-sm font-semibold text-slate-800">Reply to user</label>
              <textarea
                id={`${uid}-reply`}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                rows={3}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Message visible to the user..."
              />
              <label htmlFor={`${uid}-note`} className="block text-sm font-semibold text-slate-800">Internal note (admin-only)</label>
              <textarea
                id={`${uid}-note`}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                rows={2}
                value={internalNote}
                onChange={(e) => setInternalNote(e.target.value)}
                placeholder="Not visible to the user"
              />
              <button
                onClick={handleReply}
                disabled={sending}
                className="min-h-tap px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-60 w-fit"
                type="button"
              >
                {sending ? 'Sending...' : 'Send reply'}
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 text-sm text-slate-700">
              <h2 className="font-semibold text-slate-900 mb-2">User</h2>
              <div className="font-semibold">{ticket.userId?.name || 'Unknown user'}</div>
              <div className="text-xs text-slate-600">{ticket.userId?.email || ''}</div>
              <div className="text-xs text-slate-600 mt-1">Role: {ticket.userId?.role || 'user'}</div>
            </div>

            <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 text-sm text-slate-700 space-y-2">
              <h2 className="font-semibold text-slate-900">Ticket details</h2>
              <div>Type: {typeLabel}</div>
              <div className="flex items-center gap-2">Status: <TicketStatusBadge status={ticket.status} /></div>
              {linkedAuctionId ? (
                <button onClick={() => navigate(`/auctions/${linkedAuctionId}`)} className="text-indigo-600 text-xs font-semibold" type="button">
                  View auction
                </button>
              ) : (
                <div className="text-xs text-slate-600">No linked auction</div>
              )}
              {ticket.resolutionNote && (
                <div>
                  <div className="text-xs text-slate-600">Resolution note</div>
                  <div className="text-slate-800">{ticket.resolutionNote}</div>
                </div>
              )}
            </div>

            {(ticket.auctionId || ticket.carId) && (
              <div className="rounded-xl border border-slate-100 bg-white p-4 text-sm text-slate-700 space-y-2">
                <h2 className="font-semibold text-slate-900">Auction preview</h2>
                {ticket.carId ? (
                  <div className="text-slate-900 font-semibold">{carTitle(ticket.carId, t)}</div>
                ) : (
                  <div className="text-xs text-slate-600">Car details not available</div>
                )}
                {linkedAuctionId ? (
                  <>
                    <div className="text-xs text-slate-600">Status: {ticket.auctionId.status}</div>
                    <div className="text-xs text-slate-600">Ends: {formatDateTime(ticket.auctionId.endsAt, i18n.language)}</div>
                    <button onClick={() => navigate(`/auctions/${linkedAuctionId}`)} className="text-indigo-600 text-xs font-semibold" type="button">
                      Open auction
                    </button>
                  </>
                ) : (
                  <div className="text-xs text-slate-600">No linked auction</div>
                )}
              </div>
            )}

            <div className="rounded-xl border border-slate-100 bg-white p-4 text-sm space-y-3">
              <h2 className="font-semibold text-slate-900">Status & Resolution</h2>
              <div className="space-y-2">
                <label htmlFor={`${uid}-status`} className="block text-xs text-slate-600">Status</label>
                <select id={`${uid}-status`} value={statusValue} onChange={(e) => setStatusValue(e.target.value)} className="w-full border rounded px-3 py-2 text-sm">
                  {statusOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <label htmlFor={`${uid}-resolution`} className="block text-xs text-slate-600">Resolution note (optional)</label>
                <textarea id={`${uid}-resolution`} className="w-full border rounded px-3 py-2 text-sm" rows={2} value={statusNote} onChange={(e) => setStatusNote(e.target.value)} />
              </div>
              <button
                onClick={handleStatusSave}
                disabled={statusSaving}
                className="min-h-tap px-4 py-2 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-60"
                type="button"
              >
                {statusSaving ? 'Saving...' : 'Update status'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
