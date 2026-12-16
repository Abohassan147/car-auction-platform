import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { backend } from '../services/backend';
import {
  DEFAULT_AUCTION_FILTERS,
  buildAuctionsPath,
} from '../hooks/useAuctionFilters';
import { noWheel } from '../utils/numberInput';

/**
 * Toolbar for browsing auctions: status tabs (live/upcoming/ended), search, category,
 * price range, sort, and a create-auction link. Works in two modes - "filter" reports
 * changes to parent callbacks, while "navigate" maintains its own draft state and routes
 * to the auctions page via the URL.
 *
 * @param {Object} props
 * @param {('filter'|'navigate')} [props.mode] - "filter" delegates to callbacks; "navigate" builds and navigates to an auctions URL.
 * @param {Object} [props.filters] - External filter state used in filter mode.
 * @param {Array<{_id: string, name: string}>} [props.categories] - Category options used in filter mode (navigate mode fetches its own).
 * @param {Function} [props.onFilterChange] - Called with (key, value) when a filter changes (filter mode).
 * @param {Function} [props.onStatusChange] - Called with the next status when a status tab is selected (filter mode).
 */
export default function AuctionControlsBar({
  mode = 'filter',
  filters: externalFilters,
  categories: externalCategories = [],
  onFilterChange,
  onStatusChange,
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isNavigateMode = mode === 'navigate';
  const [draftFilters, setDraftFilters] = useState(DEFAULT_AUCTION_FILTERS);
  const [navigateCategories, setNavigateCategories] = useState([]);

  const filters = isNavigateMode ? draftFilters : externalFilters;
  const categories = isNavigateMode ? navigateCategories : externalCategories;

  useEffect(() => {
    if (!isNavigateMode) return undefined;
    backend.categories().then((list) => setNavigateCategories(list || [])).catch(() => setNavigateCategories([]));
    return undefined;
  }, [isNavigateMode]);

  const goToAuctions = useCallback((nextFilters) => {
    navigate(buildAuctionsPath(nextFilters));
  }, [navigate]);

  const handleStatusChange = (nextStatus) => {
    if (isNavigateMode) {
      setDraftFilters((draft) => ({ ...draft, status: nextStatus }));
      return;
    }
    onStatusChange?.(nextStatus);
  };

  const handleFilterChange = (key, value) => {
    if (isNavigateMode) {
      setDraftFilters((draft) => ({ ...draft, [key]: value }));
      return;
    }
    onFilterChange?.(key, value);
  };

  // On the home page nothing here leaves the page by itself: the visitor picks a
  // status, a category, prices and an order, then Enter or the search button goes.

  const handleSearchKeyDown = (e) => {
    if (!isNavigateMode || e.key !== 'Enter') return;
    e.preventDefault();
    goToAuctions(filters);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      className="border-animated rounded-3xl border border-white/10 bg-slate-900/70 backdrop-blur p-4 sm:p-5 flex flex-wrap items-center gap-3 sm:gap-4 min-w-0"
    >
      <div className="flex flex-wrap items-center gap-3 sm:gap-4 min-w-0">
        <h2 className="text-lg sm:text-xl font-semibold text-white shrink-0 break-words">
          {t('auctions.exploreAuctions')}
        </h2>
        <div role="group" aria-label={t('a11y.shell.auctionStatus')} className="flex items-center gap-1 sm:gap-2 rounded-full bg-white/5 px-1 py-1 border border-white/10">
          {[
            { key: 'live', label: t('nav.live') },
            { key: 'upcoming', label: t('nav.upcoming') },
            { key: 'ended', label: t('nav.results') },
          ].map((tab) => {
            const active = filters.status === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleStatusChange(tab.key)}
                aria-pressed={active}
                className={`px-3 py-1 text-xs sm:text-sm rounded-full font-medium transition-colors ${
                  active
                    ? 'bg-cyan-700 text-white shadow-sm'
                    : 'text-slate-200 hover:bg-white/10'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex-1 min-w-0" />
      <input
        value={filters.q}
        onChange={(e) => handleFilterChange('q', e.target.value)}
        onKeyDown={handleSearchKeyDown}
        placeholder={t('auctions.searchLots')}
        aria-label={t('auctions.searchLots')}
        className="rounded-full border border-white/15 bg-slate-950/60 px-4 py-2 w-full sm:w-48 text-white placeholder:text-slate-400"
      />
      <select
        value={filters.category}
        onChange={(e) => handleFilterChange('category', e.target.value)}
        aria-label={t('createAuction.category')}
        className="rounded-full border border-white/15 bg-slate-950/60 px-4 py-2 text-white"
      >
        <option value="">{t('auctions.allCategories')}</option>
        {categories.map((c) => (
          <option key={c._id} value={c._id}>{c.name}</option>
        ))}
      </select>
      <div className="flex items-center gap-2">
        <input
          type="number"
          ref={noWheel}
          min="0"
          value={filters.minPrice}
          onChange={(e) => handleFilterChange('minPrice', e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('auctions.minBid')}
          aria-label={t('auctions.minBid')}
          className="rounded-full border border-white/15 !bg-slate-950/60 px-4 py-2 w-28 !text-white placeholder:text-slate-400"
        />
        <span aria-hidden="true" className="text-sm text-slate-400">-</span>
        <input
          type="number"
          ref={noWheel}
          min="0"
          value={filters.maxPrice}
          onChange={(e) => handleFilterChange('maxPrice', e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('auctions.maxBid')}
          aria-label={t('auctions.maxBid')}
          className="rounded-full border border-white/15 !bg-slate-950/60 px-4 py-2 w-28 !text-white placeholder:text-slate-400"
        />
      </div>
      <select
        value={filters.sort}
        onChange={(e) => handleFilterChange('sort', e.target.value)}
        aria-label={t('a11y.shell.sortBy')}
        className="rounded-full border border-white/15 bg-slate-950/60 px-3 py-2 text-sm text-white"
      >
        <option value="ending">{t('auctions.sortEndingSoon')}</option>
        <option value="newest">{t('auctions.sortNewest')}</option>
        <option value="price_asc">{t('auctions.sortPriceLowHigh')}</option>
        <option value="price_desc">{t('auctions.sortPriceHighLow')}</option>
      </select>
      {isNavigateMode && (
        <button
          type="button"
          onClick={() => goToAuctions(filters)}
          className="inline-flex min-h-tap items-center justify-center gap-2 rounded-full bg-cyan-700 px-5 py-2 font-semibold text-white hover:bg-cyan-800"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          {t('auctions.searchLots')}
        </button>
      )}
      <Link to="/auctions/new" className="inline-flex min-h-tap items-center px-4 py-2 rounded-full border border-white/20 bg-white/5 text-white hover:bg-white/10">
        {t('auctions.createAuction')}
      </Link>
    </motion.div>
  );
}
