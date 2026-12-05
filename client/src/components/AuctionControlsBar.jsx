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
      goToAuctions({ ...filters, status: nextStatus });
      return;
    }
    onStatusChange?.(nextStatus);
  };

  const handleFilterChange = (key, value, { navigateImmediately = false } = {}) => {
    if (isNavigateMode) {
      const next = { ...filters, [key]: value };
      setDraftFilters(next);
      if (navigateImmediately || key === 'category' || key === 'sort') {
        goToAuctions(next);
      }
      return;
    }
    onFilterChange?.(key, value);
  };

  const handleNavigateBlur = (key) => {
    if (!isNavigateMode) return;
    goToAuctions(filters);
  };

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
      className="glass border-animated rounded-3xl p-4 sm:p-5 flex flex-wrap items-center gap-3 sm:gap-4 min-w-0"
    >
      <div className="flex flex-wrap items-center gap-3 sm:gap-4 min-w-0">
        <h2 className="text-lg sm:text-xl font-semibold text-gray-900 shrink-0 break-words">
          {t('auctions.exploreAuctions')}
        </h2>
        <div role="group" aria-label={t('a11y.shell.auctionStatus')} className="flex items-center gap-1 sm:gap-2 rounded-full bg-white/60 px-1 py-1 border border-white/60 shadow-sm">
          {[
            { key: 'live', label: t('nav.live') },
            { key: 'upcoming', label: t('nav.upcoming') },
            { key: 'ended', label: t('nav.results') },
          ].map((tab) => {
            const active = !isNavigateMode && filters.status === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleStatusChange(tab.key)}
                aria-pressed={isNavigateMode ? undefined : active}
                className={`px-3 py-1 text-xs sm:text-sm rounded-full font-medium transition-colors ${
                  active
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-slate-100'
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
        onBlur={() => handleNavigateBlur('q')}
        onKeyDown={handleSearchKeyDown}
        placeholder={t('auctions.searchLots')}
        aria-label={t('auctions.searchLots')}
        className="border rounded-full px-4 py-2 w-48"
      />
      <select
        value={filters.category}
        onChange={(e) => handleFilterChange('category', e.target.value, { navigateImmediately: true })}
        aria-label={t('createAuction.category')}
        className="border rounded-full px-4 py-2"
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
          onBlur={() => handleNavigateBlur('minPrice')}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('auctions.minBid')}
          aria-label={t('auctions.minBid')}
          className="border rounded-full px-4 py-2 w-28"
        />
        <span aria-hidden="true" className="text-sm text-gray-500">-</span>
        <input
          type="number"
          ref={noWheel}
          min="0"
          value={filters.maxPrice}
          onChange={(e) => handleFilterChange('maxPrice', e.target.value)}
          onBlur={() => handleNavigateBlur('maxPrice')}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('auctions.maxBid')}
          aria-label={t('auctions.maxBid')}
          className="border rounded-full px-4 py-2 w-28"
        />
      </div>
      <select
        value={filters.sort}
        onChange={(e) => handleFilterChange('sort', e.target.value, { navigateImmediately: true })}
        aria-label={t('a11y.shell.sortBy')}
        className="border rounded-full px-3 py-2 text-sm bg-white/80"
      >
        <option value="ending">{t('auctions.sortEndingSoon')}</option>
        <option value="newest">{t('auctions.sortNewest')}</option>
        <option value="price_asc">{t('auctions.sortPriceLowHigh')}</option>
        <option value="price_desc">{t('auctions.sortPriceHighLow')}</option>
      </select>
      <Link to="/auctions/new" className="neo-btn px-4 py-2 bg-gray-900 text-white rounded-full">
        {t('auctions.createAuction')}
      </Link>
    </motion.div>
  );
}
