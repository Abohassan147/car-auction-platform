import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { usePolicy } from '../context/PolicyContext';
import { getErrorMessage } from '../utils/errorHandler';

/**
 * Site-wide notice for a signed-in user who accepted an older version of the terms of
 * use than the one in force. Browsing goes on as usual; the server refuses bidding and
 * listing until the new version is accepted, and this is where it is accepted.
 * Administrators are not asked.
 */
export default function TermsBanner() {
  const { t } = useTranslation();
  const { user, acceptTerms } = useAuth();
  const { termsVersion } = usePolicy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!user || user.role === 'admin' || !termsVersion || user.termsVersion === termsVersion) return null;

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      await acceptTerms();
    } catch (err) {
      setError(getErrorMessage(err, t('legal.common.termsAcceptFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="region" aria-label={t('legal.common.termsChangedTitle')} className="w-full bg-cyan-500/15 border-b border-cyan-500/40 text-cyan-50 text-sm px-4 py-3">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-x-4 gap-y-2 text-center">
        <p>
          {t('legal.common.termsChanged')}{' '}
          <Link to="/terms" className="font-semibold underline">{t('legal.common.termsRead')}</Link>
        </p>
        <button
          type="button"
          onClick={accept}
          disabled={busy}
          className="min-h-tap px-4 py-1.5 rounded-lg bg-white text-slate-900 font-semibold hover:bg-slate-100 disabled:opacity-60"
        >
          {busy ? t('common.saving') : t('legal.common.termsAccept')}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-center text-red-200">{error}</p>}
    </div>
  );
}
