/**
 * Vehicle lookup in the Ministry of Transport's public registry (data.gov.il).
 *
 * A listing can only be created for a plate the registry knows, and the facts shown
 * on the listing (make, model, year...) are taken from the registry, not from the
 * seller's form. Ported from server/src/services/plateLookup.js.
 */
import type { FastifyBaseLogger } from 'fastify';

const DATA_GOV_URL = 'https://data.gov.il/api/3/action/datastore_search';
const VEHICLE_RESOURCE = '053cea08-09bc-40ec-8f7a-156f0677aff3';
const PLATE_MIN_LENGTH = 5;
const PLATE_MAX_LENGTH = 8;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Oldest entries are dropped beyond this, so the cache cannot grow without bound. */
const CACHE_MAX_ENTRIES = 5_000;

export interface GovernmentMeta {
  plateNumber: string;
  make: string;
  model: string;
  kinuyMishari: string;
  year: number | null;
  color: string;
  ownership: string;
  licenseValidUntil: string;
  vin: string;
  fuelType: string;
  trim: string;
}

export type PlateVerification =
  | { found: true; normalizedPlate: string; governmentMeta: GovernmentMeta }
  | {
      found: false;
      normalizedPlate: string;
      /** not_found: the registry answered and has no such plate. upstream_error: it could not be asked. */
      reason: 'invalid_format' | 'not_found' | 'upstream_error';
      error: string;
    };

export interface PlateRegistry {
  verify: (plate: unknown) => Promise<PlateVerification>;
}

export interface PlateRegistryOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Total tries per lookup. */
  attempts?: number;
  retryDelayMs?: number;
  now?: () => number;
}

/** Digits only. Leading zeros are kept: they are part of the plate. */
export function normalizePlateNumber(raw: unknown): string {
  return typeof raw === 'string' || typeof raw === 'number' ? String(raw).replace(/\D/g, '') : '';
}

const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

function toGovernmentMeta(record: Record<string, unknown>, fallbackPlate: string): GovernmentMeta {
  const year = Number(record.shnat_yitzur);
  return {
    plateNumber: text(record.mispar_rechev) || fallbackPlate,
    make: text(record.tozeret_nm),
    model: text(record.degem_nm),
    kinuyMishari: text(record.kinuy_mishari),
    year: Number.isInteger(year) && year > 0 ? year : null,
    color: text(record.tzeva_rechev),
    ownership: text(record.baalut),
    licenseValidUntil: text(record.tokef_dt),
    vin: text(record.misgeret),
    fuelType: text(record.sug_delek_nm),
    trim: text(record.ramat_gimur),
  };
}

export function createPlateRegistry(log: FastifyBaseLogger, options: PlateRegistryOptions = {}): PlateRegistry {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const attempts = options.attempts ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 500;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { meta: GovernmentMeta; at: number }>();

  /** One exact-match query. A free-text search could match the digits in another vehicle's fields. */
  async function fetchRecord(plate: string): Promise<Record<string, unknown> | null> {
    // mispar_rechev is numeric in the dataset, so leading zeros are dropped for the query.
    const filters = encodeURIComponent(JSON.stringify({ mispar_rechev: Number(plate) }));
    const url = `${DATA_GOV_URL}?resource_id=${VEHICLE_RESOURCE}&limit=1&filters=${filters}`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`registry answered ${response.status}`);
    const body = (await response.json()) as { success?: boolean; result?: { records?: Record<string, unknown>[] } };
    if (!body.success || !body.result) throw new Error('registry answered with an unexpected body');
    return body.result.records?.[0] ?? null;
  }

  async function fetchWithRetry(plate: string): Promise<Record<string, unknown> | null> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await fetchRecord(plate);
      } catch (error) {
        lastError = error;
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    throw lastError;
  }

  return {
    async verify(plate) {
      const normalizedPlate = normalizePlateNumber(plate);
      if (normalizedPlate.length < PLATE_MIN_LENGTH || normalizedPlate.length > PLATE_MAX_LENGTH) {
        return {
          found: false,
          normalizedPlate,
          reason: 'invalid_format',
          error: `Plate must be ${PLATE_MIN_LENGTH}–${PLATE_MAX_LENGTH} digits (Israeli format)`,
        };
      }

      const cached = cache.get(normalizedPlate);
      if (cached && now() - cached.at < CACHE_TTL_MS) {
        return { found: true, normalizedPlate, governmentMeta: cached.meta };
      }

      try {
        const record = await fetchWithRetry(normalizedPlate);
        if (!record) {
          return {
            found: false,
            normalizedPlate,
            reason: 'not_found',
            error: 'Plate number not found in government database',
          };
        }
        const governmentMeta = toGovernmentMeta(record, normalizedPlate);
        cache.delete(normalizedPlate);
        cache.set(normalizedPlate, { meta: governmentMeta, at: now() });
        if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
        return { found: true, normalizedPlate, governmentMeta };
      } catch (error) {
        log.warn({ err: error }, 'vehicle registry lookup failed');
        return {
          found: false,
          normalizedPlate,
          reason: 'upstream_error',
          error: 'The vehicle registry could not be reached. Please try again later.',
        };
      }
    },
  };
}
