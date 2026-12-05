import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { backend } from '../services/backend';

const VALID_STATUSES = ['live', 'ended', 'upcoming'];
const VALID_SORTS = ['ending', 'newest', 'price_asc', 'price_desc'];
const DEFAULT_SORT = 'ending';

/**
 * Reads auction filter values from a URLSearchParams object, applying defaults
 * and validating the status and sort parameters against their allowed values.
 * @param {URLSearchParams} searchParams - The current URL search parameters.
 * @returns {{q: string, status: string, category: string, minPrice: string, maxPrice: string, sort: string}} The normalized filter state.
 */
export function parseFiltersFromSearchParams(searchParams) {
  const statusParam = searchParams.get('status');
  const sortParam = searchParams.get('sort');
  return {
    q: searchParams.get('search') || '',
    status: statusParam && VALID_STATUSES.includes(statusParam) ? statusParam : 'live',
    category: searchParams.get('category') || '',
    minPrice: searchParams.get('minBid') || '',
    maxPrice: searchParams.get('maxBid') || '',
    sort: sortParam && VALID_SORTS.includes(sortParam) ? sortParam : DEFAULT_SORT,
  };
}

/**
 * Builds a URLSearchParams object from filter state, merging onto previous params
 * and removing entries that are empty or equal to their default values.
 * @param {object} filters - The filter state to serialize.
 * @param {URLSearchParams|string} prevParams - Existing params to start from.
 * @returns {URLSearchParams} The updated search parameters.
 */
export function filtersToSearchParams(filters, prevParams) {
  const params = new URLSearchParams(prevParams);
  params.set('status', filters.status || 'live');

  if (filters.q) {
    params.set('search', filters.q);
  } else {
    params.delete('search');
  }

  if (filters.category) {
    params.set('category', filters.category);
  } else {
    params.delete('category');
  }

  if (filters.minPrice) {
    params.set('minBid', filters.minPrice);
  } else {
    params.delete('minBid');
  }

  if (filters.maxPrice) {
    params.set('maxBid', filters.maxPrice);
  } else {
    params.delete('maxBid');
  }

  if (filters.sort && filters.sort !== DEFAULT_SORT) {
    params.set('sort', filters.sort);
  } else {
    params.delete('sort');
  }

  return params;
}

/**
 * Maps the filter state to the query parameters expected by the auctions API,
 * converting empty strings to undefined so they are omitted from the request.
 * @param {object} filters - The filter state.
 * @returns {object} The API query parameters.
 */
export function buildAuctionApiParams(filters) {
  return {
    status: filters.status,
    q: filters.q || undefined,
    category: filters.category || undefined,
    minPrice: filters.minPrice !== '' ? filters.minPrice : undefined,
    maxPrice: filters.maxPrice !== '' ? filters.maxPrice : undefined,
    sort: filters.sort || DEFAULT_SORT,
  };
}

/** Default auction filter state used when no URL parameters are present. */
export const DEFAULT_AUCTION_FILTERS = {
  q: '',
  status: 'live',
  category: '',
  minPrice: '',
  maxPrice: '',
  sort: DEFAULT_SORT,
};

/**
 * Builds a relative auctions route path including a serialized query string
 * derived from the given filters.
 * @param {object} filters - The filter state.
 * @returns {string} A path such as "/auctions?status=live".
 */
export function buildAuctionsPath(filters) {
  const params = filtersToSearchParams(filters, new URLSearchParams());
  const qs = params.toString();
  return `/auctions${qs ? `?${qs}` : ''}`;
}

/**
 * Hook that manages auction list filter state synchronized with the URL query string.
 * It keeps filters in sync with the URL, loads available categories, derives API
 * query params, and exposes updater callbacks for individual filters and status.
 * @returns {{filters: object, categories: Array, apiParams: object, updateFilter: Function, updateStatusFilter: Function}} Filter state and helpers.
 */
export default function useAuctionFilters() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [filters, setFilters] = useState(() => parseFiltersFromSearchParams(searchParams));
  const [categories, setCategories] = useState([]);
  // Latest filters for the updaters below, so the URL sync can run outside a state
  // updater (calling setSearchParams inside one is a setState during render).
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const apiParams = useMemo(() => buildAuctionApiParams(filters), [filters]);

  useEffect(() => {
    setFilters((prev) => {
      const next = parseFiltersFromSearchParams(searchParams);
      if (
        prev.q === next.q
        && prev.status === next.status
        && prev.category === next.category
        && prev.minPrice === next.minPrice
        && prev.maxPrice === next.maxPrice
        && prev.sort === next.sort
      ) {
        return prev;
      }
      return next;
    });
  }, [searchParams]);

  useEffect(() => {
    backend.categories().then((list) => setCategories(list || [])).catch(() => setCategories([]));
  }, []);

  const syncFiltersToUrl = useCallback((nextFilters) => {
    setSearchParams((prev) => filtersToSearchParams(nextFilters, prev), { replace: true });
  }, [setSearchParams]);

  const updateFilter = useCallback((key, value) => {
    const next = { ...filtersRef.current, [key]: value };
    setFilters(next);
    syncFiltersToUrl(next);
  }, [syncFiltersToUrl]);

  const updateStatusFilter = useCallback((nextStatus) => {
    updateFilter('status', nextStatus);
  }, [updateFilter]);

  return {
    filters,
    categories,
    apiParams,
    updateFilter,
    updateStatusFilter,
  };
}
