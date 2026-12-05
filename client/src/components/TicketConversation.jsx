import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../utils/formatTime';
import { sameId } from '../utils/ids';

/**
 * The message thread of a support ticket. The user's page aligns their own messages
 * right; the admin page aligns the requester's left, staff right, and centres
 * internal notes.
 *
 * @param {Object} props
 * @param {object[]} props.messages
 * @param {*} props.selfId - The viewer's user id (user page) or the requester's id (admin page).
 * @param {boolean} [props.admin]
 * @param {Function} props.onRefresh
 * @param {string} props.title
 * @param {string} props.emptyText
 */
export default function TicketConversation({ messages = [], selfId, admin = false, onRefresh, title, emptyText }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  return (
    <div className={`rounded-xl border ${admin ? 'border-slate-100' : 'border-gray-200'} bg-white p-4`}>
      <div className="flex items-center justify-between mb-3">
        <h2 id={titleId} className={`font-semibold ${admin ? 'text-slate-900' : 'text-gray-900'}`}>{title}</h2>
        <button type="button" onClick={onRefresh} className={`text-xs font-semibold ${admin ? 'text-indigo-600' : 'text-blue-600 hover:text-blue-700'}`}>
          {t('common.refresh')}
        </button>
      </div>
      {/* Focusable so the keyboard can scroll it; a log so a reply that arrives is read out. */}
      <div role="log" aria-labelledby={titleId} tabIndex={0} className="space-y-3 max-h-[420px] overflow-y-auto pe-1">
        {messages.length === 0 ? (
          <div className="text-sm text-gray-600">{emptyText}</div>
        ) : (
          messages.map((msg) => {
            const fromSelf = sameId(msg.senderId, selfId);
            // user page: own messages right; admin page: requester left, staff right.
            const alignRight = admin ? !fromSelf : fromSelf;
            const bubbleClass = msg.internal
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : alignRight
                ? (admin ? 'bg-indigo-600 text-white border-indigo-700' : 'bg-blue-600 text-white border-blue-700')
                : 'bg-gray-100 text-gray-900 border-gray-200';
            const align = msg.internal ? 'justify-center' : alignRight ? 'justify-end' : 'justify-start';
            const fallbackName = admin ? (fromSelf ? 'User' : 'Staff') : (fromSelf ? 'You' : 'Support');
            return (
              <div key={msg._id} className={`flex ${align}`}>
                <div className={`max-w-[80%] rounded-2xl px-3 py-2 shadow border ${bubbleClass}`}>
                  <div className="text-[11px] mb-1 flex items-center gap-2">
                    {msg.internal && <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-semibold">Internal</span>}
                    <span>{msg.senderId?.name || fallbackName}</span>
                  </div>
                  <div className="text-sm whitespace-pre-line">{msg.body}</div>
                  <div className="text-[11px] mt-1">{msg.createdAt ? formatDateTime(msg.createdAt, i18n.language) : ''}</div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
