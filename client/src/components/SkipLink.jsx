import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The first focusable thing on every page: lets a keyboard user jump over the header
 * straight to the content. Invisible until it has focus.
 * @returns {JSX.Element}
 */
export default function SkipLink() {
  const { t } = useTranslation();
  return (
    <a href="#main" className="skip-link">
      {t('common.skipToContent')}
    </a>
  );
}
