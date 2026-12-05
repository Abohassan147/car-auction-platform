import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import { idOf, sameId } from '../../utils/ids';

/**
 * The seller's list of buyer conversations to switch between.
 * @param {Object} props
 * @param {object[]} props.threads
 * @param {*} props.activeId
 * @param {boolean} props.loading
 * @param {Function} props.onSelect - Receives the peer id.
 */
export default function ThreadPicker({ threads, activeId, loading, onSelect }) {
  const { t } = useTranslation();
  const labelId = useId();
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div id={labelId} className="text-xs text-ink-faint">{t('messages.conversations')}</div>
      <div role="group" aria-labelledby={labelId} className="flex gap-2 overflow-x-auto pb-1 hide-scroll min-w-0 max-w-full">
        {threads.length === 0 && !loading && <div className="text-xs text-ink-faint">{t('messages.noBuyersYet')}</div>}
        {threads.map((thread) => {
          const id = idOf(thread) || idOf(thread.user);
          const name = thread.user?.name || thread.user?.email || t('messages.participant');
          const active = sameId(activeId, id);
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-pressed={active}
              className={`px-3 py-1 rounded-full text-xs font-semibold border transition flex items-center gap-2 ${
                active ? 'bg-blue-700 text-white border-blue-700' : 'bg-white/5 text-ink-muted border-white/15 hover:border-brand/60'
              }`}
            >
              <Avatar src={thread.user?.profilePicture} name={name} size="xs" decorative />
              <span>{name}</span>
              {thread.count !== undefined && (
                <span className={`ms-2 px-2 py-[2px] rounded-full ${active ? 'bg-white/20 text-white' : 'bg-white/10 text-ink-muted'}`}>
                  <span aria-hidden="true">{thread.count}</span>
                  <span className="sr-only">{t('messages.messageCount', { count: thread.count })}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
