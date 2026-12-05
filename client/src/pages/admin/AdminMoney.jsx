import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorCode, getErrorMessage } from '../../utils/errorHandler';
import { formatMoney } from '../../utils/formatMoney';
import { AdminSection } from './AdminSections';
import {
  MAX_PLAN_ID_LENGTH,
  MAX_PLAN_NAME_LENGTH,
  MAX_PLANS,
  MAX_TIERS,
  fromForm,
  isDirty,
  newPlanRow,
  newTierRow,
  sortTierRows,
  toForm,
  validate,
} from './moneySettingsForm';

const KINDS = ['buyer_commission', 'seller_commission', 'buyer_cancellation', 'seller_cancellation', 'featured_listing', 'subscription'];
const COLUMNS = [
  { status: 'paid', tone: 'text-emerald-700' },
  { status: 'pending', tone: 'text-cyan-700' },
  { status: 'failed', tone: 'text-red-700' },
];
const SHEKEL = '₪';
const PERCENT = '%';

const TH = 'px-2 sm:px-3 py-2 text-start font-semibold';
const TD = 'px-2 sm:px-3 py-2 align-top';
const INPUT = 'w-full min-w-0 rounded-lg border bg-white px-3 py-1.5 text-sm font-normal text-slate-900';
const GROUP = 'rounded-xl border border-slate-100 p-3 space-y-3 min-w-0';
const NOTE = 'rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900';
const FAILURE = 'text-sm text-red-700 bg-red-50 border border-red-100 px-3 py-2 rounded break-words';
const PLAIN_BUTTON =
  'px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const REMOVE_BUTTON = 'min-h-tap sm:min-h-0 px-2 py-1.5 text-xs font-semibold text-red-600 hover:underline flex-shrink-0';
const TIER_ROW = 'grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 sm:gap-3 rounded-lg bg-slate-50 p-2';

/**
 * The summary rows as a table: one line per fee kind, one cell per status. Amounts are
 * added in agorot so that the totals do not drift.
 * @param {Array<{kind: string, status: string, fees: number, total: number}>} rows
 */
function summarize(rows) {
  const kinds = [...KINDS];
  const cells = {};
  for (const row of rows) {
    if (!kinds.includes(row.kind)) kinds.push(row.kind);
    const key = `${row.kind}:${row.status}`;
    const cell = cells[key] || (cells[key] = { fees: 0, agorot: 0 });
    cell.fees += Number(row.fees) || 0;
    cell.agorot += Math.round((Number(row.total) || 0) * 100);
  }
  const cell = (kind, status) => cells[`${kind}:${status}`] || { fees: 0, agorot: 0 };
  const total = (status) =>
    kinds.reduce(
      (sum, kind) => ({ fees: sum.fees + cell(kind, status).fees, agorot: sum.agorot + cell(kind, status).agorot }),
      { fees: 0, agorot: 0 }
    );
  return { kinds, cell, total };
}

/** A labelled input with its unit, and the hint and the complaint under it. */
function Field({ label, value, onChange, onBlur, error, hint, unit, inputMode = 'numeric', ltr = true, maxLength }) {
  const { t } = useTranslation();
  const id = useId();
  // Read after the label: the unit, then the complaint, then the hint.
  const describedBy = [unit && `${id}-unit`, error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="min-w-0 text-xs font-semibold text-slate-600">
      <label htmlFor={id} className="block text-xs font-semibold text-slate-600">{label}</label>
      <span className="mt-1 flex items-center gap-1.5">
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          inputMode={inputMode}
          dir={ltr ? 'ltr' : undefined}
          maxLength={maxLength}
          autoComplete="off"
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          className={`${INPUT} ${error ? 'border-red-400' : 'border-slate-200'}`}
        />
        {unit && <span id={`${id}-unit`} className="flex-shrink-0 font-normal text-slate-600">{unit}</span>}
      </span>
      {error && <span id={`${id}-error`} className="mt-1 block font-normal text-red-600">{t(error)}</span>}
      {hint && <span id={`${id}-hint`} className="mt-1 block font-normal text-slate-600">{hint}</span>}
    </div>
  );
}

/** Rate, minimum and maximum of one commission. */
function CommissionFields({ value, onChange, errors, path }) {
  const { t } = useTranslation();
  const set = (field) => (next) => onChange({ ...value, [field]: next });
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <Field
        label={t('admin.money.commission.rate')}
        unit={PERCENT}
        inputMode="decimal"
        value={value.rate}
        onChange={set('rate')}
        error={errors[`${path}.rate`]}
      />
      <Field label={t('admin.money.commission.min')} unit={SHEKEL} value={value.min} onChange={set('min')} error={errors[`${path}.min`]} />
      <Field label={t('admin.money.commission.max')} unit={SHEKEL} value={value.max} onChange={set('max')} error={errors[`${path}.max`]} />
    </div>
  );
}

const GroupTitle = ({ title, hint }) => (
  <div className="min-w-0">
    <h4 className="text-sm font-semibold">{title}</h4>
    {hint && <div className="text-xs text-slate-600">{hint}</div>}
  </div>
);

/** What was collected, what is being collected and what could not be, per kind of fee. */
function Summary({ rows }) {
  const { t } = useTranslation();
  const { kinds, cell, total } = useMemo(() => summarize(rows), [rows]);
  const waived = total('waived');
  const amount = (value, tone) => (
    <>
      <div className={`font-semibold ${value.fees ? tone : 'text-slate-600'}`}>{formatMoney(value.agorot / 100)}</div>
      <div className="text-[11px] text-slate-600">{t('admin.money.summary.count', { n: value.fees })}</div>
    </>
  );

  if (rows.length === 0) return <div className="text-sm text-slate-600">{t('admin.money.summary.empty')}</div>;
  return (
    <>
      <div className="overflow-x-auto w-full">
        <table className="w-full text-xs sm:text-sm">
          <caption className="sr-only">{t('a11y.pages.admin.money.summaryCaption')}</caption>
          <thead className="bg-slate-50 text-table-header">
            <tr>
              <th scope="col" className={TH}>{t('admin.money.summary.kind')}</th>
              {COLUMNS.map(({ status }) => (
                <th key={status} scope="col" className={TH}>{t(`admin.money.summary.${status}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {kinds.map((kind) => (
              <tr key={kind} className="border-b">
                <th scope="row" className={`${TD} text-start font-semibold`}>{t(`admin.money.kind.${kind}`, { defaultValue: kind })}</th>
                {COLUMNS.map(({ status, tone }) => (
                  <td key={status} className={TD}>{amount(cell(kind, status), tone)}</td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50">
              <th scope="row" className={`${TD} text-start font-bold`}>{t('admin.money.summary.total')}</th>
              {COLUMNS.map(({ status, tone }) => (
                <td key={status} className={TD}>{amount(total(status), tone)}</td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {waived.fees > 0 && (
        <div className="text-xs text-slate-600">
          {t('admin.money.summary.waived', { n: waived.fees, amount: formatMoney(waived.agorot / 100) })}
        </div>
      )}
    </>
  );
}

/**
 * Money on the admin dashboard (new server only): what the site collected so far, and
 * the fee schedule in force as a form: the deposit a bidder puts down, the
 * commissions, the deadlines of a deal, VAT, the featured listing fee and the dealer
 * plans. The whole schedule is saved at once; switching deposits and fees on or off
 * asks first. Loads by itself; renders nothing on the old server.
 */
export default function AdminMoney() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(null);
  const [provider, setProvider] = useState(null);
  const [form, setForm] = useState(null);
  const [summary, setSummary] = useState(null);
  const [missing, setMissing] = useState(false);
  // Failures are kept as they came and worded when shown, so that changing the
  // language never reloads the form under the administrator's edits.
  const [loadError, setLoadError] = useState(null);
  const [summaryError, setSummaryError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const uid = useId();

  const loadSettings = useCallback(async () => {
    try {
      const res = await backend.adminMoneySettings();
      setSettings(res.settings);
      setProvider(res.provider ?? null);
      setForm(toForm(res.settings));
      setLoadError(null);
    } catch (err) {
      if (err?.response?.status === 404) setMissing(true);
      else setLoadError(err);
    }
  }, []);

  const loadSummary = useCallback(async () => {
    try {
      const res = await backend.adminMoneySummary();
      setSummary(res?.rows || []);
      setSummaryError(null);
    } catch (err) {
      if (err?.response?.status === 404) setMissing(true);
      else setSummaryError(err);
    }
  }, []);

  useEffect(() => {
    loadSettings();
    loadSummary();
  }, [loadSettings, loadSummary]);

  const errors = useMemo(() => (form ? validate(form, { provider }) : {}), [form, provider]);
  const invalid = Object.keys(errors).length > 0;
  const dirty = Boolean(form && settings) && isDirty(form, settings);
  const canSave = dirty && !invalid && !saving;

  // The schedule is reloaded only while nothing was edited: a refresh never throws edits away.
  const refresh = () => {
    loadSummary();
    if (!settings || !dirty) loadSettings();
  };

  const edit = (change) => {
    setSaved(false);
    setConfirming(false);
    setSaveError(null);
    setForm(change);
  };
  const setField = (name) => (value) => edit((prev) => ({ ...prev, [name]: value }));
  const setTier = (index, field) => (value) =>
    edit((prev) => ({ ...prev, tiers: prev.tiers.map((tier, i) => (i === index ? { ...tier, [field]: value } : tier)) }));
  const setPlan = (index, field) => (value) =>
    edit((prev) => ({ ...prev, dealerPlans: prev.dealerPlans.map((plan, i) => (i === index ? { ...plan, [field]: value } : plan)) }));
  const sortTiers = () => setForm((prev) => ({ ...prev, tiers: sortTierRows(prev.tiers) }));

  const discard = () => {
    setForm(toForm(settings));
    setSaved(false);
    setConfirming(false);
    setSaveError(null);
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await backend.adminUpdateMoneySettings(fromForm(form));
      setSettings(res.settings);
      setForm(toForm(res.settings));
      setSaved(true);
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
      setConfirming(false);
    }
  };

  const submit = (e) => {
    e.preventDefault();
    if (!canSave || confirming) return;
    // Switching deposits and fees on or off changes what bidders must do: ask first.
    if (form.enabled !== settings.enabled) setConfirming(true);
    else save();
  };

  if (missing) return null;

  const saveErrorText = !saveError
    ? ''
    : getErrorCode(saveError) === 'PAYMENTS_UNAVAILABLE'
      ? t('admin.money.errors.noProvider')
      : getErrorMessage(saveError, t('admin.money.failedToSave'));

  return (
    <AdminSection
      id="money"
      title={t('admin.money.title')}
      description={t('admin.money.description')}
      action={<button type="button" onClick={refresh} className="min-h-tap sm:min-h-0 ms-3 text-xs font-semibold text-indigo-600 flex-shrink-0">{t('common.refresh')}</button>}
    >
      <div className="space-y-2 min-w-0">
        <h3 className="text-sm font-semibold">{t('admin.money.summary.title')}</h3>
        {summaryError && <div role="alert" className={FAILURE}>{getErrorMessage(summaryError, t('admin.money.summary.failedToLoad'))}</div>}
        {summary ? <Summary rows={summary} /> : !summaryError && <div role="status" className="text-sm text-slate-600">{t('common.loading')}</div>}
      </div>

      <h3 className="text-sm font-semibold pt-2">{t('admin.money.schedule')}</h3>
      {loadError && <div role="alert" className={FAILURE}>{getErrorMessage(loadError, t('admin.money.failedToLoad'))}</div>}
      {!form ? (
        !loadError && <div role="status" className="text-sm text-slate-600">{t('common.loading')}</div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-3 min-w-0">
          <div className={GROUP}>
            <div className="flex flex-wrap items-center gap-3">
              <label className={`relative inline-flex items-center gap-3 text-sm font-semibold min-w-0 ${!provider && !form.enabled ? '' : 'cursor-pointer'}`}>
                <input
                  type="checkbox"
                  role="switch"
                  checked={form.enabled}
                  disabled={!provider && !form.enabled}
                  onChange={(e) => setField('enabled')(e.target.checked)}
                  aria-invalid={errors.enabled ? 'true' : undefined}
                  aria-describedby={errors.enabled ? `${uid}-enabled-error` : undefined}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className="relative h-6 w-11 flex-shrink-0 rounded-full bg-slate-300 transition-colors peer-checked:bg-emerald-600 peer-disabled:opacity-50 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400 peer-focus-visible:ring-offset-2 after:absolute after:top-0.5 after:start-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-all peer-checked:after:start-[22px]"
                />
                <span className="min-w-0">{t('admin.money.enabled.label')}</span>
              </label>
              <span
                className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${form.enabled ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-slate-600 bg-slate-100 border-slate-200'}`}
              >
                {t(form.enabled ? 'admin.money.enabled.on' : 'admin.money.enabled.off')}
              </span>
            </div>
            <div className="text-xs text-slate-600">
              {provider ? (
                <>
                  {t('admin.money.enabled.provider')} <b dir="ltr">{provider}</b>
                </>
              ) : (
                t('admin.money.enabled.noProvider')
              )}
            </div>
            {provider === 'sandbox' && <div className={NOTE}>{t('admin.money.enabled.sandbox')}</div>}
            {!provider && <div className={NOTE}>{t('admin.money.enabled.noProviderWarning')}</div>}
            {errors.enabled && <div id={`${uid}-enabled-error`} className="text-xs text-red-600">{t(errors.enabled)}</div>}
          </div>

          <div className={GROUP}>
            <GroupTitle title={t('admin.money.tiers.title')} hint={t('admin.money.tiers.hint')} />
            <div className="space-y-2">
              {form.tiers.map((tier, index) => (
                <div key={tier.key} role="group" aria-label={t('a11y.pages.admin.money.tier', { number: index + 1 })} className={TIER_ROW}>
                  <Field
                    label={t('admin.money.tiers.upTo')}
                    unit={SHEKEL}
                    value={tier.upTo}
                    onChange={setTier(index, 'upTo')}
                    onBlur={sortTiers}
                    error={errors[`tiers.${index}.upTo`]}
                  />
                  <Field
                    label={t('admin.money.tiers.deposit')}
                    unit={SHEKEL}
                    value={tier.deposit}
                    onChange={setTier(index, 'deposit')}
                    error={errors[`tiers.${index}.deposit`]}
                  />
                  <button
                    type="button"
                    onClick={() => edit((prev) => ({ ...prev, tiers: prev.tiers.filter((row) => row.key !== tier.key) }))}
                    aria-label={t('a11y.pages.actionOn', { action: t('common.remove'), target: t('a11y.pages.admin.money.tier', { number: index + 1 }) })}
                    className={`${REMOVE_BUTTON} justify-self-start sm:mt-5 sm:self-start`}
                  >
                    {t('common.remove')}
                  </button>
                </div>
              ))}
              <div role="group" aria-labelledby={`${uid}-above`} className={TIER_ROW}>
                <div id={`${uid}-above`} className="text-xs font-semibold text-slate-600 sm:pt-7">{t('admin.money.tiers.above')}</div>
                <Field
                  label={t('admin.money.tiers.deposit')}
                  unit={SHEKEL}
                  value={form.openDeposit}
                  onChange={setField('openDeposit')}
                  error={errors.openDeposit}
                />
                <span aria-hidden="true" className={`${REMOVE_BUTTON} invisible hidden sm:block`}>{t('common.remove')}</span>
              </div>
            </div>
            {errors.tiers && <div className="text-xs text-red-600">{t(errors.tiers)}</div>}
            <button
              type="button"
              disabled={form.tiers.length + 1 >= MAX_TIERS}
              onClick={() => edit((prev) => ({ ...prev, tiers: [...prev.tiers, newTierRow()] }))}
              className={PLAIN_BUTTON}
            >
              {t('admin.money.tiers.add')}
            </button>
          </div>

          <div className={GROUP}>
            <GroupTitle title={t('admin.money.commission.title')} hint={t('admin.money.commission.hint')} />
            <div role="group" aria-labelledby={`${uid}-buyer`} className="space-y-1">
              <div id={`${uid}-buyer`} className="text-xs font-bold text-slate-700">{t('admin.money.commission.buyer')}</div>
              <CommissionFields value={form.buyerCommission} onChange={setField('buyerCommission')} errors={errors} path="buyerCommission" />
            </div>
            <div role="group" aria-labelledby={`${uid}-seller`} className="space-y-1">
              <div id={`${uid}-seller`} className="text-xs font-bold text-slate-700">{t('admin.money.commission.seller')}</div>
              <CommissionFields value={form.sellerCommission} onChange={setField('sellerCommission')} errors={errors} path="sellerCommission" />
            </div>
          </div>

          <div className={GROUP}>
            <GroupTitle title={t('admin.money.deadlines.title')} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field
                label={t('admin.money.deadlines.dealDays')}
                unit={t('admin.money.deadlines.days')}
                value={form.dealDeadlineDays}
                onChange={setField('dealDeadlineDays')}
                error={errors.dealDeadlineDays}
              />
              <Field
                label={t('admin.money.deadlines.secondChanceHours')}
                unit={t('admin.money.deadlines.hours')}
                value={form.secondChanceHours}
                onChange={setField('secondChanceHours')}
                error={errors.secondChanceHours}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={GROUP}>
              <GroupTitle title={t('admin.money.vat.title')} />
              <Field
                label={t('admin.money.vat.label')}
                unit={PERCENT}
                inputMode="decimal"
                value={form.vat}
                onChange={setField('vat')}
                error={errors.vat}
                hint={t('admin.money.vat.hint')}
              />
            </div>
            <div className={GROUP}>
              <GroupTitle title={t('admin.money.featured.title')} />
              <Field
                label={t('admin.money.featured.label')}
                unit={SHEKEL}
                value={form.featuredFee}
                onChange={setField('featuredFee')}
                error={errors.featuredFee}
                hint={t('admin.money.featured.hint')}
              />
            </div>
          </div>

          <div className={GROUP}>
            <GroupTitle title={t('admin.money.plans.title')} hint={t('admin.money.plans.hint')} />
            {form.dealerPlans.length === 0 && <div className="text-sm text-slate-600">{t('admin.money.plans.empty')}</div>}
            {form.dealerPlans.map((plan, index) => {
              const path = `dealerPlans.${index}`;
              const planName = plan.name.trim() || t('admin.money.plans.untitled');
              return (
                <div key={plan.key} role="group" aria-labelledby={`${uid}-plan-${plan.key}`} className="rounded-lg border border-slate-200 p-3 space-y-3 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div id={`${uid}-plan-${plan.key}`} className="text-sm font-semibold truncate min-w-0">{planName}</div>
                    <button
                      type="button"
                      onClick={() => edit((prev) => ({ ...prev, dealerPlans: prev.dealerPlans.filter((row) => row.key !== plan.key) }))}
                      aria-label={t('a11y.pages.actionOn', { action: t('admin.money.plans.remove'), target: planName })}
                      className={REMOVE_BUTTON}
                    >
                      {t('admin.money.plans.remove')}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field
                      label={t('admin.money.plans.name')}
                      inputMode="text"
                      ltr={false}
                      maxLength={MAX_PLAN_NAME_LENGTH}
                      value={plan.name}
                      onChange={setPlan(index, 'name')}
                      error={errors[`${path}.name`]}
                    />
                    <Field
                      label={t('admin.money.plans.id')}
                      inputMode="text"
                      maxLength={MAX_PLAN_ID_LENGTH}
                      value={plan.id}
                      onChange={setPlan(index, 'id')}
                      error={errors[`${path}.id`]}
                      hint={t('admin.money.plans.idHint')}
                    />
                    <Field
                      label={t('admin.money.plans.monthlyFee')}
                      unit={SHEKEL}
                      value={plan.monthlyFee}
                      onChange={setPlan(index, 'monthlyFee')}
                      error={errors[`${path}.monthlyFee`]}
                      hint={t('admin.money.plans.periodHint')}
                    />
                    <Field
                      label={t('admin.money.plans.featuredPerMonth')}
                      value={plan.featuredPerMonth}
                      onChange={setPlan(index, 'featuredPerMonth')}
                      error={errors[`${path}.featuredPerMonth`]}
                    />
                  </div>
                  <div role="group" aria-labelledby={`${uid}-plan-${plan.key}-commission`} className="space-y-1">
                    <div id={`${uid}-plan-${plan.key}-commission`} className="text-xs font-bold text-slate-700">{t('admin.money.plans.sellerCommission')}</div>
                    <CommissionFields
                      value={plan.sellerCommission}
                      onChange={setPlan(index, 'sellerCommission')}
                      errors={errors}
                      path={`${path}.sellerCommission`}
                    />
                  </div>
                </div>
              );
            })}
            {errors.dealerPlans && <div className="text-xs text-red-600">{t(errors.dealerPlans)}</div>}
            <button
              type="button"
              disabled={form.dealerPlans.length >= MAX_PLANS}
              onClick={() => edit((prev) => ({ ...prev, dealerPlans: [...prev.dealerPlans, newPlanRow()] }))}
              className={PLAIN_BUTTON}
            >
              {t('admin.money.plans.add')}
            </button>
          </div>

          {saveErrorText && <div role="alert" className={FAILURE}>{saveErrorText}</div>}

          {confirming && (
            <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2 text-sm text-amber-900">
              <div className="font-semibold">{t(form.enabled ? 'admin.money.confirm.on' : 'admin.money.confirm.off')}</div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={save}
                  className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-semibold disabled:opacity-60"
                >
                  {saving ? t('common.saving') : t(form.enabled ? 'admin.money.confirm.yesOn' : 'admin.money.confirm.yesOff')}
                </button>
                <button type="button" disabled={saving} onClick={() => setConfirming(false)} className={`${PLAIN_BUTTON} min-h-tap sm:min-h-0 bg-white`}>
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!canSave || confirming}
              className="min-h-tap px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold disabled:opacity-50"
            >
              {saving ? t('common.saving') : t('admin.money.save')}
            </button>
            <button
              type="button"
              disabled={!dirty || saving}
              onClick={discard}
              className="min-h-tap px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {t('admin.money.discard')}
            </button>
            {invalid ? (
              <span className="text-xs text-red-600">{t('admin.money.fixErrors')}</span>
            ) : saved && !dirty ? (
              <span role="status" className="text-xs font-semibold text-emerald-700">{t('admin.money.saved')}</span>
            ) : null}
          </div>
        </form>
      )}
    </AdminSection>
  );
}
