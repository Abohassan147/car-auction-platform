import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import enTranslations from './locales/en/common.json';
import arTranslations from './locales/ar/common.json';
import heTranslations from './locales/he/common.json';
import { DEFAULT_LANGUAGE, RTL_LANGUAGES, SUPPORTED_LANGUAGES } from '../constants/languages';

// Function to update document direction and language
/**
 * Updates the document's text direction, lang attribute, and rtl/ltr classes to
 * match the active language, applying RTL for Arabic and Hebrew.
 * @param {string} lng - The active language code.
 * @returns {void}
 */
const updateDocumentDirection = (lng) => {
  const isRTL = RTL_LANGUAGES.includes(lng);
  document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
  document.documentElement.lang = lng;
  
  // Add/remove RTL class for additional styling if needed
  if (isRTL) {
    document.documentElement.classList.add('rtl');
    document.documentElement.classList.remove('ltr');
  } else {
    document.documentElement.classList.add('ltr');
    document.documentElement.classList.remove('rtl');
  }
};

// Get saved language from localStorage or default to 'en'
/**
 * Reads the previously selected language from localStorage, falling back to 'en'
 * when none is stored, the value is unsupported, or storage is unavailable.
 * @returns {string} The resolved language code ('en', 'ar', or 'he').
 */
const getSavedLanguage = () => {
  try {
    const saved = localStorage.getItem('lang');
    if (saved && SUPPORTED_LANGUAGES.includes(saved)) {
      return saved;
    }
  } catch (e) {
    // localStorage not available
  }
  // A first visit follows the browser: an Arabic or Hebrew browser gets its own
  // language and right-to-left layout instead of English.
  const preferred = typeof navigator === 'undefined' ? [] : navigator.languages || [navigator.language];
  for (const tag of preferred) {
    const code = String(tag || '').toLowerCase().split('-')[0];
    // Browsers still report Hebrew as "iw" in places.
    const match = code === 'iw' ? 'he' : code;
    if (SUPPORTED_LANGUAGES.includes(match)) return match;
  }
  return DEFAULT_LANGUAGE;
};

const savedLang = getSavedLanguage();

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        translation: enTranslations,
      },
      ar: {
        translation: arTranslations,
      },
      he: {
        translation: heTranslations,
      },
    },
    lng: savedLang,
    fallbackLng: DEFAULT_LANGUAGE,
    interpolation: {
      escapeValue: false, // React already escapes
    },
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'lang',
      caches: ['localStorage'],
    },
  });

// Update direction on initial load
updateDocumentDirection(savedLang);

// Update direction when language changes
i18n.on('languageChanged', (lng) => {
  updateDocumentDirection(lng);
  localStorage.setItem('lang', lng);
});

export default i18n;
