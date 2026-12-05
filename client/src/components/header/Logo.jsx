import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/**
 * The animated logo is served from object storage (VITE_LOGO_GIF_URL).
 * The app intentionally uses the S3 source only for the animated branding.
 */
const LOGO_GIF_URL = (import.meta.env.VITE_LOGO_GIF_URL || '').trim();

/** The GIF plays for this long, then settles to its last frame; replays on navigation. */
const LOGO_GIF_DURATION_MS = 7000;

/**
 * Home link carrying the animated logo. The GIF restarts on every route change and
 * stops animating after LOGO_GIF_DURATION_MS.
 * @param {Object} props
 * @param {string} props.pathname - Current route, used to replay the animation.
 */
export default function Logo({ pathname }) {
  const { t } = useTranslation();
  const [animated, setAnimated] = useState(Boolean(LOGO_GIF_URL));
  const refreshRef = useRef(0);

  useEffect(() => {
    if (!LOGO_GIF_URL) return;
    setAnimated(true);
    refreshRef.current += 1;
  }, [pathname]);

  useEffect(() => {
    if (!animated) return undefined;
    const timer = setTimeout(() => setAnimated(false), LOGO_GIF_DURATION_MS);
    return () => clearTimeout(timer);
  }, [animated]);

  return (
    <Link
      to="/"
      aria-current={pathname === '/' ? 'page' : undefined}
      className="flex shrink-0 items-center text-xl sm:text-2xl font-extrabold text-white tracking-tight hover:scale-[1.02] transition-transform duration-300 drop-shadow-sm min-w-0"
    >
      <span className="flex h-8 w-20 shrink-0 items-center justify-center overflow-hidden min-[400px]:h-10 min-[400px]:w-28 sm:h-14 sm:w-44 md:h-16 md:w-52 nav-desktop:h-14 nav-desktop:w-[200px] lg:h-[72px] lg:w-[280px] xl:h-[88px] xl:w-[340px]">
        <img
          key={`logo-${refreshRef.current}`}
          src={LOGO_GIF_URL || ''}
          alt={t('common.appName')}
          className="h-full w-full max-w-full max-h-full object-contain"
          draggable="false"
          onError={(e) => {
            e.target.onerror = null;
            e.target.src = '';
            setAnimated(false);
          }}
        />
      </span>
    </Link>
  );
}
