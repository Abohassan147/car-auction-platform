import React, { useState, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { LANGUAGE_OPTIONS as languages } from '../constants/languages';

/**
 * Renders a dropdown button for switching the application language. Manages open/close
 * state, computes the portal-rendered menu's screen position (RTL-aware), supports full
 * keyboard navigation, and updates the active language via i18next. Opening moves focus
 * to the current language; choosing one, Escape or Tab returns it to the button.
 * Takes no props.
 */
export default function LanguageSwitcher() {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const buttonRef = useRef(null);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [anchor, setAnchor] = useState({ top: 56, right: 16, left: 16 });
  const menuId = useId();

  const currentLang = languages.find((l) => l.code === i18n.language) || languages[0];

  useEffect(() => {
    if (!isOpen || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const R = Math.max(16, Math.min(window.innerWidth - rect.right, window.innerWidth - 192 - 16));
    const L = Math.max(16, Math.min(rect.left, window.innerWidth - 192 - 16));
    setAnchor({ top: rect.bottom + 6, right: R, left: L });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e) => {
      const inButton = buttonRef.current?.contains(e.target);
      const inMenu = dropdownRef.current?.contains(e.target);
      if (!inButton && !inMenu) {
        setIsOpen(false);
        setFocusedIndex(-1);
      }
    };
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setFocusedIndex(-1);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  // The menu is portalled to the end of <body>, far from the button in tab order:
  // real focus has to follow the highlighted item, or the keyboard never gets there.
  useEffect(() => {
    if (isOpen && focusedIndex >= 0) dropdownRef.current?.children[focusedIndex]?.focus({ preventScroll: true });
  }, [isOpen, focusedIndex]);

  /** Opens the menu on the language in use. */
  const openMenu = () => {
    setFocusedIndex(Math.max(0, languages.findIndex((l) => l.code === i18n.language)));
    setIsOpen(true);
  };

  /** Closes the menu and puts focus back on the button (the items are unmounted). */
  const closeToButton = () => {
    setIsOpen(false);
    setFocusedIndex(-1);
    buttonRef.current?.focus();
  };

  /** Switches the app language to the given code and closes the dropdown. */
  const handleLanguageChange = (langCode) => {
    i18n.changeLanguage(langCode);
    closeToButton();
  };

  /** Handles keyboard navigation (arrow/enter/space/tab) within the language menu. */
  const handleKeyDown = (event, index) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIndex = index < languages.length - 1 ? index + 1 : 0;
      setFocusedIndex(nextIndex);
      const nextItem = dropdownRef.current?.children[nextIndex];
      nextItem?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevIndex = index > 0 ? index - 1 : languages.length - 1;
      setFocusedIndex(prevIndex);
      const prevItem = dropdownRef.current?.children[prevIndex];
      prevItem?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleLanguageChange(languages[index].code);
    } else if (event.key === 'Tab') {
      // Not prevented: Tab (or Shift+Tab) carries on from the button.
      closeToButton();
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        ref={buttonRef}
        onClick={() => (isOpen ? closeToButton() : openMenu())}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={`${t('language.switch')}. ${t('language.current', { lang: currentLang.name })}`}
        className="flex min-h-tap min-w-tap items-center justify-center gap-2 px-3 py-2 rounded-lg text-slate-200 hover:bg-white/10 transition-colors"
        onKeyDown={(e) => {
          // Enter and Space arrive as a click.
          if (e.key === 'ArrowDown' && !isOpen) {
            e.preventDefault();
            openMenu();
          }
        }}
      >
        <span className="text-xl" aria-hidden="true">
          {currentLang.flag}
        </span>
        <span className="hidden sm:block text-sm font-semibold">{currentLang.name}</span>
        <svg
          aria-hidden="true"
          className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dropdownRef}
            id={menuId}
            role="menu"
            aria-label={t('language.switch')}
            className="fixed z-[9999] w-48 max-w-[calc(100vw-2rem)] bg-slate-900/95 text-slate-100 rounded-xl shadow-2xl border border-white/10 p-2 backdrop-blur"
            style={{
              top: anchor.top,
              right: document.documentElement.dir === 'rtl' ? 'auto' : anchor.right,
              left: document.documentElement.dir === 'rtl' ? anchor.left : 'auto',
            }}
          >
            {languages.map((lang, index) => (
              <button
                type="button"
                key={lang.code}
                role="menuitemradio"
                aria-checked={i18n.language === lang.code}
                onClick={() => handleLanguageChange(lang.code)}
                onKeyDown={(e) => handleKeyDown(e, index)}
                className={`w-full flex min-h-tap items-center gap-3 px-3 py-2 rounded-lg text-start transition-colors ${
                  i18n.language === lang.code
                    ? 'bg-white/15 text-white'
                    : 'text-slate-200 hover:bg-white/10'
                }`}
                tabIndex={focusedIndex === index ? 0 : -1}
              >
                <span className="text-xl" aria-hidden="true">
                  {lang.flag}
                </span>
                <span className="flex-1 font-medium" lang={lang.code}>{lang.name}</span>
                {i18n.language === lang.code && (
                  <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                    <path
                      fillRule="evenodd"
                      d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                      clipRule="evenodd"
                    />
                  </svg>
                )}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}
