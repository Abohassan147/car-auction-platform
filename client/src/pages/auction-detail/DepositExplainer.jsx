import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../utils/formatMoney';

const STEPS = ['blocked', 'released', 'won'];

/**
 * What the bidding deposit is, in three steps, shown before the first bid: it is
 * blocked and not charged, it comes back by itself when the viewer does not win, and
 * it pays the commission when they do. A visitor sees it too, before registering.
 *
 * @param {Object} props
 * @param {number} props.amount - The deposit, in shekels.
 * @param {React.ReactNode} [props.children] - What to do next (a button, a line of advice).
 */
export default function DepositExplainer({ amount, children }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-white/10 bg-surface-raised/60 p-3 space-y-3 text-sm text-ink-muted">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="font-semibold text-ink">{t('auctionDetail.deposit.title')}</h3>
        <Link to="/how-it-works" className="text-xs font-semibold text-brand-soft underline">
          {t('auctionDetail.deposit.howItWorks')}
        </Link>
      </div>
      <ol role="list" className="space-y-2">
        {STEPS.map((step, index) => (
          <li key={step} className="flex items-start gap-2">
            <span aria-hidden="true" className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand/15 text-[11px] font-bold text-brand-soft">
              {index + 1}
            </span>
            <span className="min-w-0 break-words">
              <span className="sr-only">{index + 1}. </span>
              {t(`auctionDetail.deposit.steps.${step}`, { amount: formatMoney(amount) })}
            </span>
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
