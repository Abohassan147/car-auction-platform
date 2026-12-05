import { useEffect } from 'react';

const SITE_NAME = 'Market Auction';

/**
 * Names the page in the browser tab, the history and to a screen reader, which reads
 * the title out when the page changes. The site's name always follows.
 * @param {string|null|undefined} title - What this page is; nothing while it loads.
 * @returns {void}
 */
export default function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | ${SITE_NAME}` : SITE_NAME;
  }, [title]);
}
