import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import usePageTitle from '../hooks/usePageTitle';
import { useAuth } from '../context/AuthContext';
import siteDetails from './legal/siteDetails';

const LINK = 'text-link underline break-all';

/** Digits only, in the international form a wa.me address takes (Israeli numbers: 05x -> 9725x). */
export function whatsappNumber(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('0') ? `972${digits.slice(1)}` : digits;
}

/**
 * Contact page (route: /contact, public). How to reach the operator of the site
 * without an account: email, phone and WhatsApp, taken from the same owner's details
 * the legal pages show. A signed-in user is pointed at the support requests as well,
 * which keep a record of the conversation.
 */
export default function Contact() {
  const { t } = useTranslation();
  const { user } = useAuth();
  usePageTitle(t('contact.title'));
  const { operatorName, contactEmail, contactPhone } = siteDetails;
  const whatsapp = whatsappNumber(contactPhone);
  const missing = <span className="text-warning-soft">{t('legal.common.toBeCompleted')}</span>;

  return (
    <div className="mx-auto w-full min-w-0 max-w-full space-y-6 px-4 py-10 sm:px-6 lg:max-w-2xl">
      <header className="space-y-3">
        <h1 className="break-words text-3xl font-bold text-ink sm:text-4xl">{t('contact.title')}</h1>
        <p className="break-words text-base text-ink-muted">{t('contact.lead')}</p>
      </header>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-3 rounded-2xl border border-white/10 bg-slate-900/60 p-5 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
        {operatorName && (
          <>
            <dt className="font-semibold text-ink">{t('legal.common.details.operatorName')}</dt>
            <dd className="min-w-0">{operatorName}</dd>
          </>
        )}
        <dt className="font-semibold text-ink">{t('legal.common.details.email')}</dt>
        <dd className="min-w-0">
          {contactEmail ? <a href={`mailto:${contactEmail}`} className={LINK}>{contactEmail}</a> : missing}
        </dd>
        <dt className="font-semibold text-ink">{t('legal.common.details.phone')}</dt>
        <dd className="min-w-0">
          {contactPhone ? <a href={`tel:${contactPhone.replace(/[^\d+]/g, '')}`} className={LINK} dir="ltr">{contactPhone}</a> : missing}
        </dd>
        {whatsapp && (
          <>
            <dt className="font-semibold text-ink">{t('contact.whatsapp')}</dt>
            <dd className="min-w-0">
              <a href={`https://wa.me/${whatsapp}`} target="_blank" rel="noopener noreferrer" className={LINK}>
                {t('contact.whatsappOpen')}
              </a>
            </dd>
          </>
        )}
      </dl>

      <p className="break-words text-ink-muted">
        {t(user ? 'contact.signedIn' : 'contact.signedOut')}{' '}
        <Link to={user ? '/contact-support' : '/login'} className={LINK}>
          {t(user ? 'contact.openRequest' : 'auth.signIn')}
        </Link>
      </p>
    </div>
  );
}
