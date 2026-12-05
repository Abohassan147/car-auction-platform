import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import usePageTitle from '../hooks/usePageTitle';

/** Where the two-step sign-in card sits on the account page (see account/TwoFactorCard.jsx). */
export const TWO_FACTOR_ANCHOR = 'two-step-sign-in';

/**
 * What an administrator sees in place of an administrator page while two-step sign-in
 * is not on for the account. Until then the server treats the account as an ordinary
 * user's and refuses every administrator request, so the pages are not loaded at all.
 * Once it is on and the signed-in user is read again, the page behind this notice
 * shows by itself.
 */
export default function TwoFactorSetupNotice() {
  const { t } = useTranslation();
  usePageTitle(t('security.adminNotice.title'));
  return (
    <section className="w-full max-w-full min-w-0 min-h-[60vh] flex items-center justify-center px-4 py-8">
      <div className="ui-card ui-card-pad w-full max-w-lg space-y-4 text-start">
        <h1 className="text-xl font-bold text-ink">{t('security.adminNotice.title')}</h1>
        <p className="text-ink-muted">{t('security.adminNotice.body')}</p>
        <p className="text-sm text-ink-muted">{t('security.adminNotice.next')}</p>
        <Link to={`/account#${TWO_FACTOR_ANCHOR}`} className="ui-btn-primary">
          {t('security.adminNotice.action')}
        </Link>
      </div>
    </section>
  );
}
