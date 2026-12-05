import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useEscapeClose, useOutsideClose } from '../../hooks/useDismissable';

/**
 * Hamburger button plus the slide-in drawer for narrow screens, rendered through a
 * portal. Closes on backdrop click, outside pointer, Escape, its close button and any
 * link. It is a modal dialog: opening it moves focus inside, Tab stays inside, and
 * closing hands focus back to the hamburger.
 *
 * @param {Object} props
 * @param {Array<{to: string, label: string, active: boolean, group?: string}>} props.items
 * @param {object|null} props.user
 */
export default function MobileDrawer({ items, user }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const closeRef = useRef(null);
  const drawerId = useId();
  const close = useCallback(() => setOpen(false), []);

  useOutsideClose(open, close, buttonRef, menuRef);
  useEscapeClose(open, close);

  // Focus goes into the drawer when it opens and back to the hamburger however it
  // closes. After a link to another page RouteFocus then moves it on to <main>.
  useEffect(() => {
    if (!open) return undefined;
    const trigger = buttonRef.current;
    closeRef.current?.focus();
    return () => trigger?.focus({ preventScroll: true });
  }, [open]);

  // The page behind is covered, so Tab must not wander into it.
  const trapTab = (e) => {
    if (e.key !== 'Tab') return;
    const focusable = menuRef.current?.querySelectorAll('a[href], button:not([disabled])');
    if (!focusable?.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const navLink = ({ to, label, active }) => (
    <Link
      key={to}
      to={to}
      onClick={close}
      aria-current={active ? 'page' : undefined}
      className={`block px-3 py-2.5 rounded-lg transition text-start ${active ? 'bg-white/15 text-white' : 'text-slate-200 hover:bg-white/10'}`}
    >
      {label}
    </Link>
  );

  const auctionLinks = items.filter((item) => item.group === 'auctions');
  const otherLinks = items.filter((item) => item.group !== 'auctions');

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? t('a11y.shell.closeMenu') : t('a11y.shell.openMenu')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? drawerId : undefined}
        className="flex flex-col justify-center items-center w-11 h-11 rounded-lg hover:bg-white/10 transition gap-1.5 p-2"
      >
        <span aria-hidden="true" className={`block w-5 h-0.5 bg-white rounded-full transition-transform ${open ? 'rotate-45 translate-y-2' : ''}`} />
        <span aria-hidden="true" className={`block w-5 h-0.5 bg-white rounded-full transition-opacity ${open ? 'opacity-0' : ''}`} />
        <span aria-hidden="true" className={`block w-5 h-0.5 bg-white rounded-full transition-transform ${open ? '-rotate-45 -translate-y-2' : ''}`} />
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9998] bg-black/40 backdrop-blur-sm" aria-hidden="true" onClick={close} />
          <div
            ref={menuRef}
            id={drawerId}
            role="dialog"
            aria-modal="true"
            aria-label={t('a11y.shell.menu')}
            onKeyDown={trapTab}
            className="fixed top-0 end-0 bottom-0 z-[9999] w-[min(100%,320px)] bg-slate-900 border-s border-white/10 shadow-2xl overflow-y-auto"
          >
            <div className="p-4 pt-6 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs uppercase tracking-wider text-slate-400 px-3 py-2">
                  {t('nav.live')} / {t('nav.upcoming')} / {t('nav.results')}
                </div>
                <button
                  type="button"
                  ref={closeRef}
                  onClick={close}
                  aria-label={t('a11y.shell.closeMenu')}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/10 transition"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
              <nav aria-label={t('a11y.shell.mainNav')} className="space-y-1">
                {auctionLinks.map(navLink)}
                <div className="border-t border-white/10 my-2" />
                {otherLinks.map(navLink)}
              </nav>
              {!user && (
                <>
                  <div className="border-t border-white/10 my-2" />
                  <Link to="/login" onClick={close} className="block px-3 py-2.5 rounded-lg bg-white/10 text-white font-semibold">
                    {t('nav.login')}
                  </Link>
                  <Link to="/register" onClick={close} className="block px-3 py-2.5 rounded-lg border border-white/30 text-white text-center">
                    {t('nav.register')}
                  </Link>
                </>
              )}
            </div>
          </div>
        </>,
        document.body
      )}
    </>
  );
}
