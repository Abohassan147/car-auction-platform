import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { shareMethod } from './liveSignals';

/** How long "Link copied" stays. */
const MESSAGE_MS = 3000;

/** Copies text where the clipboard API is missing (an insecure origin, an old browser). */
function copyTheOldWay(text) {
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
  }
}

/**
 * Hands the auction's address over: the system's share sheet where the browser has
 * one, otherwise the address is copied and the page says so for a moment. The
 * address is the server's share page for this auction in the current language, which
 * is what link previews are drawn from.
 *
 * @param {Object} props
 * @param {string} props.auctionId
 * @param {string} props.title - The car, as the page titles it.
 * @param {string} [props.className]
 */
export default function ShareButton({ auctionId, title, className = '' }) {
  const { t, i18n } = useTranslation();
  const [message, setMessage] = useState(null); // 'copied' | 'failed' | null
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const say = (what) => {
    setMessage(what);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), MESSAGE_MS);
  };

  const share = async () => {
    const url = backend.shareUrl(auctionId, i18n.language);
    const method = shareMethod(navigator);
    if (method === 'native') {
      try {
        await navigator.share({ title, url });
      } catch (err) {
        // Closing the share sheet without choosing is not a failure.
        if (err?.name !== 'AbortError') say('failed');
      }
      return;
    }
    try {
      if (method === 'clipboard') await navigator.clipboard.writeText(url);
      else if (!copyTheOldWay(url)) throw new Error('copy refused');
      say('copied');
    } catch (err) {
      say('failed');
    }
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button type="button" onClick={share} className="ui-btn-ghost">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
        </svg>
        {t('auctionDetail.share.button')}
      </button>
      <span role="status" className={message === 'copied' ? 'text-sm font-semibold text-success-soft' : 'sr-only'}>
        {message === 'copied' ? t('auctionDetail.share.copied') : ''}
      </span>
      {message === 'failed' && (
        <span role="alert" className="text-sm font-semibold text-danger-soft">{t('auctionDetail.share.failed')}</span>
      )}
    </div>
  );
}
