const cache = new Map();
const inFlight = new Map();

/** @returns {number} Current epoch time in milliseconds. */
const now = () => Date.now();

/**
 * Reads a cached value, returning null when the entry is missing or expired (expired
 * entries are evicted).
 * @param {string} key - The cache key.
 * @returns {any|null} The cached value or null.
 */
function getCachedValue(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt <= now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

/**
 * Stores a value in the cache with an optional time-to-live.
 * @param {string} key - The cache key.
 * @param {any} value - The value to cache.
 * @param {number} ttlMs - Time-to-live in ms; values <= 0 never expire.
 */
function setCachedValue(key, value, ttlMs) {
  const expiresAt = ttlMs > 0 ? now() + ttlMs : null;
  cache.set(key, { value, expiresAt });
}

/**
 * Invalidates cache (and in-flight) entries. If an exact key matches it is removed;
 * otherwise all keys starting with the given prefix are removed.
 * @param {string} prefix - The exact key or key prefix to invalidate.
 */
export function invalidateCache(prefix) {
  if (!prefix) return;
  if (cache.has(prefix)) {
    cache.delete(prefix);
    inFlight.delete(prefix);
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) {
      inFlight.delete(key);
    }
  }
}

/**
 * Returns a cached value if present; otherwise invokes the loader, caching the result
 * and de-duplicating concurrent loads for the same key via an in-flight promise map.
 * @param {string} key - The cache key.
 * @param {number} ttlMs - Time-to-live in ms for the loaded value.
 * @param {() => Promise<any>} loader - Async function that produces the value.
 * @returns {Promise<any>} The cached or freshly loaded value.
 */
export async function withCache(key, ttlMs, loader) {
  const cached = getCachedValue(key);
  if (cached !== null) return cached;
  if (inFlight.has(key)) return inFlight.get(key);

  const promise = (async () => {
    try {
      const value = await loader();
      if (ttlMs > 0) {
        setCachedValue(key, value, ttlMs);
      }
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, promise);
  return promise;
}
