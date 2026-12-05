import React from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';

/**
 * Site-wide notice shown to suspended accounts. Renders nothing for anonymous
 * or active users. Suspended users can still browse; the backend blocks
 * bidding and listing, and this banner explains why.
 */
export default function SuspendedBanner() {
  const { t } = useTranslation();
  const { user } = useAuth();
  if (user?.status !== 'SUSPENDED') return null;
  return (
    <div role="status" className="w-full bg-amber-500/15 border-b border-amber-500/40 text-amber-200 text-sm px-4 py-2 text-center">
      {t('auth.suspendedNotice')}
    </div>
  );
}
