import createError from 'http-errors';
import ApiLog from '../models/ApiLog.js';

const DATA_GOV_BASE = 'https://data.gov.il/api/3/action/datastore_search';
const VEHICLE_RESOURCE = '053cea08-09bc-40ec-8f7a-156f0677aff3';
const REQUEST_TIMEOUT_MS = 12000;
const VERIFY_TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 500;
const MAX_ATTEMPTS = 2;
const PLATE_MIN_LEN = 5;
const PLATE_MAX_LEN = 8;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const GOVERNMENT_SOURCE = 'data.gov.il';

const plateCache = new Map();

/**
 * Thin wrapper over the global fetch (Node 18+). Kept as a seam for tests.
 * @param {...any} args - Arguments forwarded to fetch (url, options).
 * @returns {Promise<Response>} The fetch response.
 */
function fetchCompat(...args) {
  return globalThis.fetch(...args);
}

/**
 * Normalizes a raw plate input to digits only by stripping whitespace, dashes, and non-digits.
 * @param {string} raw - The raw plate input.
 * @returns {string} The normalized, digits-only plate string.
 */
export const normalizePlateNumber = (raw) =>
  String(raw || '').replace(/[\s-]/g, '').replace(/\D/g, '');

/**
 * Validates that a normalized plate falls within the allowed Israeli digit-length range.
 * @param {string} clean - The normalized (digits-only) plate.
 * @returns {void}
 * @throws {HttpError} 400 when the plate length is outside the permitted range.
 */
function validatePlateFormat(clean) {
  if (!clean || clean.length < PLATE_MIN_LEN || clean.length > PLATE_MAX_LEN) {
    throw createError(
      400,
      `Plate must be ${PLATE_MIN_LEN}–${PLATE_MAX_LEN} digits (Israeli format)`
    );
  }
}

/**
 * Records the outcome of a plate lookup to the ApiLog collection. Best-effort: write failures are
 * swallowed so logging never breaks the lookup flow.
 * @param {Object} entry - The log entry fields.
 * @param {Object} entry.request - The request context (e.g. the queried plate).
 * @param {string} entry.status - Outcome status ('success' | 'error').
 * @param {number} [entry.responseCode] - Associated HTTP/response code.
 * @param {string} [entry.errorMessage] - Error message when applicable.
 * @param {Object} [entry.metadata] - Additional metadata (e.g. government meta).
 * @returns {Promise<void>} Resolves once the write is attempted.
 */
async function logApiResult({ request, status, responseCode, errorMessage, metadata }) {
  try {
    await ApiLog.create({
      service: 'plateLookup',
      request,
      status,
      responseCode,
      errorMessage,
      metadata,
    });
  } catch (_err) {
    // log failure is best-effort
  }
}

/**
 * Maps a raw data.gov.il vehicle record (Hebrew field names) into the app's normalized
 * governmentMeta shape (make, model, year, color, VIN, etc.).
 * @param {Object} record - The raw government record.
 * @param {string} fallbackPlate - Plate to use when the record lacks one.
 * @returns {Object} The normalized government metadata.
 */
function mapRecordToGovernmentMeta(record, fallbackPlate) {
  return {
    plateNumber: record.mispar_rechev || fallbackPlate,
    make: record.tozeret_nm || '',
    model: record.degem_nm || '',
    kinuyMishari: record.kinuy_mishari || '',
    year: record.shnat_yitzur ? Number(record.shnat_yitzur) : null,
    color: record.tzeva_rechev || '',
    ownership: record.baalut || '',
    licenseValidUntil: record.tokef_dt || '',
    vin: record.misgeret || '',
    fuelType: record.sug_delek_nm || '',
    trim: record.ramat_gimur || '',
    // Future: ownership/ownersCount, mileage/kilometrage, roadworthy etc. when API provides
  };
}

/**
 * Returns a promise that resolves after the given delay (used to pace retries).
 * @param {number} ms - Delay in milliseconds.
 * @returns {Promise<void>} Resolves once the delay elapses.
 */
async function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches a single matching vehicle record from the data.gov.il datastore for a plate, with a
 * configurable request timeout and bounded retries on abort/error. Calls the external data.gov.il API.
 * Uses an exact-match filter on mispar_rechev (a fuzzy q= search could match the plate digits
 * against unrelated fields of a different vehicle). mispar_rechev is numeric in the dataset,
 * so leading zeros are dropped for the query.
 * @param {string} resourceId - The datastore resource id to query.
 * @param {string} plateNumber - The normalized (digits-only) plate number to search for.
 * @param {Object} [options] - Fetch options.
 * @param {number} [options.timeoutMs] - Per-request timeout in milliseconds.
 * @param {number} [options.attempt] - Current attempt number (used internally for retry control).
 * @returns {Promise<Object|null>} The first matching record, or null if none found.
 * @throws {HttpError} On non-OK responses, invalid payloads, or timeout after retries.
 */
async function fetchRecord(resourceId, plateNumber, options = {}) {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const attempt = options.attempt ?? 1;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const filters = encodeURIComponent(JSON.stringify({ mispar_rechev: Number(plateNumber) }));
  const url = `${DATA_GOV_BASE}?resource_id=${resourceId}&limit=1&filters=${filters}`;

  try {
    const res = await fetchCompat(url, { signal: controller.signal });
    if (!res.ok) throw createError(res.status, 'Failed to fetch plate data');
    const body = await res.json();
    if (!body?.success || !body?.result) throw createError(502, 'Invalid response from data.gov.il');
    return body?.result?.records?.[0] || null;
  } catch (err) {
    if (err.name === 'AbortError' && attempt < MAX_ATTEMPTS) {
      await delay(RETRY_DELAY_MS);
      return fetchRecord(resourceId, plateNumber, { ...options, attempt: attempt + 1 });
    }
    if (err.name === 'AbortError') throw createError(504, 'Plate lookup timed out');
    if (attempt < MAX_ATTEMPTS) {
      await delay(RETRY_DELAY_MS);
      return fetchRecord(resourceId, plateNumber, { ...options, attempt: attempt + 1 });
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Returns cached government metadata for a plate if present and not past its TTL, evicting it if expired.
 * @param {string} cleanPlate - The normalized plate key.
 * @returns {Object|null} The cached governmentMeta, or null if absent/expired.
 */
function getCached(cleanPlate) {
  const entry = plateCache.get(cleanPlate);
  if (!entry) return null;
  if (Date.now() > entry.cachedAt + CACHE_TTL_MS) {
    plateCache.delete(cleanPlate);
    return null;
  }
  return entry.governmentMeta;
}

/**
 * Stores government metadata for a plate in the in-memory cache with the current timestamp.
 * @param {string} cleanPlate - The normalized plate key.
 * @param {Object} governmentMeta - The metadata to cache.
 * @returns {void}
 */
function setCache(cleanPlate, governmentMeta) {
  plateCache.set(cleanPlate, { governmentMeta, cachedAt: Date.now() });
}

/**
 * Verifies a plate against the government vehicle dataset, using the 24h cache when available and
 * otherwise fetching, caching, and logging the result. Returns a structured result rather than
 * throwing on not-found/failure. Used as the createCar gate and by the /integration/plate/verify endpoint.
 * Side effects: may call the external data.gov.il API, populate the cache, and write ApiLog entries.
 * @param {string} plate - The raw plate to verify.
 * @returns {Promise<{found: boolean, normalizedPlate: string, governmentMeta?: Object, error?: string,
 *   reason?: 'invalid_format'|'not_found'|'upstream_error'}>}
 *   Verification outcome. `reason` distinguishes a genuine "not in the government dataset" result
 *   from invalid input and from external-service failures, so callers can map each to the right
 *   HTTP status instead of collapsing them all into one.
 */
export async function verifyPlate(plate) {
  const normalized = normalizePlateNumber(plate);
  try {
    validatePlateFormat(normalized);
  } catch (e) {
    return { found: false, normalizedPlate: normalized, reason: 'invalid_format', error: e.message };
  }

  const cached = getCached(normalized);
  if (cached) {
    return { found: true, normalizedPlate: normalized, governmentMeta: cached };
  }

  try {
    const record = await fetchRecord(VEHICLE_RESOURCE, normalized, {
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
    if (!record) {
      await logApiResult({
        request: { plate: normalized },
        status: 'error',
        responseCode: 404,
        errorMessage: 'Plate not found',
      });
      return {
        found: false,
        normalizedPlate: normalized,
        reason: 'not_found',
        error: 'Plate number not found in government database',
      };
    }
    const governmentMeta = mapRecordToGovernmentMeta(record, normalized);
    setCache(normalized, governmentMeta);
    await logApiResult({
      request: { plate: normalized },
      status: 'success',
      responseCode: 200,
      metadata: { governmentMeta },
    });
    return { found: true, normalizedPlate: normalized, governmentMeta };
  } catch (err) {
    const timeoutOrNetwork =
      err.name === 'AbortError' || err.statusCode === 504 || /timeout|fetch|network/i.test(err.message || '');
    const errorMessage = timeoutOrNetwork
      ? 'Connection failed. Please try again later.'
      : err.message || 'Verification failed';
    await logApiResult({
      request: { plate: normalized },
      status: 'error',
      responseCode: err.status || err.statusCode || 502,
      errorMessage: err.message,
    });
    return { found: false, normalizedPlate: normalized, reason: 'upstream_error', error: errorMessage };
  }
}
