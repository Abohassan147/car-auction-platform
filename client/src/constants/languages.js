/**
 * The UI languages, in one place. i18n setup, the language switcher and the account
 * preference select all read from here.
 */
export const LANGUAGE_OPTIONS = [
  { code: 'en', name: 'English', flag: '🇺🇸', labelKey: 'language.english' },
  { code: 'ar', name: 'العربية', flag: '🇸🇦', labelKey: 'language.arabic' },
  { code: 'he', name: 'עברית', flag: '🇮🇱', labelKey: 'language.hebrew' },
];

export const SUPPORTED_LANGUAGES = LANGUAGE_OPTIONS.map((l) => l.code);

export const DEFAULT_LANGUAGE = 'en';

export const RTL_LANGUAGES = ['ar', 'he'];
