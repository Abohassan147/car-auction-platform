import SystemConfig from '../models/SystemConfig.js';
import { invalidateCache, withCache } from '../utils/responseCache.js';

const CACHE_KEY = 'system:config';
const CACHE_TTL_MS = 60 * 1000;

/**
 * Loads the singleton system configuration, cached for a minute. Every writer goes
 * through saveSystemConfig so the cache never serves a stale toggle after an admin
 * flips it.
 * @returns {Promise<import('mongoose').Document>}
 */
export function loadSystemConfig() {
  return withCache(CACHE_KEY, CACHE_TTL_MS, () => SystemConfig.loadSingleton());
}

/**
 * Persists the configuration document and drops the cached copy.
 * @param {import('mongoose').Document} config
 * @returns {Promise<import('mongoose').Document>}
 */
export async function saveSystemConfig(config) {
  await config.save();
  invalidateCache(CACHE_KEY);
  return config;
}
