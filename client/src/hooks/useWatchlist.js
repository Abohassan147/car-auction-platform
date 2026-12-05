import { useCallback, useEffect, useState } from 'react';
import { backend } from '../services/backend';
import { useAuth } from '../context/AuthContext';
import { getErrorMessage } from '../utils/errorHandler';
import { idOf } from '../utils/ids';

/**
 * Hook that manages the authenticated user's auction watchlist. It loads the
 * watchlist when auth resolves, tracks watched ids and items, and exposes
 * helpers to add, remove, query, and refresh entries.
 * @returns {{watchlistIds: Set, watchlistItems: Array, watchlistLoading: boolean, watchlistError: string, isWatchlisted: Function, addToWatchlist: Function, removeFromWatchlist: Function, refreshWatchlist: Function, hasAuth: boolean}} Watchlist state and actions.
 */
export function useWatchlist() {
  const { user, authLoading } = useAuth();
  const [ids, setIds] = useState(() => new Set());
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const userId = user?.id || null;

  const applyItems = useCallback((list) => {
    const auctions = (list || []).filter((entry) => entry && typeof entry === 'object');
    setIds(new Set(auctions.map(idOf).filter(Boolean)));
    setItems(auctions);
  }, []);

  const refreshWatchlist = useCallback(async () => {
    if (authLoading || !userId) {
      setIds(new Set());
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await backend.myWatchlist();
      applyItems(res?.items);
      setError('');
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load watchlist'));
      setIds(new Set());
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [applyItems, authLoading, userId]);

  useEffect(() => {
    if (authLoading) return;
    refreshWatchlist();
  }, [authLoading, refreshWatchlist]);

  const addToWatchlist = useCallback(async (auctionId) => {
    if (!userId) throw new Error('auth-required');
    const id = idOf(auctionId);
    if (!id) return;
    const res = await backend.addToWatchlist(id);
    if (Array.isArray(res?.items)) {
      applyItems(res.items);
    } else {
      setIds((prev) => new Set([...prev, id]));
    }
  }, [applyItems, userId]);

  const removeFromWatchlist = useCallback(async (auctionId) => {
    if (!userId) throw new Error('auth-required');
    const id = idOf(auctionId);
    if (!id) return;
    const res = await backend.removeFromWatchlist(id);
    if (Array.isArray(res?.items)) {
      applyItems(res.items);
    } else {
      setIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setItems((prev) => prev.filter((item) => idOf(item) !== id));
    }
  }, [applyItems, userId]);

  const isWatchlisted = useCallback((auctionId) => ids.has(String(idOf(auctionId))), [ids]);

  return {
    watchlistIds: ids,
    watchlistItems: items,
    watchlistLoading: loading,
    watchlistError: error,
    isWatchlisted,
    addToWatchlist,
    removeFromWatchlist,
    refreshWatchlist,
    hasAuth: !!user,
  };
}

export default useWatchlist;
