import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import SectionTag from '../components/SectionTag';
import { backend } from '../services/backend';
import { getErrorCode } from '../utils/errorHandler';
import { formatMoney } from '../utils/formatMoney';
import { formatDateTime } from '../utils/formatTime';
import { moneyErrorMessage } from '../utils/moneyErrors';
import usePageTitle from '../hooks/usePageTitle';

const PANEL = 'rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-4 sm:p-6 space-y-4 min-w-0';
const INPUT =
  'w-full rounded-xl border border-white/10 bg-slate-800/70 px-3 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-cyan-400';
const FEE_TONE = {
  paid: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  pending: 'bg-cyan-500/20 text-cyan-100 border-cyan-400/40',
  failed: 'bg-red-500/20 text-red-200 border-red-400/40',
  waived: 'bg-slate-500/20 text-slate-200 border-slate-400/40',
};

const SMALL_BTN = 'min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition disabled:opacity-60';
const FEES_PANEL_ID = 'billing-fees';
/** The refusals that are about the card itself: the card number field is then marked as the one to fix. */
const CARD_ERRORS = ['CARD_DECLINED', 'INSUFFICIENT_FUNDS', 'INVALID_CARD'];

const percent = (rule) => `${(rule.rateBps / 100).toLocaleString('en-US')}%`;

/**
 * Refusals about dealer plans. They are worded under money.errors like the others,
 * but moneyErrorMessage only words the codes on its own list.
 */
const PLAN_ERRORS = ['DEALERS_ONLY', 'ALREADY_SUBSCRIBED', 'PLAN_NOT_AVAILABLE', 'NO_SUBSCRIPTION'];

function planErrorMessage(err, t, fallback) {
  const code = getErrorCode(err);
  return PLAN_ERRORS.includes(code) ? t(`money.errors.${code}`) : moneyErrorMessage(err, t, fallback);
}

/** Takes the reader to the fees list, where an unpaid fee has its Pay button. */
function ToFees() {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => document.getElementById(FEES_PANEL_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
      className="font-semibold underline"
    >
      {t('money.plan.toFees')}
    </button>
  );
}

/**
 * The dealer plan: the one the user has (when it renews or ends, what is left of it,
 * stopping the renewal), or the plans a verified dealer can take. A plan is charged
 * to the card in use when it starts and every 30 days after.
 *
 * @param {Object} props
 * @param {Array} props.plans - `terms.dealerPlans`.
 * @param {object|null} props.subscription
 * @param {boolean} props.canSubscribe
 * @param {boolean} props.feeRefused - A plan fee is waiting in the fees list to be paid.
 * @param {Function} props.onChanged - Loads the page again.
 */
function DealerPlan({ plans, subscription, canSubscribe, feeRefused, onChanged }) {
  const { t, i18n } = useTranslation();
  const [confirm, setConfirm] = useState(null); // { planId } | { stop: true } | null
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null); // { text, unpaid? }
  const uid = useId();
  const stopButton = useRef(null);
  const day = (value) => formatDateTime(value, i18n.language, { dateStyle: 'medium' });

  /** Runs one request; `action` resolves to the notice to show when it worked. */
  const act = async (action) => {
    setBusy(true);
    setError('');
    setNotice(null);
    try {
      setNotice(await action());
      setConfirm(null);
    } catch (err) {
      setError(planErrorMessage(err, t, t('money.plan.failed')));
    } finally {
      await onChanged();
      setBusy(false);
    }
  };

  const take = (plan) =>
    act(async () => {
      const { fee } = await backend.subscribe(plan.id);
      // The plan exists either way; a refused card leaves its fee in the fees list.
      if (fee?.status === 'failed') return { text: t('money.plan.startedUnpaid'), unpaid: true };
      return { text: t(fee?.status === 'paid' ? 'money.plan.started' : 'money.plan.startedPending') };
    });

  const setRenewal = (renew) =>
    act(async () => {
      const res = await backend.setSubscriptionRenewal(renew);
      const date = day(res?.subscription?.periodEnd || subscription.periodEnd);
      return { text: t(renew ? 'money.plan.resumed' : 'money.plan.stopped', { date }) };
    });

  return (
    <div className={PANEL}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-white">{t('money.plan.title')}</h2>
        <p className="text-sm text-slate-400">{t('money.plan.intro')}</p>
      </div>

      {notice && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm ${
            notice.unpaid ? 'border-amber-300/40 bg-amber-400/10 text-amber-100' : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
          }`}
        >
          {notice.text}
        </div>
      )}
      {error && <div role="alert" className="text-sm text-red-400">{error}</div>}

      {subscription ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-white font-semibold break-words">{subscription.name}</div>
              {subscription.monthlyFee != null && (
                <div className="text-sm text-slate-300">{t('money.plan.price', { amount: formatMoney(subscription.monthlyFee) })}</div>
              )}
              <div className="text-xs text-slate-400">
                {t(subscription.renews ? 'money.plan.renewsOn' : 'money.plan.endsOn', { date: day(subscription.periodEnd) })}
              </div>
              <div className="text-xs text-slate-400">{t('money.plan.featuredLeft', { count: subscription.featuredLeft })}</div>
            </div>
            {subscription.renews ? (
              <button
                ref={stopButton}
                type="button"
                disabled={busy}
                aria-expanded={Boolean(confirm?.stop)}
                onClick={() => setConfirm(confirm?.stop ? null : { stop: true })}
                className={`${SMALL_BTN} border border-red-400/40 text-red-200 hover:bg-red-500/10`}
              >
                {t('money.plan.stop')}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRenewal(true)}
                className={`${SMALL_BTN} border border-white/15 text-slate-100 hover:bg-white/10`}
              >
                {t('money.plan.resume')}
              </button>
            )}
          </div>

          {!subscription.active && (
            <div
              role="alert"
              className={`rounded-xl border px-4 py-3 text-sm font-semibold ${
                feeRefused ? 'border-red-400/40 bg-red-500/15 text-red-100' : 'border-amber-300/40 bg-amber-400/10 text-amber-100'
              }`}
            >
              {feeRefused ? (
                <>
                  {t('money.plan.unpaid')} <ToFees />
                </>
              ) : (
                t(subscription.monthlyFee == null ? 'money.plan.withdrawn' : 'money.plan.collecting')
              )}
            </div>
          )}

          {confirm?.stop && subscription.renews && (
            <div
              role="group"
              aria-labelledby={`${uid}-stop-title`}
              aria-describedby={`${uid}-stop-body`}
              className="rounded-xl border border-red-400/40 bg-red-500/10 p-4 space-y-3 text-sm text-red-50"
            >
              <div id={`${uid}-stop-title`} className="font-semibold">{t('money.plan.stopTitle')}</div>
              <div id={`${uid}-stop-body`}>{t('money.plan.stopBody', { date: day(subscription.periodEnd) })}</div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => setRenewal(false)} className={`${SMALL_BTN} bg-red-600 text-white`}>
                  {busy ? t('common.saving') : t('money.plan.stopYes')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirm(null);
                    stopButton.current?.focus();
                  }}
                  className={`${SMALL_BTN} border border-white/20 text-white`}
                >
                  {t('money.plan.stopNo')}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : canSubscribe ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {plans.map((plan) => (
            <div key={plan.id} className="rounded-2xl border border-white/10 bg-slate-800/60 p-4 space-y-3 min-w-0">
              <div>
                <h3 className="text-white font-semibold break-words">{plan.name}</h3>
                <div className="text-2xl font-extrabold text-cyan-200">{formatMoney(plan.monthlyFee)}</div>
                <div className="text-xs text-slate-400">{t('money.plan.period')}</div>
              </div>
              <ul className="space-y-1 text-xs text-slate-300">
                <li>
                  {t('money.terms.sellerCommission', {
                    rate: percent(plan.sellerCommission),
                    min: formatMoney(plan.sellerCommission.min),
                    max: formatMoney(plan.sellerCommission.max),
                  })}
                </li>
                <li>{t('money.plan.featuredIncluded', { count: plan.featuredPerMonth })}</li>
              </ul>
              {confirm?.planId === plan.id ? (
                <div className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 p-3 space-y-2 text-sm text-cyan-50">
                  <div className="font-semibold">{t('money.plan.confirmTitle', { name: plan.name })}</div>
                  <div className="text-xs">{t('money.plan.confirmBody', { amount: formatMoney(plan.monthlyFee) })}</div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => take(plan)}
                      className={`${SMALL_BTN} bg-gradient-to-r from-cyan-500 to-blue-600 text-white`}
                    >
                      {busy ? t('common.saving') : t('money.plan.confirmYes')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirm(null)} className={`${SMALL_BTN} border border-white/20 text-white`}>
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm({ planId: plan.id })}
                  className="w-full min-h-tap px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold disabled:opacity-60"
                >
                  {t('money.plan.take')}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-sm text-slate-300">
          {t('money.plan.dealersOnly')}{' '}
          <Link to="/verification" className="font-semibold text-cyan-300 hover:underline">{t('money.plan.getVerified')}</Link>
        </div>
      )}
    </div>
  );
}

/**
 * The card form of the stand-in payment provider. It exists only in test mode and
 * takes test numbers only: with a real provider this step is the provider's own page.
 */
function TestCardForm({ testCards, onAdded }) {
  const { t } = useTranslation();
  const [number, setNumber] = useState('');
  const [expMonth, setExpMonth] = useState('12');
  const [expYear, setExpYear] = useState(String(new Date().getFullYear() + 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cardRefused, setCardRefused] = useState(false);
  const uid = useId();

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setCardRefused(false);
    try {
      const { setupToken } = await backend.tokenizeTestCard({ number, expMonth: Number(expMonth), expYear: Number(expYear) });
      await backend.addPaymentMethod(setupToken);
      setNumber('');
      await onAdded();
    } catch (err) {
      setError(moneyErrorMessage(err, t, t('money.cardFailed')));
      setCardRefused(CARD_ERRORS.includes(getErrorCode(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl border border-amber-300/30 bg-amber-400/5 p-4">
      <h3 className="text-sm font-semibold text-amber-100">{t('money.testMode')}</h3>
      <p className="text-xs text-slate-300">{t('money.testModeHint')}</p>
      <div className="flex flex-wrap gap-2">
        {testCards.map((card) => (
          <button
            key={card.number}
            type="button"
            onClick={() => setNumber(card.number)}
            className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10 text-start"
          >
            <span className="font-mono" dir="ltr">{card.number}</span>
            <span className="block text-[11px] text-slate-400">{t(`money.testCard.${card.number}`, { defaultValue: card.note })}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-[1fr,90px,110px] gap-3">
        <label className="block text-sm text-slate-300">
          {t('money.cardNumber')}
          <input
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            dir="ltr"
            aria-invalid={cardRefused ? 'true' : undefined}
            aria-describedby={error ? `${uid}-error` : undefined}
            className={`${INPUT} mt-1 font-mono`}
            placeholder="4242 4242 4242 4242"
            required
          />
        </label>
        <label className="block text-sm text-slate-300">
          {t('money.expMonth')}
          <input value={expMonth} onChange={(e) => setExpMonth(e.target.value)} inputMode="numeric" dir="ltr" className={`${INPUT} mt-1`} required />
        </label>
        <label className="block text-sm text-slate-300">
          {t('money.expYear')}
          <input value={expYear} onChange={(e) => setExpYear(e.target.value)} inputMode="numeric" dir="ltr" className={`${INPUT} mt-1`} required />
        </label>
      </div>
      {error && <div id={`${uid}-error`} role="alert" className="text-sm text-red-400">{error}</div>}
      <button disabled={busy} className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white font-semibold disabled:opacity-60">
        {busy ? t('common.saving') : t('money.addCard')}
      </button>
    </form>
  );
}

/**
 * Payments page (route: /billing, protected; new server only). The user's cards, what
 * they owe or paid the marketplace, the receipts, and the fee schedule in force.
 * The price of a car is never paid here: that goes from buyer to seller directly.
 */
export default function Billing() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  usePageTitle(t('money.title'));

  const load = useCallback(async () => {
    try {
      setData(await backend.payments());
      setError('');
    } catch (err) {
      setError(moneyErrorMessage(err, t, t('money.failedToLoad')));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const run = async (id, action) => {
    setBusyId(id);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(moneyErrorMessage(err, t, t('account.somethingWentWrong')));
    } finally {
      await load();
      setBusyId(null);
    }
  };

  if (!data) {
    return <div role={error ? 'alert' : 'status'} className="py-10 text-center text-sm text-slate-300">{error || t('common.loading')}</div>;
  }
  const { terms, methods, fees, invoices, provider, testCards, unpaid } = data;
  const dealerPlans = Array.isArray(terms.dealerPlans) ? terms.dealerPlans : [];

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-4xl mx-auto space-y-6">
      <div className="space-y-2">
        <SectionTag label={t('nav.billing')} />
        <h1 className="text-3xl font-bold text-white">{t('money.title')}</h1>
        <p className="text-slate-400 text-sm">{t('money.subtitle')}</p>
      </div>

      {unpaid > 0 && (
        <div role="alert" className="rounded-xl border border-red-400/40 bg-red-500/15 px-4 py-3 text-sm font-semibold text-red-100">
          {t('money.unpaidBanner')}
        </div>
      )}
      {error && <div role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl p-3">{error}</div>}

      <div className={PANEL}>
        <h2 className="text-lg font-semibold text-white">{t('money.cards')}</h2>
        {methods.length === 0 ? (
          <div className="text-sm text-slate-400">{t('money.noCards')}</div>
        ) : (
          <ul className="divide-y divide-white/5">
            {methods.map((card) => {
              const cardName = t('a11y.pages.billing.card', { brand: card.brand, last4: card.last4 });
              return (
              <li key={card.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-white font-semibold">
                    {card.brand} <span dir="ltr">•••• {card.last4}</span>
                    {card.isDefault && (
                      <span className="ms-2 px-2 py-0.5 rounded-full border border-emerald-400/40 bg-emerald-500/20 text-emerald-200 text-[11px] font-semibold">
                        {t('money.defaultCard')}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400" dir="ltr">{String(card.expMonth).padStart(2, '0')}/{card.expYear}</div>
                </div>
                <div className="flex gap-2">
                  {!card.isDefault && (
                    <button
                      type="button"
                      disabled={busyId === card.id}
                      onClick={() => run(card.id, () => backend.setDefaultPaymentMethod(card.id))}
                      aria-label={t('a11y.pages.actionOn', { action: t('money.makeDefault'), target: cardName })}
                      className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg border border-white/15 text-xs font-semibold text-slate-100 hover:bg-white/10 disabled:opacity-60"
                    >
                      {t('money.makeDefault')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === card.id}
                    onClick={() => run(card.id, () => backend.removePaymentMethod(card.id))}
                    aria-label={t('a11y.pages.actionOn', { action: t('common.remove'), target: cardName })}
                    className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg border border-red-400/40 text-xs font-semibold text-red-200 hover:bg-red-500/10 disabled:opacity-60"
                  >
                    {t('common.remove')}
                  </button>
                </div>
              </li>
              );
            })}
          </ul>
        )}
        {provider === 'sandbox' ? (
          <TestCardForm testCards={testCards} onAdded={load} />
        ) : provider ? null : (
          <div className="text-sm text-slate-400">{t('money.noProvider')}</div>
        )}
      </div>

      <div className={PANEL}>
        <h2 className="text-lg font-semibold text-white">{t('money.terms.title')}</h2>
        {!terms.enabled ? (
          <div className="text-sm text-slate-400">{t('money.terms.off')}</div>
        ) : (
          <div className="space-y-3 text-sm text-slate-300">
            <p>{t('money.terms.intro')}</p>
            <div>
              <div className="font-semibold text-white">{t('money.terms.deposit')}</div>
              <ul className="mt-1 space-y-0.5 text-xs">
                {[...terms.depositTiers]
                  .sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity))
                  .map((tier) => (
                    <li key={String(tier.upTo)}>
                      {tier.upTo === null
                        ? t('money.terms.tierAbove', { deposit: formatMoney(tier.deposit) })
                        : t('money.terms.tierUpTo', { price: formatMoney(tier.upTo), deposit: formatMoney(tier.deposit) })}
                    </li>
                  ))}
              </ul>
            </div>
            <ul className="space-y-1 text-xs">
              <li>
                {t('money.terms.buyerCommission', {
                  rate: percent(terms.buyerCommission),
                  min: formatMoney(terms.buyerCommission.min),
                  max: formatMoney(terms.buyerCommission.max),
                })}
              </li>
              <li>
                {t('money.terms.sellerCommission', {
                  rate: percent(terms.sellerCommission),
                  min: formatMoney(terms.sellerCommission.min),
                  max: formatMoney(terms.sellerCommission.max),
                })}
              </li>
              <li>{t('money.terms.cancellation')}</li>
              <li>{t('money.terms.deadline', { days: terms.dealDeadlineDays })}</li>
            </ul>
          </div>
        )}
      </div>

      {terms.enabled && dealerPlans.length > 0 && (
        <DealerPlan
          plans={dealerPlans}
          subscription={data.subscription || null}
          canSubscribe={Boolean(data.canSubscribe)}
          feeRefused={fees.some((fee) => fee.kind === 'subscription' && fee.status === 'failed')}
          onChanged={load}
        />
      )}

      <div id={FEES_PANEL_ID} className={PANEL}>
        <h2 className="text-lg font-semibold text-white">{t('money.fees')}</h2>
        {fees.length === 0 ? (
          <div className="text-sm text-slate-400">{t('money.noFees')}</div>
        ) : (
          <ul className="divide-y divide-white/5">
            {fees.map((fee) => (
              <li key={fee.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-white text-sm font-semibold">{t(`money.feeKind.${fee.kind}`)}</div>
                  <div className="text-xs text-slate-400">{formatDateTime(fee.createdAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}</div>
                  {fee.status === 'failed' && <div className="text-xs text-red-300 mt-0.5">{t('money.feeFailedHint')}</div>}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-white font-bold">{formatMoney(fee.amount)}</span>
                  <span className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold ${FEE_TONE[fee.status]}`}>
                    {t(`money.feeStatus.${fee.status}`)}
                  </span>
                  {fee.status === 'failed' && (
                    <button
                      type="button"
                      disabled={busyId === fee.id}
                      onClick={() => run(fee.id, () => backend.payFee(fee.id))}
                      aria-label={t('a11y.pages.actionOn', { action: t('money.payNow'), target: `${t(`money.feeKind.${fee.kind}`)}, ${formatMoney(fee.amount)}` })}
                      className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg bg-white text-slate-900 text-xs font-semibold disabled:opacity-60"
                    >
                      {t('money.payNow')}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={PANEL}>
        <h2 className="text-lg font-semibold text-white">{t('money.receipts')}</h2>
        {invoices.length === 0 ? (
          <div className="text-sm text-slate-400">{t('money.noReceipts')}</div>
        ) : (
          <ul className="divide-y divide-white/5 text-sm">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-white font-semibold">
                    {t('money.receiptNumber', { number: invoice.number })}
                  </div>
                  <div className="text-xs text-slate-400">
                    {formatDateTime(invoice.issuedAt, i18n.language, { dateStyle: 'medium' })}
                  </div>
                </div>
                <div className="text-end">
                  <div className="text-white font-bold">{formatMoney(invoice.total)}</div>
                  <div className="text-xs text-slate-400">{t('money.includesVat', { vat: formatMoney(invoice.vat) })}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-slate-400">{t('money.receiptsNote')}</p>
      </div>
    </section>
  );
}
