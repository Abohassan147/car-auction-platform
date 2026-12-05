/**
 * The navigation entries the desktop bar and the mobile drawer both render.
 * @param {Function} t - i18next translate function.
 * @param {{ pathname: string, auctionStatus: string, user: object|null }} ctx
 * @returns {Array<{to: string, label: string, active: boolean, accent?: boolean, group?: string}>}
 */
export function buildNavItems(t, { pathname, auctionStatus, user }) {
  const onAuctions = pathname.startsWith('/auctions') && pathname !== '/auctions/new';
  const items = [
    { to: '/auctions?status=live', label: t('nav.live'), active: onAuctions && auctionStatus === 'live', group: 'auctions' },
    { to: '/auctions?status=upcoming', label: t('nav.upcoming'), active: onAuctions && auctionStatus === 'upcoming', group: 'auctions' },
    { to: '/auctions?status=ended', label: t('nav.results'), active: onAuctions && auctionStatus === 'ended', group: 'auctions' },
    { to: '/watchlist', label: t('nav.watchlist'), active: pathname.startsWith('/watchlist') },
    { to: '/how-it-works', label: t('nav.howItWorks'), active: pathname.startsWith('/how-it-works') },
    { to: '/auctions/new', label: t('nav.sellViaAuction'), active: pathname === '/auctions/new', accent: true },
  ];
  if (user) {
    items.push({ to: '/contact-support', label: t('nav.contactSupport'), active: pathname.startsWith('/contact-support') });
  }
  return items;
}
