import { generateSignedUrl, isCdnConfigured } from './cdn.js';

/**
 * Ensures at most one media item is marked as the cover image, keeping the first flagged cover and
 * clearing any subsequent ones. Returns a new array of normalized copies (does not mutate input).
 * @param {Array<Object>} [media=[]] - The media items to normalize.
 * @returns {Array<Object>} Media items with a single (or zero) cover flag.
 */
export function enforceSingleCover(media = []) {
  if (!Array.isArray(media)) return [];
  let coverAssigned = false;
  return media.map((item, idx) => {
    const normalized = { ...item };
    if (normalized.cover && !coverAssigned) {
      coverAssigned = true;
    } else if (normalized.cover && coverAssigned) {
      normalized.cover = false;
    }
    if (!coverAssigned && idx === 0) {
      normalized.cover = Boolean(normalized.cover);
      if (normalized.cover) coverAssigned = true;
    }
    return normalized;
  });
}

/**
 * Normalizes a raw media payload into a clean, persistable shape: filters out items without a key,
 * coerces type/url/expiresAt/cover fields, and enforces a single cover image.
 * @param {Array<Object>} [raw=[]] - The raw media payload.
 * @returns {Array<Object>} Cleaned, normalized media items.
 */
export function normalizeMediaPayload(raw = []) {
  if (!Array.isArray(raw)) return [];
  const cleaned = raw
    .filter((item) => item && item.key)
    .map((item) => ({
      type: item.type || 'image',
      key: item.key,
      url: item.url || null,
      expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
      cover: Boolean(item.cover),
    }));
  return enforceSingleCover(cleaned);
}

/**
 * Refreshes expired or missing signed URLs for media items by re-signing their CDN keys. Skips work
 * when the CDN is not configured. Logs (but does not throw on) individual signing failures.
 * Side effect: calls the external CDN presigner for items needing refresh.
 * @param {Array<Object>} [media=[]] - The media items to refresh.
 * @returns {Promise<{media: Array<Object>, updated: boolean}>} The refreshed items and whether any URL changed.
 */
export async function refreshSignedMedia(media = []) {
  if (!Array.isArray(media) || !media.length || !isCdnConfigured()) {
    return { media: enforceSingleCover(media || []), updated: false };
  }
  const now = Date.now();
  let updated = false;
  const refreshed = [];
  for (const item of enforceSingleCover(media)) {
    const normalized = { ...item };
    // A media entry whose URL points outside the CDN (an image added by link) is
    // never re-signed: its key is not an object in the bucket.
    if (normalized.url && classifyImageRef(normalized.url).kind === 'external') {
      refreshed.push(normalized);
      continue;
    }
    const expiryMs = normalized.expiresAt ? new Date(normalized.expiresAt).getTime() : 0;
    const needsRefresh = !normalized.url || !expiryMs || expiryMs <= now + 60_000;
    if (normalized.key && needsRefresh) {
      try {
        const signed = await generateSignedUrl(normalized.key);
        normalized.url = signed.url;
        normalized.expiresAt = signed.expiresAt;
        updated = true;
      } catch (err) {
        // Log enough context for debugging, but do not break the response
        console.error('[media] Failed to refresh signed media URL', {
          key: normalized.key,
          message: err?.message,
        });
      }
    }
    refreshed.push(normalized);
  }
  return { media: enforceSingleCover(refreshed), updated };
}

/**
 * Resolves a list of car image references to displayable URLs: leaves absolute URLs and app-local
 * paths untouched and signs object keys via the CDN. Falls back to the original value if signing fails. Skips signing
 * entirely when the CDN is not configured. Side effect: may call the external CDN presigner.
 * @param {Array<string>} [images=[]] - Image references (URLs or object keys).
 * @returns {Promise<Array<string>>} The hydrated image URLs.
 */
export async function hydrateCarImages(images = []) {
  if (!Array.isArray(images) || !images.length || !isCdnConfigured()) {
    return images || [];
  }

  const hydrated = [];
  for (const value of images) {
    if (!value) continue;
    // Absolute URLs and app-local paths (/demo-cars/...) are already displayable; only CDN
    // object keys need signing.
    if (typeof value === 'string' && (/^https?:\/\//i.test(value) || value.startsWith('/'))) {
      hydrated.push(value);
      continue;
    }

    try {
      const { url } = await generateSignedUrl(String(value));
      hydrated.push(url);
    } catch (err) {
      console.error('[media] Failed to hydrate car image', {
        ref: value,
        message: err?.message,
      });
      // If signing fails for any reason, fall back to the stored value
      hydrated.push(value);
    }
  }

  return hydrated;
}

/**
 * Classifies an image reference string into a kind: an asset shipped with the app, a CDN object key,
 * an external URL, a signed CDN URL (with the extracted key), or unknown (empty, data:/blob:, or
 * malformed values).
 * @param {string} ref - The image reference to classify.
 * @returns {{kind: 'local'|'key'|'external'|'signed_url'|'unknown', key?: string}} The classification result.
 */
export function classifyImageRef(ref) {
  if (!ref || typeof ref !== 'string') return { kind: 'unknown' };
  const value = ref.trim();
  if (!value) return { kind: 'unknown' };

  // Reject obvious preview/local-only values
  if (value.startsWith('data:') || value.startsWith('blob:')) {
    return { kind: 'unknown' };
  }

  // Root-relative paths point at files served from the app's own public/ folder. They never
  // expire and must not be handed to the CDN presigner.
  if (value.startsWith('/')) {
    return { kind: 'local', key: value };
  }

  // Non-HTTP strings are treated as object keys
  if (!/^https?:\/\//i.test(value)) {
    return { kind: 'key', key: value };
  }

  // HTTP(S) URL – decide if it's external or a signed CDN URL
  try {
    const url = new URL(value);
    const hasSignature =
      url.searchParams.has('X-Amz-Signature') ||
      url.searchParams.has('X-Amz-Credential') ||
      url.searchParams.has('X-Amz-Expires') ||
      url.searchParams.has('X-Amz-SignedHeaders') ||
      url.searchParams.has('AWSAccessKeyId') ||
      url.searchParams.has('Signature');

    const path = url.pathname.replace(/^\/+/, '');
    if (hasSignature && path) {
      return { kind: 'signed_url', key: path };
    }

    return { kind: 'external' };
  } catch {
    // Malformed URL – leave as unknown
    return { kind: 'unknown' };
  }
}

/**
 * Refreshes the signed media URLs on an auction document and persists the auction
 * when any URL was regenerated. Auctions without media are returned unchanged.
 * @param {object|null} auction - Mongoose auction document.
 * @returns {Promise<object|null>} The same instance with refreshed media URLs.
 */
export async function hydrateAuctionMedia(auction) {
  if (!auction?.media?.length) return auction;
  const { media, updated } = await refreshSignedMedia(auction.media);
  auction.media = media;
  if (updated) await auction.save();
  return auction;
}
