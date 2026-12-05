import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Renders the images attached to a support ticket as thumbnails that open the full
 * image in a new tab. URLs are signed by the API on every ticket read, so they are
 * always fresh. Renders nothing when the ticket has no attachments.
 *
 * @param {Object} props
 * @param {Array<{key: string, url: string|null}>} [props.attachments] - Signed attachment references.
 */
export default function TicketAttachments({ attachments = [] }) {
  const { t } = useTranslation();
  if (!attachments.length) return null;

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
      <div className="text-xs text-gray-500">{t('tickets.attachments')}</div>
      <div className="mt-2 flex flex-wrap gap-2">
        {attachments.map((att, idx) =>
          att.url ? (
            <a
              key={att.key || idx}
              href={att.url}
              target="_blank"
              rel="noopener noreferrer"
              className="block h-20 w-20 overflow-hidden rounded-lg border border-gray-200 bg-white hover:ring-2 hover:ring-blue-500"
              title={t('tickets.openAttachment', { index: idx + 1 })}
              aria-label={`${t('tickets.openAttachment', { index: idx + 1 })} (${t('a11y.shell.opensInNewTab')})`}
            >
              <img src={att.url} alt={t('tickets.attachmentAlt', { index: idx + 1 })} className="h-full w-full object-cover" />
            </a>
          ) : (
            <div
              key={att.key || idx}
              className="grid h-20 w-20 place-items-center rounded-lg border border-dashed border-gray-300 text-center text-[11px] text-gray-500"
            >
              {t('tickets.attachmentUnavailable')}
            </div>
          )
        )}
      </div>
    </div>
  );
}
