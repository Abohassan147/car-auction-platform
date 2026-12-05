/**
 * Placeholder shown when a car has no photos of its own. It is deliberately a neutral
 * car glyph rather than a stock photo: showing a real (but unrelated) car under a
 * listing's make and model reads as a wrong listing, which is worse than showing nothing.
 * The asset ships in public/, so it is a permanent project file, not an expiring CDN link.
 */
const NO_PHOTO = '/demo-cars/no-photo.svg';

/**
 * Returns the placeholder image URL used when a car has no cover photo.
 * @returns {string} The placeholder image URL.
 */
export function getCarFallback() {
  return NO_PHOTO;
}

/**
 * Returns the gallery to render when a car has no photos: a single placeholder, so the
 * detail page never implies a car has several pictures it does not have.
 * @returns {string[]} A one-item array holding the placeholder image URL.
 */
export function getCarGalleryFallback() {
  return [NO_PHOTO];
}

/**
 * Turns a stored image reference into something the browser can actually load, dropping
 * previews the API should never have returned. Absolute URLs and root-relative paths pass
 * through; bundled demo photos saved before they were root-relative are repaired here, since
 * a bare "demo-cars/x.jpg" would otherwise resolve against the current route and 404.
 * @param {unknown} ref - A stored image reference.
 * @returns {string|null} A loadable URL, or null when the reference is unusable.
 */
export function resolveCarImage(ref) {
  if (typeof ref !== 'string') return null;
  const value = ref.trim();
  if (!value || value.startsWith('data:') || value.startsWith('blob:')) return null;
  if (value.startsWith('demo-cars/')) return `/${value}`;
  return value;
}

/**
 * Resolves a car's stored images into loadable URLs, keeping only the usable ones.
 * @param {unknown} images - The car's images field, of any shape.
 * @returns {string[]} The loadable image URLs, in order.
 */
export function resolveCarImages(images) {
  if (!Array.isArray(images)) return [];
  return images.map(resolveCarImage).filter(Boolean);
}
