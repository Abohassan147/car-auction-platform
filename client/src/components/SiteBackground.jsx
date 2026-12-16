import React, { useState } from 'react';
import AmbientBackground from './AmbientBackground';

/** The site's own background art, one cut per screen shape. Used when the files exist in public/. */
const ART = { phone: '/bg-phone.webp', desktop: '/bg-desktop.webp' };

/**
 * The background behind every page: the site's art under a dark veil that keeps text
 * readable, or the drifting lights when there is no art to show. It stays put while
 * the page scrolls and never takes a click.
 */
export default function SiteBackground() {
  const [hasArt, setHasArt] = useState(true);
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-slate-950">
      {hasArt ? (
        <>
          <picture>
            <source media="(min-width: 768px)" srcSet={ART.desktop} />
            <img src={ART.phone} alt="" className="h-full w-full object-cover" onError={() => setHasArt(false)} />
          </picture>
          <div className="absolute inset-0 bg-slate-950/35" />
        </>
      ) : (
        <AmbientBackground />
      )}
    </div>
  );
}
