/**
 * Turns a stored image reference into something a browser can load.
 *
 * Listings store references, never data: the key of an uploaded file, or a path under
 * the client's own public folder (the demo photos). Nothing else resolves, so a
 * listing never points a visitor's browser at a third-party host. The resolver itself
 * is made in `modules/media/uploads.ts`.
 */
export type MediaResolver = (reference: string) => string | null;

/** A path served by the client app itself: "/demo-cars/1.jpg". */
const APP_PATH = /^\/(?!\/)[A-Za-z0-9/_.-]{1,300}$/;
/** An object-storage key: "car-images/2026/ab12.jpg". */
const STORAGE_KEY = /^(?![/.])[A-Za-z0-9/_.-]{1,300}$/;

/** True for a reference a listing may store. Web addresses and inline data are refused. */
export function isStorableImageRef(reference: string): boolean {
  if (reference.includes('..')) return false;
  return APP_PATH.test(reference) || STORAGE_KEY.test(reference);
}

export function resolveImages(references: readonly string[], resolve: MediaResolver): string[] {
  return references.map((reference) => resolve(reference)).filter((url): url is string => url !== null);
}
