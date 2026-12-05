import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import LanguageSwitcher from './LanguageSwitcher';
import Logo from './header/Logo';
import AvatarMenu from './header/AvatarMenu';
import NotificationBell from './header/NotificationBell';
import MobileDrawer from './header/MobileDrawer';
import { buildNavItems } from './header/navItems';

/**
 * Global site header: logo, language switcher, desktop nav links, the signed-in
 * avatar menu or login/register actions, and the mobile drawer. Tracks scroll state
 * for styling and reflects the active route/auction status. Takes no props.
 */
export default function Header() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const auctionStatus = new URLSearchParams(search).get('status') || 'live';
  const [scrolled, setScrolled] = useState(false);

  const onLogout = useCallback(() => {
    logout();
    navigate('/');
  }, [logout, navigate]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll);
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const navItems = buildNavItems(t, { pathname, auctionStatus, user });

  return (
    <header
      className={`sticky top-0 z-50 w-full max-w-full transition-colors duration-300 ${
        scrolled ? 'bg-slate-900/95 backdrop-blur-lg shadow-lg' : 'bg-slate-900/50'
      } py-px px-2 sm:px-6 nav-desktop:px-10 flex flex-row items-center gap-1 sm:gap-3 border-b border-white/10 overflow-hidden`}
    >
      {/* Left: logo + language on desktop */}
      <div className="flex min-w-0 shrink items-center gap-1 sm:gap-2 nav-desktop:gap-3">
        <Logo pathname={pathname} />
        <div className="hidden nav-desktop:block shrink-0">
          <LanguageSwitcher />
        </div>
      </div>

      {/* Flexible spacer keeps the two sides from overlapping on desktop */}
      <div className="hidden flex-1 min-w-4 nav-desktop:block" aria-hidden />

      {/* Right: desktop nav + avatar/login + mobile language + hamburger */}
      <div className="flex shrink-0 flex-nowrap items-center gap-1 sm:gap-2 lg:gap-3 ms-auto nav-desktop:ms-0">
        <nav aria-label={t('a11y.shell.mainNav')} className="hidden nav-desktop:flex items-center gap-2 lg:gap-3 text-sm font-semibold min-w-0 shrink">
          {navItems.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-current={item.active ? 'page' : undefined}
              className={`px-3 py-2 rounded-lg transition shrink-0 whitespace-nowrap ${
                item.accent
                  ? `border border-cyan-300/50 text-cyan-100 hover:bg-cyan-400/10 ${item.active ? 'bg-cyan-500/20' : ''}`
                  : item.active ? 'bg-white/15 text-white shadow-sm' : 'text-slate-200 hover:bg-white/10'
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex nav-desktop:hidden shrink-0">
          <LanguageSwitcher />
        </div>

        {user ? (
          <>
            <NotificationBell />
            <AvatarMenu user={user} onLogout={onLogout} />
          </>
        ) : (
          <div className="hidden nav-desktop:flex items-center gap-2 shrink-0">
            <Link to="/login" className="btn-shine px-4 py-2 bg-gradient-to-r from-cyan-500 to-indigo-500 text-white rounded-lg shadow hover:shadow-lg transition shrink-0 whitespace-nowrap">
              {t('nav.login')}
            </Link>
            <Link to="/register" className="px-4 py-2 border border-white/20 text-white rounded-lg hover:bg-white/10 transition shrink-0 whitespace-nowrap">
              {t('nav.register')}
            </Link>
          </div>
        )}

        <div className="flex nav-desktop:hidden items-center gap-1 shrink-0 flex-nowrap">
          {!user && (
            <>
              <Link to="/login" className="inline-flex min-h-tap min-w-tap items-center justify-center px-2 py-1.5 text-xs sm:px-3 sm:py-2 sm:text-sm text-white rounded-lg hover:bg-white/10 transition shrink-0">
                {t('nav.login')}
              </Link>
              <Link to="/register" className="inline-flex min-h-tap min-w-tap items-center justify-center px-2 py-1.5 text-xs sm:px-3 sm:py-2 sm:text-sm border border-white/30 text-white rounded-lg hover:bg-white/10 transition shrink-0">
                {t('nav.register')}
              </Link>
            </>
          )}
          <MobileDrawer items={navItems} user={user} />
        </div>
      </div>
    </header>
  );
}
