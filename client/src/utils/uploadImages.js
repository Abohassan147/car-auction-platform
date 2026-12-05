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

/**
 * Reads up to `limit` picked files into data URLs, in order; unreadable files are
 * skipped.
 * @param {FileList|File[]} fileList
 * @param {number} limit - How many files to read (the remaining slots).
 * @returns {Promise<string[]>}
 */
export async function readFilesAsDataUrls(fileList, limit) {
  const files = Array.from(fileList || []).slice(0, Math.max(0, limit));
  const settled = await Promise.allSettled(files.map(readFileAsDataUrl));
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
