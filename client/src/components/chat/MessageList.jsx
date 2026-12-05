import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import { formatTimeOfDay } from '../../utils/formatTime';
import { sameId } from '../../utils/ids';

/**
 * The scrolling message pane of the post-sale chat. It is a log: a message added to
 * the conversation on screen is read out by a screen reader, while the history that
 * arrives in one go (first load, switching conversation) is not.
 * @param {Object} props
 * @param {object[]} props.messages
 * @param {*} props.selfId - The viewer's user id.
 * @param {string} [props.placeholder] - Shown instead of messages (no thread chosen yet).
 * @param {boolean} [props.historyLoaded] - The conversation on screen has been loaded once.
 */
export default function MessageList({ messages, selfId, placeholder, historyLoaded = true }) {
  const { t, i18n } = useTranslation();
  // One render behind `historyLoaded` on purpose: the history is put on screen while
  // the region is still silent, and only what comes after it is announced.
  const [announcing, setAnnouncing] = useState(false);
  useEffect(() => {
    setAnnouncing(Boolean(historyLoaded));
  }, [historyLoaded]);

  return (
    <div
      role="log"
      aria-live={announcing ? 'polite' : 'off'}
      aria-label={t('a11y.shell.chatMessages')}
      tabIndex={0}
      className="h-56 overflow-y-auto rounded-xl border border-white/10 bg-slate-950/40 p-3 space-y-2"
    >
      {placeholder ? (
        <div className="text-ink-faint text-sm">{placeholder}</div>
      ) : messages.length === 0 ? (
        <div className="text-ink-faint text-sm">{t('messages.noMessages')}</div>
      ) : (
        messages.map((msg) => {
          const mine = sameId(msg.senderId, selfId);
          const senderName = mine ? t('messages.you') : msg.senderId?.name || t('messages.seller');
          return (
            <div key={msg._id} className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
              {!mine && <Avatar src={msg.senderId?.profilePicture} name={senderName} size="sm" decorative />}
              <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm break-words ${mine ? 'bg-blue-700 text-white' : 'bg-surface-raised text-ink border border-white/10'}`}>
                <div className={`font-semibold text-[11px] ${mine ? 'text-blue-100' : 'text-ink-muted'}`}>{senderName}</div>
                <div>{msg.text}</div>
                <div className={`text-[10px] mt-1 ${mine ? 'text-blue-100' : 'text-ink-faint'}`}>{formatTimeOfDay(msg.createdAt, i18n.language)}</div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
