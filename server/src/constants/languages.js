/** UI languages the platform ships (emails, SMS templates, account preference). */
export const SUPPORTED_LANGUAGES = ['en', 'he', 'ar'];

export const DEFAULT_LANGUAGE = 'en';

/**
 * Normalizes a language code to a supported one, falling back to the default.
 * @param {unknown} lang
 * @returns {string}
 */
export function normalizeLanguage(lang) {
  const value = String(lang || '').trim().toLowerCase();
  return SUPPORTED_LANGUAGES.includes(value) ? value : DEFAULT_LANGUAGE;
}
