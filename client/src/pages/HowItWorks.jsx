import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import usePageTitle from '../hooks/usePageTitle';
import FeeNumbers from './how-it-works/FeeNumbers';

/**
 * What each section says, in order. `key` names the pair of translations
 * (`howItWorks.<section>.<key>.title` and `.text`); `text` points at a sentence that
 * is already worded elsewhere; `link` adds where to go next.
 */
const BUYER_STEPS = [
  { key: 'register' },
  { key: 'deposit' },
  { key: 'bid' },
  { key: 'extension' },
  { key: 'win' },
  { key: 'confirm' },
  { key: 'lose' },
];
const SELLER_POINTS = [
  { key: 'registry' },
  { key: 'prices' },
  { key: 'commission' },
  { key: 'backingOut' },
  { key: 'featured' },
];
const DEALER_POINTS = [
  { key: 'verification', link: { to: '/verification', label: 'money.plan.getVerified' } },
  { key: 'page' },
  { key: 'plans', text: 'money.plan.intro' },
];
const SAFETY_POINTS = [
  { key: 'registry' },
  { key: 'verified' },
  { key: 'neverPay' },
  { key: 'report', link: { to: '/contact-support', label: 'howItWorks.safety.contactSupport' } },
];
const FAQ = ['backOut', 'deposit', 'pay', 'reserve', 'problem'];
const SECTIONS = ['buyers', 'sellers', 'dealers', 'safety', 'numbers', 'faq'];

const LINK = 'inline-flex min-h-tap items-center font-semibold text-brand hover:text-brand-soft hover:underline';

/** One titled card of the page. Its id is what the links at the top jump to. */
function Section({ id, title, children }) {
  return (
    <section id={`how-${id}`} aria-labelledby={`how-${id}-title`} className="ui-card ui-card-pad min-w-0 scroll-mt-24 space-y-4">
      <h2 id={`how-${id}-title`} className="ui-title text-xl">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The points of one section: numbered when they are steps that follow each other.
 *
 * @param {Object} props
 * @param {string} props.section - 'buyers' | 'sellers' | 'dealers' | 'safety'.
 * @param {Array<{key: string, text?: string, link?: {to: string, label: string}}>} props.points
 * @param {boolean} [props.ordered]
 */
function Points({ section, points, ordered = false }) {
  const { t } = useTranslation();
  const List = ordered ? 'ol' : 'ul';
  return (
    <List role="list" className="space-y-4">
      {points.map((point, index) => (
        <li key={point.key} className="flex min-w-0 gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-brand/40 bg-brand/10 text-xs font-bold text-brand-soft"
          >
            {ordered ? (
              index + 1
            ) : (
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.5" className="h-3.5 w-3.5">
                <path d="M4 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </span>
          <div className="min-w-0 space-y-1">
            <h3 className="break-words font-semibold text-ink">{t(`howItWorks.${section}.${point.key}.title`)}</h3>
            <p className="break-words text-sm text-ink-muted">
              {t(point.text || `howItWorks.${section}.${point.key}.text`)}
            </p>
            {point.link && (
              <Link to={point.link.to} className={LINK}>
                {t(point.link.label)}
              </Link>
            )}
          </div>
        </li>
      ))}
    </List>
  );
}

/**
 * "How it works" (route: /how-it-works, public). What a first-time visitor reads
 * before registering: the steps for a buyer and for a seller, what a dealer gets,
 * how the site keeps a sale safe, what it costs (read from the server) and the
 * questions people ask first.
 */
export default function HowItWorks() {
  const { t } = useTranslation();
  const { user } = useAuth();
  usePageTitle(t('howItWorks.pageTitle'));

  return (
    <div className="mx-auto w-full min-w-0 max-w-full space-y-6 px-4 py-10 sm:px-6 lg:max-w-4xl">
      <header className="space-y-3">
        <h1 className="break-words text-3xl font-bold text-ink sm:text-4xl">{t('howItWorks.title')}</h1>
        <p className="text-base text-ink-muted">{t('howItWorks.lead')}</p>
        <nav aria-label={t('howItWorks.onThisPage')}>
          <ul role="list" className="flex flex-wrap gap-2">
            {SECTIONS.map((id) => (
              <li key={id}>
                <a href={`#how-${id}`} className="ui-badge-neutral min-h-tap px-3 hover:bg-white/10">
                  {t(`howItWorks.${id}.title`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <Section id="buyers" title={t('howItWorks.buyers.title')}>
        <Points section="buyers" points={BUYER_STEPS} ordered />
      </Section>

      <Section id="sellers" title={t('howItWorks.sellers.title')}>
        <Points section="sellers" points={SELLER_POINTS} />
      </Section>

      <Section id="dealers" title={t('howItWorks.dealers.title')}>
        <Points section="dealers" points={DEALER_POINTS} />
      </Section>

      <Section id="safety" title={t('howItWorks.safety.title')}>
        <Points section="safety" points={SAFETY_POINTS} />
      </Section>

      <Section id="numbers" title={t('howItWorks.numbers.title')}>
        <FeeNumbers />
      </Section>

      <Section id="faq" title={t('howItWorks.faq.title')}>
        <div className="divide-y divide-white/10 border-y border-white/10">
          {FAQ.map((key) => (
            <details key={key} className="group">
              <summary className="flex min-h-tap cursor-pointer list-none items-center justify-between gap-3 py-3 font-semibold text-ink [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 break-words">{t(`howItWorks.faq.${key}.q`)}</span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                >
                  <path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <p className="break-words pb-4 text-sm text-ink-muted">{t(`howItWorks.faq.${key}.a`)}</p>
            </details>
          ))}
        </div>
      </Section>

      <section aria-labelledby="how-cta-title" className="ui-card ui-card-pad space-y-4 text-center">
        <h2 id="how-cta-title" className="ui-title text-xl">{t('howItWorks.cta.title')}</h2>
        <div className="flex flex-col justify-center gap-3 sm:flex-row sm:flex-wrap">
          <Link to="/auctions" className="ui-btn-primary">{t('howItWorks.cta.browse')}</Link>
          {!user && <Link to="/register" className="ui-btn-ghost">{t('howItWorks.cta.register')}</Link>}
          <Link to="/auctions/new" className="ui-btn-ghost">{t('howItWorks.cta.sell')}</Link>
        </div>
      </section>
    </div>
  );
}
