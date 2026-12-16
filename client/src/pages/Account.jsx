import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import ProfilePictureCard from './account/ProfilePictureCard';
import AccountTickets from './account/AccountTickets';
import EmailChangeCard from './account/EmailChangeCard';
import PasswordChangeCard from './account/PasswordChangeCard';
import TwoFactorCard from './account/TwoFactorCard';
import PhoneCard from './account/PhoneCard';
import NotificationPrefsCard from './account/NotificationPrefsCard';
import MyDataCard from './account/MyDataCard';
import useAccountPreferences from './account/useAccountPreferences';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Account page (route: /account, protected). Lets the signed-in user manage
 * their profile: upload a profile picture, change email/password/phone (each via
 * a two-step request + verification-code flow), edit their language preference,
 * and view their list of support tickets. Each concern is its own card.
 */
export default function Account() {
  const { t } = useTranslation();
  const { user, refreshUser } = useAuth();
  const [displayUser, setDisplayUser] = useState(user);
  const preferences = useAccountPreferences(user);
  usePageTitle(t('nav.account'));

  useEffect(() => {
    setDisplayUser(user);
  }, [user]);

  if (!user) return <div className="py-10 text-center text-slate-400">{t('account.loginRequired')}</div>;

  const { prefs } = preferences;
  const phoneLine = `${prefs.phone || prefs.pendingPhone || t('account.phoneNotSet')}${
    prefs.phone && prefs.isPhoneVerified ? ` (${t('account.verified')})` : ''
  }${!prefs.phone && prefs.pendingPhone ? ` (${t('account.pending')})` : ''}`;

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-8 px-4 sm:px-6 lg:max-w-3xl mx-auto">
      <div className="surface-card rounded-2xl shadow p-6 space-y-6">
        <div className="space-y-2">
          <h1 className="text-xl font-bold text-gray-900">{t('account.title')}</h1>
          <div className="flex items-start gap-4">
            <ProfilePictureCard user={displayUser} refreshUser={refreshUser} />
            <div className="space-y-1 text-sm text-gray-700 flex-1">
              <div><span className="font-semibold">{t('account.name')}:</span> {displayUser?.name}</div>
              <div><span className="font-semibold">{t('auth.email')}:</span> {displayUser?.email}</div>
              <div><span className="font-semibold">{t('auth.phone')}:</span> {phoneLine}</div>
              <div><span className="font-semibold">{t('admin.users.role')}:</span> {displayUser?.role}</div>
            </div>
          </div>
        </div>

        <div className="border-t border-gray-200" />

        <AccountTickets />

        <div className="border-t border-gray-200" />

        <div className="space-y-4">
          <h2 className="text-base font-semibold text-gray-900">{t('account.accountSettings')}</h2>
          <div className="space-y-4">
            <EmailChangeCard
              currentEmail={displayUser?.email}
              onEmailChanged={(email) => setDisplayUser((prev) => ({ ...prev, email }))}
            />
            <PasswordChangeCard />
            <TwoFactorCard />
            <PhoneCard {...preferences} />
            <NotificationPrefsCard
              prefs={preferences.prefs}
              setPrefs={preferences.setPrefs}
              prefsLoading={preferences.prefsLoading}
            />
            {user?.role !== 'admin' && <MyDataCard />}
          </div>
        </div>
      </div>
    </section>
  );
}
