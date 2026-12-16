import React from 'react';

/**
 * The site's drawn background: a dark showroom. Light falls from above, a few soft
 * colours drift, and a floor of lines runs off to the horizon at the bottom of the
 * screen. Drawn in CSS (`.ambient` in index.css), so it costs no image download and
 * has its own cut for a phone and for a wide screen.
 */
export default function AmbientBackground() {
  return (
    <div aria-hidden="true" className="ambient pointer-events-none fixed inset-0 overflow-hidden">
      <i className="ambient-light" />
      <span className="-start-24 top-[8%]" />
      <span className="-end-32 top-[38%]" />
      <span className="hidden sm:block start-1/3 top-[18%]" />
      <i className="ambient-floor" />
      <i className="ambient-grain" />
    </div>
  );
}
