import React, { useCallback, useEffect, useId, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import TicketStatusBadge from '../components/TicketStatusBadge';
import TicketAttachments from '../components/TicketAttachments';
import TicketConversation from '../components/TicketConversation';
import { backend } from '../services/backend';
import { useAuth } from '../context/AuthContext';
import { getErrorMessage } from '../utils/errorHandler';
import { formatTicketType, isTicketClosed } from '../utils/ticketUtils';
import { formatDateTime } from '../utils/formatTime';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Ticket detail page (route: /account/tickets/:id, protected). Shows a single
 * support ticket belonging to the signed-in user: its metadata, the conversation
 * thread with support, and a reply box. Loads the ticket and messages by id and
 * lets the user post replies while the ticket is still open.
 */
export default function TicketDetail() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [ticket, setTicket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const replyId = useId();
  usePageTitle(ticket ? `${t('account.mySupportTickets')} #${String(ticket._id).slice(-6)}` : t('account.mySupportTickets'));

  // Loads the ticket and its message thread by id.
  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const res = await backend.ticket(id);
      setTicket(res.ticket);
      setMessages(res.messages || []);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const canReply = Boolean(ticket) && !isTicketClosed(ticket);

  // Sends the user's reply, appends it to the thread, and updates the ticket.
  const handleSend = async () => {
    if (!reply.trim()) {
      setError('Message is required to reply.');
      return;
    }
    setSending(true);
    setError('');
    try {
      const res = await backend.replyToTicket(ticket._id, { message: reply.trim() });
      setMessages((prev) => [...prev, res.message]);
      setTicket(res.ticket);
      setReply('');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const lastUpdate = ticket?.lastMessageAt || ticket?.updatedAt || ticket?.createdAt;
  const typeLabel = ticket ? formatTicketType(ticket.type, t) : '';

  // These three sit straight on the dark page, not on the white card.
  if (!user) return <div className="py-10 text-center text-slate-400">Log in to view your tickets.</div>;
  if (loading && !ticket) return <div role="status" className="py-10 text-center text-slate-400">Loading ticket...</div>;
  if (error && !ticket) return <div role="alert" className="py-10 text-center text-red-300">{error}</div>;
  if (!ticket) return null;

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-8 px-4 sm:px-6 lg:max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        {/* On the dark page: the link colour for dark surfaces. The arrow follows the reading direction. */}
        <button onClick={() => navigate('/account')} className="inline-flex items-center gap-1 text-sm text-link font-semibold" type="button">
          <span aria-hidden="true" className="inline-block rtl:rotate-180">←</span> Back to account
        </button>
        <TicketStatusBadge status={ticket.status} />
      </div>

      <div className="surface-card rounded-2xl shadow p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Ticket #{String(ticket._id).slice(-6)}</div>
            <h1 className="text-2xl font-bold text-gray-900">My Support Ticket</h1>
            <div className="text-sm text-gray-600 mt-1">Type: {typeLabel}</div>
          </div>
          <div className="text-end text-sm text-gray-500">
            <div>Created: {formatDateTime(ticket.createdAt, i18n.language)}</div>
            <div>Last update: {formatDateTime(lastUpdate, i18n.language)}</div>
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-3 text-sm">
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
            <div className="text-xs text-gray-500">Status</div>
            <div className="mt-1"><TicketStatusBadge status={ticket.status} /></div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
            <div className="text-xs text-gray-500">Reason</div>
            <div className="mt-1 text-gray-800 whitespace-pre-line break-words">{ticket.reason}</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
            <div className="text-xs text-gray-500">Related auction</div>
            <div className="mt-1">
              {ticket.auctionId?._id ? (
                <button onClick={() => navigate(`/auctions/${ticket.auctionId._id}`)} className="text-blue-600 hover:text-blue-700 font-semibold" type="button">
                  View auction
                </button>
              ) : (
                <span className="text-gray-600">Not linked</span>
              )}
            </div>
          </div>
        </div>

        <TicketAttachments attachments={ticket.attachments} />

        <div className="grid lg:grid-cols-[2fr,1fr] gap-6">
          <div className="space-y-4">
            <TicketConversation messages={messages} selfId={user.id} onRefresh={load} title="Conversation" emptyText="No messages yet." />
            <div className="space-y-2">
              <label htmlFor={replyId} className="block text-sm font-semibold text-gray-800">Reply to support</label>
              <textarea
                id={replyId}
                aria-invalid={error && !reply.trim() ? true : undefined}
                aria-describedby={error ? `${replyId}-error` : undefined}
                className="w-full rounded-xl border border-gray-200 px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                rows={3}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                disabled={!canReply}
                placeholder={canReply ? 'Write your reply...' : 'This ticket is closed.'}
              />
              {error && <div id={`${replyId}-error`} role="alert" className="text-sm text-red-600">{error}</div>}
              <button
                onClick={handleSend}
                disabled={!canReply || sending}
                className="min-h-tap px-4 py-2 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-60"
                type="button"
              >
                {sending ? 'Sending...' : 'Send reply'}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700 h-fit">
            <h2 className="font-semibold text-gray-900 mb-1">Ticket summary</h2>
            <div>Type: {typeLabel}</div>
            <div>Status: <TicketStatusBadge status={ticket.status} className="ms-1" /></div>
            {ticket.resolutionNote && (
              <div className="mt-2">
                <div className="text-xs text-gray-500">Resolution note</div>
                <div className="text-gray-800">{ticket.resolutionNote}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
