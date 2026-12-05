import React from 'react';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';

/**
 * The counterpart's contact card above the chat (seller or winner), with the phone
 * once the owner verified it.
 * @param {Object} props
 * @param {object|null} props.contact
 * @param {string|null} props.role - 'seller' | 'winner' (the viewer's role).
 * @param {boolean} props.loading
 */
export default function ContactCard({ contact, role, loading }) {
  const { t } = useTranslation();
  if (!loading && !contact && !role) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-ink">
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs uppercase tracking-[0.2em] text-ink-muted">
          {role === 'seller' ? t('messages.winnerContact') : t('messages.sellerContact')}
        </div>
        {!contact && !loading && <div className="text-xs text-ink-muted">{t('messages.noContactDetails')}</div>}
      </div>
      {loading ? (
        <div className="text-sm text-ink-muted">{t('messages.loadingContact')}</div>
      ) : contact ? (
        <div className="flex flex-wrap items-center gap-3">
          <Avatar src={contact.profilePicture} name={contact.name || t('messages.participant')} size="md" decorative />
          <div className="font-semibold text-ink">{contact.name || t('messages.participant')}</div>
          {contact.phone ? (
            <a href={`tel:${contact.phone}`} dir="ltr" className="font-semibold text-brand hover:text-brand-soft">{contact.phone}</a>
          ) : (
            <div className="text-xs text-ink-muted">{t('messages.phoneUnavailable')}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
