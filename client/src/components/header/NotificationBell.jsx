import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useLiveRefresh, useRealtimeEvent } from '../../hooks/useRealtime';
import { backend } from '../../services/backend';
import { formatMoney } from '../../utils/formatMoney';
import { useEscapeClose, useOutsideClose } from '../../hooks/useDismissable';

const MENU_WIDTH = 320;
const POLL_INTERVAL_MS = 30 * 1000;

const TYPE_ICON = {
  outbid: '⚠️',
  won: '🏆',
  sold: '💰',
  endedNoBids: '⏹️',
  dealOffer: '🎁',
  dealConfirmNeeded: '✍️',
  dealDisputed: '🛑',
  dealCompleted: '✅',
  dealCancelled: '❌',
  message: '💬',
};

/**
 * The signed-in user's notification bell: an unread badge, refreshed the moment the
 * server says something happened to the user (every 30 seconds while there is no
 * live connection), and a dropdown (through a portal, anchored under the bell) listing the
 * feed from GET /me/notifications. Opening it marks everything read. The unread count
 * is part of the button's name and is read out when it changes; opening moves focus
 * into the panel, and Escape or tabbing out of it returns focus to the bell.
 */
export default function NotificationBell() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [anchor, setAnchor] = useState({ top: 56, right: 16, left: 16 });
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  // The panel is unmounted on close; without this, focus would fall back to <body>.
  const closeToButton = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await backend.myNotifications();
      setItems(res?.items || []);
      setUnread(res?.unread || 0);
    } catch {
      // The bell stays as it was; the next refresh tries again.
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load, POLL_INTERVAL_MS);
  // Outbid, leading again, won, sold: the feed is rebuilt by the server, so ask for it.
  useRealtimeEvent('me:activity', load);
  // A deal the user is part of moved on (confirmed, cancelled, offered to them).
  useRealtimeEvent('me:deal', load);
  useRealtimeEvent('me:message', load);

  useEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const right = Math.max(16, window.innerWidth - rect.right);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 16));
    setAnchor({ top: rect.bottom + 6, right, left });
  }, [open]);

  // The panel lives at the end of <body>, far from the bell in tab order: take the
  // keyboard there when it opens.
  useEffect(() => {
    if (open) menuRef.current?.focus({ preventScroll: true });
  }, [open]);

  useOutsideClose(open, close, buttonRef, menuRef);
  useEscapeClose(open, closeToButton);

  // Tabbing past either end leaves the panel: close it and carry on from the bell.
  const onPanelKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    const focusable = [...(menuRef.current?.querySelectorAll('a[href], button') || [])];
    const active = document.activeElement;
    const leavingBackwards = e.shiftKey && (active === menuRef.current || active === focusable[0]);
    const leavingForwards = !e.shiftKey && active === focusable[focusable.length - 1];
    if (leavingBackwards || leavingForwards) closeToButton();
  };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      setUnread(0);
      backend.markNotificationsSeen().catch(() => {});
    }
  };

  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const bellLabel = unread > 0 ? t('a11y.shell.notificationsUnread', { count: unread }) : t('nav.notifications');

  return (
    <>
      <div className="relative shrink-0">
        <button
          type="button"
          ref={buttonRef}
          onClick={toggle}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={bellLabel}
          className="relative flex items-center justify-center h-11 w-11 nav-desktop:h-10 nav-desktop:w-10 rounded-lg text-slate-200 hover:bg-white/10 transition"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
          {unread > 0 && (
            <span aria-hidden="true" className="absolute top-1 end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
        {/* Read out when the count changes; the button's own name is only heard on focus. */}
        <span className="sr-only" role="status">{unread > 0 ? bellLabel : ''}</span>
      </div>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          id={panelId}
          role="dialog"
          aria-labelledby={`${panelId}-title`}
          tabIndex={-1}
          onKeyDown={onPanelKeyDown}
          className="fixed z-[9999] w-80 max-w-[calc(100vw-2rem)] bg-white text-slate-900 rounded-xl shadow-2xl border border-slate-200 focus:outline-none"
          style={{ top: anchor.top, right: isRtl ? 'auto' : anchor.right, left: isRtl ? anchor.left : 'auto' }}
        >
          <div id={`${panelId}-title`} className="px-4 py-3 border-b border-slate-100 font-semibold">{t('notifications.title')}</div>
          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 ? (
              <div className="px-4 py-6 text-sm text-slate-500 text-center">{t('notifications.empty')}</div>
            ) : (
              items.map((item) => (
                <button
                  key={`${item.type}-${item.dealId || item.auctionId}`}
                  type="button"
                  onClick={() => { closeToButton(); navigate(item.dealId ? `/deals/${item.dealId}` : `/auctions/${item.auctionId}`); }}
                  className={`w-full text-start flex gap-3 px-4 py-3 border-b border-slate-100 hover:bg-slate-50 focus-visible:outline-blue-700 focus-visible:-outline-offset-2 transition ${item.unread ? 'bg-cyan-50' : ''}`}
                >
                  <span className="text-lg leading-none pt-0.5" aria-hidden="true">{TYPE_ICON[item.type]}</span>
                  <span className="min-w-0">
                    <span className="block text-sm text-slate-900">
                      {t(`notifications.${item.type}`, { title: item.title, amount: formatMoney(item.amount) })}
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5">
                      {new Date(item.at).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
          <Link
            to="/my-activity"
            onClick={closeToButton}
            className="block px-4 py-3 text-sm font-semibold text-blue-600 hover:bg-slate-50 focus-visible:outline-blue-700 focus-visible:-outline-offset-2 rounded-b-xl text-center"
          >
            {t('notifications.viewAll')}
          </Link>
        </div>,
        document.body
      )}
    </>
  );
}
