import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * On every change of page: back to the top, and focus on the main region, so a
 * keyboard or screen-reader user starts reading the new page from its beginning
 * and not from wherever the link they followed happened to be.
 * @returns {null}
 */
export default function RouteFocus() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    // Not on the first page: the browser put the visitor where they should be.
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [pathname]);
  return null;
}
