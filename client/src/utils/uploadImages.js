import { backend } from '../services/backend';

/**
 * Image handling shared by the listing form, the car edit modal, the ticket form and
 * the profile picture: reading picked files into previews and uploading those
 * previews to the CDN exactly once.
 */

/**
 * True for an in-memory preview produced by readFilesAsDataUrls.
 * @param {*} value
 * @returns {boolean}
 */
export const isDataUrl = (value) => typeof value === 'string' && value.startsWith('data:image/');

/**
 * True for a reference the API must never receive (previews, object URLs).
 * @param {*} value
 * @returns {boolean}
 */
export const isPreviewRef = (value) =>
  typeof value !== 'string' || !value || value.startsWith('data:') || value.startsWith('blob:');

/**
 * Content type declared by a data URL, defaulting to JPEG.
 * @param {string} dataUrl
 * @returns {string}
 */
export function contentTypeFromDataUrl(dataUrl) {
  const match = String(dataUrl).match(/^data:([^;]+);base64,/);
  return match ? match[1] : 'image/jpeg';
}

/**
 * Reads a single file as a data URL.
 * @param {File} file
 * @returns {Promise<string>}
 */
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unreadable file')));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

/** The longest side a photo is sent with. A phone photo is two to three times this. */
export const MAX_IMAGE_SIDE = 2000;
const JPEG_QUALITY = 0.85;

/**
 * The size to draw a picture at so its longer side is at most `maxSide`. Never
 * enlarges.
 * @param {number} width
 * @param {number} height
 * @param {number} [maxSide]
 * @returns {{width: number, height: number, resized: boolean}}
 */
export function fitWithin(width, height, maxSide = MAX_IMAGE_SIDE) {
  const longest = Math.max(width, height);
  if (!(longest > maxSide)) return { width, height, resized: false };
  const scale = maxSide / longest;
  return { width: Math.round(width * scale), height: Math.round(height * scale), resized: true };
}

/**
 * Shrinks a photo that is larger than the site ever shows, before it is uploaded: a
 * 12-megapixel phone photo becomes a few hundred kilobytes instead of several
 * megabytes. A picture that is already small, one the browser cannot decode, or any
 * failure on the way gives back the original untouched.
 * @param {string} dataUrl
 * @returns {Promise<string>}
 */
export function downscaleDataUrl(dataUrl) {
  if (typeof Image === 'undefined' || typeof document === 'undefined' || !isDataUrl(dataUrl)) {
    return Promise.resolve(dataUrl);
  }
  return new Promise((resolve) => {
    const image = new Image();
    image.onerror = () => resolve(dataUrl);
    image.onload = () => {
      try {
        const size = fitWithin(image.naturalWidth, image.naturalHeight);
        if (!size.resized) return resolve(dataUrl);
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        canvas.getContext('2d').drawImage(image, 0, 0, size.width, size.height);
        const smaller = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
        return resolve(isDataUrl(smaller) && smaller.length < dataUrl.length ? smaller : dataUrl);
      } catch {
        return resolve(dataUrl);
      }
    };
    image.src = dataUrl;
  });
}

/**
 * Reads up to `limit` picked files into data URLs, in order, shrinking oversized
 * photos on the way; unreadable files are skipped.
 * @param {FileList|File[]} fileList
 * @param {number} limit - How many files to read (the remaining slots).
 * @returns {Promise<string[]>}
 */
export async function readFilesAsDataUrls(fileList, limit) {
  const files = Array.from(fileList || []).slice(0, Math.max(0, limit));
  const settled = await Promise.allSettled(files.map((file) => readFileAsDataUrl(file).then(downscaleDataUrl)));
  return settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

/**
 * Uploads every data-URL preview in `images` to the CDN under `keyPrefix`, in
 * parallel, and returns what each preview became. Non-preview entries (existing keys
 * or URLs) are left alone and absent from the map.
 * @param {string[]} images
 * @param {string} keyPrefix - CDN folder, e.g. 'car-images' or 'ticket-attachments'.
 * @returns {Promise<Map<string, {key: string, url?: string, expiresAt?: string}>>}
 */
export async function uploadDataUrls(images, keyPrefix) {
  const uploaded = new Map();
  await Promise.all(
    (images || []).filter(isDataUrl).map(async (dataUrl) => {
      if (uploaded.has(dataUrl)) return;
      const result = await backend.uploadMedia({ file: dataUrl, contentType: contentTypeFromDataUrl(dataUrl), keyPrefix });
      if (!result?.key) throw new Error('Upload returned no key');
      uploaded.set(dataUrl, result);
    })
  );
  return uploaded;
}

/**
 * Replaces uploaded previews by their CDN keys and drops anything the API must not
 * receive.
 * @param {string[]} images
 * @param {Map<string, {key: string}>} uploaded - From uploadDataUrls.
 * @returns {string[]}
 */
export function toStoredImageRefs(images, uploaded) {
  return (images || [])
    .map((img) => uploaded.get(img)?.key || img)
    .filter((ref) => !isPreviewRef(ref));
}
