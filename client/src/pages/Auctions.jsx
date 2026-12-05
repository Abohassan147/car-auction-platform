import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { backend } from '../services/backend';
import AuctionCard from '../components/AuctionCard';
import SectionTag from '../components/SectionTag';
import AuctionControlsBar from '../components/AuctionControlsBar';
import useWatchlistToggle from '../hooks/useWatchlistToggle';
import { useLiveRefresh, useRealtimeEvent } from '../hooks/useRealtime';
import { watchAuctionList } from '../services/realtime';
import { applyListMessage } from '../utils/liveUpdates';
import useAuctionFilters from '../hooks/useAuctionFilters';
import { deriveState } from '../utils/auctionStatus';
import { getErrorMessage } from '../utils/errorHandler';
import { idOf } from '../utils/ids';
import usePageTitle from '../hooks/usePageTitle';

const PAGE_LIMIT = 24;
const BLOCKED_STATUSES = ['cancelled', 'draft'];
/** The page's name for each status tab: its <h1> and its browser-tab title. */
const TITLE_KEYS = { live: 'auctions.liveAuctions', upcoming: 'auctions.upcomingAuctions', ended: 'auctions.auctionResults' };

/**
 * Client-side status filter over the loaded auctions: the server filters by stored
 * status, this re-checks against the clock so a lot that just ended drops out of
 * "live" between polls.
 * @param {object[]} items
 * @param {string} status - 'live' | 'upcoming' | 'ended' | anything else (no filter).
 * @returns {object[]}
 */
function filterByStatus(items, status) {
  if (!items.length) return items;
  const visible = items.filter((item) => !BLOCKED_STATUSES.includes(item.status));
  if (status === 'live') return visible.filter((item) => deriveState(item) === 'live');
  if (status === 'upcoming') return visible.filter((item) => item.status === 'upcoming' && deriveState(item) === 'upcoming');
  if (status === 'ended') return visible.filter((item) => ['ended', 'sold'].includes(deriveState(item)));
  return items;
}

/**
 * Auctions listing page (route: /auctions). Loads auctions from the backend
 * using the filters from the useAuctionFilters hook, keeps the cards current from the
 * server's live messages (polling only while there is no live connection: faster
 * while viewing live auctions), and client-filters the results by status
 * (live/upcoming/ended). Renders filter controls and a grid of
 * AuctionCards, with watchlist toggling for authenticated users.
 */
export default function Auctions() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { filters, categories, apiParams, updateFilter, updateStatusFilter } = useAuctionFilters();
  const { renderWatchAction, watchError } = useWatchlistToggle();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  // Monotonic counter: a response from an earlier request (previous filters, or a
  // poll tick that started before a newer one resolved) is discarded.
  const requestSeq = useRef(0);
  const pageTitle = t(TITLE_KEYS[filters.status] || 'auctions.exploreAuctions');
  usePageTitle(pageTitle);

  const filteredItems = useMemo(() => filterByStatus(items, filters.status), [filters.status, items]);

  const fetchPage = useCallback(
    (pageNumber, { force = false } = {}) =>
      backend.auctions({ ...apiParams, page: pageNumber, limit: PAGE_LIMIT }, { force }),
    [apiParams]
  );

  // Filters changed (or first render): start over from page 1.
  useEffect(() => {
    const seq = ++requestSeq.current;
    setPage(1);
    fetchPage(1)
      .then((res) => {
        if (seq !== requestSeq.current) return;
        setItems(res.items || []);
        setTotal(res.total ?? (res.items || []).length);
        setError('');
      })
      .catch((err) => {
        if (seq !== requestSeq.current) return;
        setError(getErrorMessage(err, t('auctions.failedToLoad')));
        setItems([]);
        setTotal(0);
      });
  }, [fetchPage, t]);

  // "Load more": fetch just the next page and append what is not already shown.
  const loadMore = async () => {
    if (loadingMore) return;
    const nextPage = page + 1;
    const seq = ++requestSeq.current;
    setLoadingMore(true);
    try {
      const res = await fetchPage(nextPage);
      if (seq !== requestSeq.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map(idOf));
        const additions = (res.items || []).filter((item) => !seen.has(idOf(item)));
        return [...prev, ...additions];
      });
      setTotal((prev) => res.total ?? prev);
      setPage(nextPage);
      setError('');
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(getErrorMessage(err, t('auctions.failedToLoad')));
    } finally {
      setLoadingMore(false);
    }
  };

  // Refresh: re-fetch only the first page (forced past the cache) and merge the fresh
  // price/bid count/end time into the cards already on screen. Re-fetching every
  // revealed page each tick scaled the request rate with how far the user scrolled.
  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const res = await fetchPage(1, { force: true });
      if (seq !== requestSeq.current) return;
      const fresh = new Map((res.items || []).map((item) => [idOf(item), item]));
      setItems((prev) => {
        const known = new Set(prev.map(idOf));
        const updated = prev.map((item) => fresh.get(idOf(item)) || item);
        const newcomers = (res.items || []).filter((item) => !known.has(idOf(item)));
        return newcomers.length ? [...newcomers, ...updated] : updated;
      });
      setTotal((prev) => res.total ?? prev);
      setError('');
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(getErrorMessage(err, t('auctions.failedToLoad')));
    }
  }, [fetchPage, t]);

  // With a live connection the server pushes each card's new price, bid count, end
  // time and status, and says when an auction was added; the timer below only runs
  // while that connection is down (or the server has none).
  const pollInterval = filters.status === 'live' ? 5000 : 15000;
  useLiveRefresh(refresh, pollInterval, { reloadOnConnect: false });

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  // Joining is confirmed on every (re)connection; anything before it went unannounced.
  useEffect(() => watchAuctionList(() => refreshRef.current()), []);
  useRealtimeEvent('list:update', (message) => setItems((prev) => applyListMessage(prev, message)));

  // A new auction may or may not match the filters in use, so the server is asked.
  // Several can open together (a scheduled sale); wait a moment and ask once.
  const newcomerTimer = useRef(null);
  useRealtimeEvent('list:new', () => {
    clearTimeout(newcomerTimer.current);
    newcomerTimer.current = setTimeout(() => refreshRef.current(), 400 + Math.random() * 600);
  });
  useEffect(() => () => clearTimeout(newcomerTimer.current), []);

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-7xl mx-auto space-y-10">
      <div className="space-y-4">
        {/* Wrapped together so the hidden heading does not count for the spacing above. */}
        <div>
          <h1 className="sr-only">{pageTitle}</h1>
          <SectionTag label={t('auctions.auctionControls')} />
        </div>
        <AuctionControlsBar
          mode="filter"
          filters={filters}
          categories={categories}
          onFilterChange={updateFilter}
          onStatusChange={updateStatusFilter}
        />
      </div>

      <div className="space-y-4">
        <SectionTag label={t('auctions.auctionGrid')} />
        {(error || watchError) && <div role="alert" className="ui-alert-error">{error || watchError}</div>}
        {filteredItems.length === 0 ? (
          <div role="status" className="text-center text-slate-400 py-10">{t('auctions.noAuctionsMatch')}</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
            {filteredItems.map((a, idx) => (
              <motion.div
                key={idOf(a)}
                initial={{ opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-40px' }}
                transition={{ delay: idx * 0.08, duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                className="border-animated rounded-2xl h-full"
              >
                <AuctionCard auction={a} action={renderWatchAction(a)} onClick={() => navigate(`/auctions/${idOf(a)}`)} />
              </motion.div>
            ))}
          </div>
        )}
        {items.length < total && (
          <div className="text-center pt-2">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              aria-label={loadingMore ? t('common.loading') : undefined}
              className="min-h-tap px-6 py-2 rounded-lg border border-cyan-300/50 text-cyan-100 hover:bg-cyan-400/10 transition text-sm font-semibold disabled:opacity-60"
            >
              {loadingMore ? '...' : t('auctions.loadMore')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
