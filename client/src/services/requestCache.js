const cache = new Map();
const inFlight = new Map();

const now = () => Date.now();

/**
 * Retrieves a cached value by key, returning null when absent or expired. Expired
 * entries are removed as a side effect.
 * @param {string} key - The cache key.
 * @returns {*} The cached value, or null if missing or expired.
 */
export function getCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt <= now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

/**
 * Stores a value in the cache under the given key with an optional time-to-live.
 * A non-positive ttl stores the value without expiration.
 * @param {string} key - The cache key.
 * @param {*} value - The value to cache.
 * @param {number} ttlMs - Time-to-live in milliseconds (0 or less means no expiry).
 * @returns {void}
 */
export function setCache(key, value, ttlMs) {
  const expiresAt = ttlMs > 0 ? now() + ttlMs : null;
  cache.set(key, { value, expiresAt });
}

/**
 * Invalidates cache and in-flight entries. If an exact key match exists it removes
 * just that entry; otherwise it removes every entry whose key starts with the prefix.
 * @param {string} keyOrPrefix - An exact cache key or a key prefix.
 * @returns {void}
 */
export function invalidateCache(keyOrPrefix) {
  if (!keyOrPrefix) return;
  if (cache.has(keyOrPrefix)) {
    cache.delete(keyOrPrefix);
    inFlight.delete(keyOrPrefix);
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(keyOrPrefix)) {
      cache.delete(key);
    }
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(keyOrPrefix)) {
      inFlight.delete(key);
    }
  }
}

/**
 * Clears all cached values and any tracked in-flight requests.
 * @returns {void}
 */
export function clearCache() {
  cache.clear();
  inFlight.clear();
}

/**
 * Returns a cached value when available, otherwise runs the fetcher, caching the
 * result for the given ttl. Concurrent calls for the same key share a single
 * in-flight promise to avoid duplicate requests.
 * @param {string} key - The cache key.
 * @param {number} ttlMs - Time-to-live in milliseconds for the fetched value.
 * @param {Function} fetcher - Async function that produces the value on a cache miss.
 * @param {{force?: boolean}} [options] - Set force to bypass the cached value.
 * @returns {Promise<*>} The cached or freshly fetched value.
 */
export async function fetchWithCache(key, ttlMs, fetcher, { force = false } = {}) {
  if (!force) {
    const cached = getCache(key);
    if (cached !== null) return cached;
  }

  if (inFlight.has(key)) {
    return inFlight.get(key);
  }

  const promise = (async () => {
    try {
      const value = await fetcher();
      if (ttlMs > 0) {
        setCache(key, value, ttlMs);
      }
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, promise);
  return promise;
}
