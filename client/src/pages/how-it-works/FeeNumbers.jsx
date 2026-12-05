import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { formatMoney } from '../../utils/formatMoney';
import { commissionParams, depositRows, formatRate, hasCommission } from '../../utils/feeText';

/**
 * The fee schedule in force, read from the server (GET /fees): the deposit by the
 * price of the car, the two commissions, the deadlines, the featured listing and the
 * dealer plans. Every figure comes from the response; when deposits and fees are
 * switched off, one line says so and no figure is shown.
 */
export default function FeeNumbers() {
  const { t } = useTranslation();
  const [fees, setFees] = useState(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);

  const load = useCallback(() => {
    setFailed(false);
    backend
      .fees()
      .then((res) => {
        if (alive.current) setFees(res);
      })
      .catch(() => {
        if (alive.current) setFailed(true);
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  if (failed) {
    return (
      <div role="alert" className="ui-alert-error flex flex-wrap items-center justify-between gap-3">
        <span>{t('howItWorks.numbers.failed')}</span>
        <button type="button" onClick={load} className="ui-btn-ghost">
          {t('howItWorks.numbers.retry')}
        </button>
      </div>
    );
  }
  if (!fees) {
    return <p role="status" className="ui-muted">{t('common.loading')}</p>;
  }
  if (!fees.enabled) {
    return <p className="ui-alert-info font-semibold">{t('money.terms.off')}</p>;
  }

  const rows = depositRows(fees.depositTiers);
  const plans = Array.isArray(fees.dealerPlans) ? fees.dealerPlans : [];
  const featuredFee = Number(fees.featuredFee) || 0;
  const vatRate = formatRate(fees.vatBps);

  return (
    <div className="space-y-5 text-sm text-ink-muted">
      <p>{t('money.terms.intro')}</p>

      {rows.length > 0 && (
        <table className="w-full border-collapse">
          <caption className="pb-2 text-start font-semibold text-ink">{t('money.terms.deposit')}</caption>
          <thead>
            <tr className="border-b border-white/10 text-xs text-ink-faint">
              <th scope="col" className="py-2 pe-3 text-start font-medium">{t('howItWorks.numbers.carPrice')}</th>
              <th scope="col" className="py-2 text-end font-medium">{t('howItWorks.numbers.deposit')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.kind}-${row.price}`} className="border-b border-white/5">
                <th scope="row" className="py-2 pe-3 text-start font-normal">
                  {row.kind === 'any'
                    ? t('howItWorks.numbers.priceAny')
                    : t(row.kind === 'above' ? 'howItWorks.numbers.priceAbove' : 'howItWorks.numbers.priceUpTo', {
                        price: formatMoney(row.price),
                      })}
                </th>
                <td className="py-2 text-end font-semibold text-ink">{formatMoney(row.deposit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <ul className="list-disc space-y-2 ps-5">
        <li>
          {hasCommission(fees.buyerCommission)
            ? t('money.terms.buyerCommission', commissionParams(fees.buyerCommission))
            : t('howItWorks.numbers.noBuyerCommission')}
        </li>
        <li>
          {hasCommission(fees.sellerCommission)
            ? t('money.terms.sellerCommission', commissionParams(fees.sellerCommission))
            : t('howItWorks.numbers.noSellerCommission')}
        </li>
        <li>{t('money.terms.cancellation')}</li>
        <li>{t('money.terms.deadline', { days: Number(fees.dealDeadlineDays) || 0 })}</li>
        <li>{t('howItWorks.numbers.secondChance', { count: Number(fees.secondChanceHours) || 0 })}</li>
        {featuredFee > 0 && <li>{t('howItWorks.numbers.featured', { amount: formatMoney(featuredFee) })}</li>}
      </ul>

      {plans.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold text-ink">{t('howItWorks.numbers.plans')}</h3>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {plans.map((plan) => (
              <li key={plan.id} className="min-w-0 space-y-1 rounded-xl border border-white/10 bg-surface-raised/60 p-4">
                <div className="break-words font-semibold text-ink"><bdi>{plan.name}</bdi></div>
                <div>{t('money.plan.price', { amount: formatMoney(plan.monthlyFee) })}</div>
                <div>{t('money.terms.sellerCommission', commissionParams(plan.sellerCommission))}</div>
                <div>{t('money.plan.featuredIncluded', { count: Number(plan.featuredPerMonth) || 0 })}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {vatRate && <p className="ui-muted">{t('howItWorks.numbers.vatNote', { rate: vatRate })}</p>}
    </div>
  );
}
