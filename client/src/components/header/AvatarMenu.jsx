import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Avatar from '../Avatar';
import { useEscapeClose, useOutsideClose } from '../../hooks/useDismissable';

const MENU_WIDTH = 224;

/** One row of the menu: a white surface, so the focus outline is the dark blue. */
const ITEM_CLASS = 'block px-3 py-2.5 rounded-lg hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:outline-blue-700 transition';

/**
 * The signed-in user's avatar button and its dropdown (account, admin, sign out),
 * rendered through a portal and anchored under the button. Closes on outside click,
 * Escape, Tab, and after the page scrolls a bit. It is a menu button: opening moves
 * focus to the first item, the arrow keys move between items, and closing from the
 * keyboard puts focus back on the button.
 *
 * @param {Object} props
 * @param {object} props.user
 * @param {Function} props.onLogout
 */
export default function AvatarMenu({ user, onLogout }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const [anchor, setAnchor] = useState({ top: 56, right: 16, left: 16 });
  const scrollStartRef = useRef(0);
  const close = useCallback(() => setOpen(false), []);
  // The menu is unmounted on close; without this, focus would fall back to <body>.
  const closeToButton = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const right = Math.max(16, Math.min(window.innerWidth - rect.right, window.innerWidth - 16));
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 16));
    setAnchor({ top: rect.bottom + 6, right, left });
  }, [open]);

  // The menu lives at the end of <body>, far from the button in tab order: take the
  // keyboard there when it opens.
  useEffect(() => {
    if (open) menuRef.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open]);

  // Close after the user scrolls a bit (but not on the very first pixel).
  useEffect(() => {
    if (!open) return undefined;
    scrollStartRef.current = window.scrollY || 0;
    const handleScrollClose = () => {
      if (Math.abs((window.scrollY || 0) - scrollStartRef.current) <= 160) return;
      if (menuRef.current?.contains(document.activeElement)) closeToButton();
      else setOpen(false);
    };
    window.addEventListener('scroll', handleScrollClose);
    return () => window.removeEventListener('scroll', handleScrollClose);
  }, [open, closeToButton]);

  useOutsideClose(open, close, buttonRef, menuRef);
  useEscapeClose(open, closeToButton);

  const onMenuKeyDown = (e) => {
    const menuItems = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') || [])];
    if (!menuItems.length) return;
    const index = menuItems.indexOf(document.activeElement);
    let next = null;
    if (e.key === 'ArrowDown') next = menuItems[(index + 1) % menuItems.length];
    else if (e.key === 'ArrowUp') next = menuItems[(index - 1 + menuItems.length) % menuItems.length];
    else if (e.key === 'Home') next = menuItems[0];
    else if (e.key === 'End') next = menuItems[menuItems.length - 1];
    else if (e.key === 'Tab') closeToButton(); // not prevented: Tab carries on from the button
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const pictureUrl = typeof user.profilePicture === 'string' ? user.profilePicture : user.profilePicture?.url;
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const greeting = t('nav.hi', { name: user.name });
  const itemProps = { role: 'menuitem', tabIndex: -1, onClick: closeToButton };

  return (
    <>
      <div className="relative shrink-0">
        <button
          type="button"
          ref={buttonRef}
          onClick={() => setOpen((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open) {
              e.preventDefault();
              setOpen(true);
            }
          }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={t('a11y.shell.accountMenu', { greeting })}
          className="flex items-center gap-2 rounded-lg hover:bg-white/10 transition p-1.5 nav-desktop:p-1"
        >
          <span className="text-slate-200 hidden nav-desktop:block truncate max-w-[120px] text-sm">
            {greeting}
          </span>
          <Avatar src={pictureUrl} name={user.name} size="sm" decorative className="!h-9 !w-9 shadow-lg" />
        </button>
      </div>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t('nav.account')}
          onKeyDown={onMenuKeyDown}
          className="fixed z-[9999] w-56 max-w-[calc(100vw-2rem)] bg-white text-slate-900 rounded-xl shadow-2xl border border-slate-200 p-2 backdrop-blur"
          style={{ top: anchor.top, right: isRtl ? 'auto' : anchor.right, left: isRtl ? anchor.left : 'auto' }}
        >
          <Link {...itemProps} to="/account" className={`${ITEM_CLASS} text-slate-900`}>
            {t('nav.account')}
          </Link>
          <Link {...itemProps} to="/my-activity" className={`${ITEM_CLASS} text-slate-900`}>
            {t('nav.myActivity')}
          </Link>
          <Link {...itemProps} to="/deals" className={`${ITEM_CLASS} text-slate-900`}>
            {t('nav.deals')}
          </Link>
          <Link {...itemProps} to="/billing" className={`${ITEM_CLASS} text-slate-900`}>
            {t('nav.billing')}
          </Link>
          <Link {...itemProps} to="/verification" className={`${ITEM_CLASS} text-slate-900`}>
            {t('nav.verification')}
          </Link>
          {user.role === 'admin' && (
            <Link {...itemProps} to="/admin" className={`${ITEM_CLASS} text-slate-900`}>
              {t('nav.admin')}
            </Link>
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close();
              onLogout();
            }}
            className="w-full text-end px-3 py-2.5 rounded-lg hover:bg-red-50 focus-visible:bg-red-50 focus-visible:outline-blue-700 text-red-600 transition"
          >
            {t('nav.signOut')}
          </button>
        </div>,
        document.body
      )}
    </>
  );
}
