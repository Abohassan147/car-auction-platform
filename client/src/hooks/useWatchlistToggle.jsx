import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useWatchlist from './useWatchlist';
import { deriveState, isFinalState } from '../utils/auctionStatus';
import { getErrorMessage } from '../utils/errorHandler';
import { idOf } from '../utils/ids';

/**
 * Watch/unwatch an auction from a card, with the pending state and the login nudge.
 * Home and the auctions list carried identical copies of this handler and button.
 *
 * @returns {{
 *   toggle: (auction: object) => Promise<void>,
 *   isWatchlisted: Function, isPending: (id: *) => boolean, watchError: string,
 *   renderWatchAction: (auction: object) => React.ReactNode|null,
 *   watchlistItems: object[], watchlistLoading: boolean, watchlistError: string,
 * }}
 */
export default function useWatchlistToggle() {
  const { t } = useTranslation();
  const { isWatchlisted, addToWatchlist, removeFromWatchlist, hasAuth, watchlistItems, watchlistLoading, watchlistError } = useWatchlist();
  const [pendingId, setPendingId] = useState('');
  const [watchError, setWatchError] = useState('');

  const toggle = useCallback(async (auction) => {
    const id = idOf(auction);
    if (!id) return;
    if (!hasAuth) {
      setWatchError(t('home.pleaseLogInWatchlist'));
      return;
    }
    setPendingId(id);
    try {
      if (isWatchlisted(id)) {
        await removeFromWatchlist(id);
      } else if (!isFinalState(deriveState(auction))) {
        await addToWatchlist(id);
      }
      setWatchError('');
    } catch (err) {
      setWatchError(getErrorMessage(err, t('home.couldNotUpdateWatchlist')));
    } finally {
      setPendingId('');
    }
  }, [addToWatchlist, hasAuth, isWatchlisted, removeFromWatchlist, t]);

  const isPending = useCallback((id) => Boolean(id) && pendingId === String(id), [pendingId]);

  // The toggle button for a card, hidden once an auction is over.
  const renderWatchAction = useCallback((auction) => {
    const id = idOf(auction);
    if (!id || isFinalState(deriveState(auction))) return null;
    const active = isWatchlisted(id);
    const busy = isPending(id);
    return (
      <button
        type="button"
        className={`px-3 py-1 text-[11px] font-semibold rounded-full border shadow-sm backdrop-blur ${active ? 'bg-white text-slate-900 border-white' : 'bg-slate-900/90 text-white border-white/40'} ${busy ? 'opacity-70' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          toggle(auction);
        }}
        disabled={busy}
        title={active ? t('home.removeFromWatchlist') : t('home.addToWatchlist')}
      >
        {busy ? '...' : active ? t('home.inWatchlist') : t('home.addToWatchlist')}
      </button>
    );
  }, [isPending, isWatchlisted, t, toggle]);

  return { toggle, isWatchlisted, isPending, watchError, renderWatchAction, watchlistItems, watchlistLoading, watchlistError };
}
