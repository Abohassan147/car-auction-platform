import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

const SIZES = {
  xs: 'h-5 w-5 text-[10px]',
  sm: 'h-8 w-8 text-xs',
  md: 'h-10 w-10 text-sm',
  lg: 'h-20 w-20 text-2xl',
};

/**
 * Profile picture with the initial-letter fallback the header, chat and account page
 * each used to draw by hand. Falls back to the initial when the image fails to load.
 *
 * @param {Object} props
 * @param {string|null} [props.src]
 * @param {string} [props.name] - Used for the alt text and the initial.
 * @param {('xs'|'sm'|'md'|'lg')} [props.size]
 * @param {string} [props.className]
 * @param {Function} [props.onError] - Called when the picture fails to load.
 * @param {boolean} [props.decorative] - The name is already written next to the picture: hide it from screen readers.
 */
export default function Avatar({ src, name, size = 'md', className = '', onError, decorative = false }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const dims = SIZES[size] || SIZES.md;
  const initial = (name || 'U').trim()[0]?.toUpperCase() || 'U';
  if (src && !broken) {
    return (
      <img
        src={src}
        alt={decorative ? '' : name || t('a11y.shell.profilePicture')}
        className={`${dims} rounded-full object-cover border-2 border-white/20 shrink-0 ${className}`}
        onError={() => {
          setBroken(true);
          onError?.();
        }}
      />
    );
  }
  return (
    <span
      className={`${dims} inline-grid place-items-center rounded-full bg-gradient-to-br from-cyan-500 to-indigo-500 text-white font-bold shrink-0 ${className}`}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}
