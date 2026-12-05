import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { noWheel } from '../../utils/numberInput';
import { formatLocalDateTime } from '../../utils/datetime';
import { INPUT_CLASS } from '../../constants/formStyles';

const LABEL = 'block text-sm text-slate-800 dark:text-slate-100';
const SECTION = 'rounded-xl border border-slate-200 dark:border-slate-600 bg-white/80 dark:bg-slate-900/80 text-slate-900 dark:text-slate-50 p-4 md:p-5';

/** A section card with heading and description. */
export function FormSection({ title, description, children, className = '' }) {
  return (
    <div className={`space-y-4 ${SECTION} ${className}`}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{title}</h2>
        <p className="text-sm text-slate-800 dark:text-slate-100 font-medium mt-0.5">{description}</p>
      </div>
      {children}
    </div>
  );
}

/** Labelled field; the hint renders under the control. */
export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className={LABEL}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-500 dark:text-slate-300">{hint}</span>}
    </label>
  );
}

/**
 * Plate input with the verify button and the verified badge. The label names the
 * input alone (the button is outside it), and the error is tied to the input.
 */
export function PlateVerifyField({ value, onChange, onVerify, checking, verified, error }) {
  const { t } = useTranslation();
  const inputId = useId();
  const errorId = `${inputId}-error`;
  return (
    <div className="block text-sm font-medium">
      <label htmlFor={inputId} className={LABEL}>{t('createAuction.plateNumber')}</label>
      <div className="flex gap-2 mt-1 items-center flex-wrap">
        <input
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          placeholder={t('createAuction.platePlaceholder')}
          className="w-full min-w-0 flex-1 border rounded-lg px-3 py-2 bg-white dark:bg-gray-800 text-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
        />
        <button type="button" onClick={onVerify} disabled={checking} className="min-h-tap px-3 py-2 rounded-lg bg-gray-900 text-white flex items-center gap-2 disabled:opacity-60 shrink-0">
          {checking && <span aria-hidden="true" className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />}
          <span>{checking ? t('createAuction.verifyingPlate') : t('createAuction.verify')}</span>
        </button>
        {/* Always in the page, so the badge is read out when it appears. */}
        <span role="status">
          {verified && (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400">
              {t('createAuction.governmentVerified')}
            </span>
          )}
        </span>
      </div>
      {error && <p id={errorId} role="alert" className="mt-1 text-sm text-red-600 dark:text-red-300 font-medium">{error}</p>}
    </div>
  );
}

/**
 * The vehicle fields. Registry-filled fields are read-only and say so.
 * @param {Object} props
 * @param {object} props.car
 * @param {Function} props.setCar
 * @param {object} props.lockedFields
 * @param {Function} props.handleCarChange - (field) => onChange handler.
 * @param {object[]} props.categories
 */
export function CarDetailsFields({ car, setCar, lockedFields, handleCarChange, categories }) {
  const { t } = useTranslation();
  const lockHint = (field) => (lockedFields[field] ? t('createAuction.filledFromAPI') : undefined);
  const lockClass = (field) => (lockedFields[field] ? 'bg-gray-100 text-gray-700' : '');
  const text = (field, label, extra = {}) => (
    <Field label={label} hint={lockHint(field)}>
      <input
        value={car[field]}
        onChange={handleCarChange(field)}
        readOnly={lockedFields[field]}
        className={`${INPUT_CLASS} ${lockClass(field)}`}
        {...extra}
      />
    </Field>
  );
  const registry = (field, label) => (
    <Field label={label} hint={car.governmentalMeta?.[field] ? t('createAuction.fromAPI') : t('createAuction.notProvidedByAPI')}>
      <input value={car.governmentalMeta?.[field] || ''} readOnly disabled placeholder={t('createAuction.notProvidedByAPI')} className={`${INPUT_CLASS} bg-gray-100 text-gray-700 cursor-not-allowed`} />
    </Field>
  );
  return (
    <>
      <Field label={t('createAuction.category')}>
        <select value={car.categoryId} onChange={(e) => setCar((prev) => ({ ...prev, categoryId: e.target.value }))} required className={INPUT_CLASS}>
          <option value="">{t('createAuction.select')}</option>
          {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
        </select>
      </Field>
      {text('make', t('createAuction.brand'), { required: true })}
      {text('kinuyMishari', t('createAuction.modelName'))}
      {text('year', t('createAuction.year'), { type: 'text', inputMode: 'numeric', required: true })}
      <Field label={t('createAuction.mileage')}>
        <input type="number" ref={noWheel} value={car.mileage} onChange={(e) => setCar((prev) => ({ ...prev, mileage: e.target.value }))} className={INPUT_CLASS} />
      </Field>
      {text('color', t('createAuction.color'))}
      {text('fuelType', t('createAuction.fuelType'))}
      {text('vin', t('createAuction.vin'))}
      {text('model', t('createAuction.modelCode'), { required: true })}
      <Field label={t('createAuction.hand')}>
        <input type="number" ref={noWheel} min="1" max="10" value={car.hand} onChange={handleCarChange('hand')} className={INPUT_CLASS} />
      </Field>
      <Field label={t('createAuction.description')} className="md:col-span-2">
        <textarea value={car.description} onChange={(e) => setCar((prev) => ({ ...prev, description: e.target.value }))} rows="3" className={INPUT_CLASS} />
      </Field>
      {/* Vehicle registration data comes from the government API and is never manually editable. */}
      {registry('ownership', t('createAuction.ownership'))}
      {registry('licenseValidUntil', t('createAuction.licenseValidUntil'))}
    </>
  );
}

/**
 * Start time, duration and the schedule preview.
 * @param {Object} props
 * @param {object} props.schedule - From useAuctionSchedule.
 */
export function ScheduleFields({ schedule }) {
  const { t } = useTranslation();
  const {
    durationParts, setDurationPart, durationMinutes, durationLabel, durationInvalid,
    startImmediately, startAtInvalid, startAtInputValue, minStartAtInput,
    effectiveStartAtDate, endsAtDate, handleStartAtChange, handleStartImmediatelyChange,
  } = schedule;
  const fieldId = useId();
  const durationInput = (field, label, max) => (
    <label className="block">
      <span className="text-xs text-slate-800 dark:text-slate-100">{label}</span>
      <input type="number" ref={noWheel} min="0" max={max} value={durationParts[field]} onChange={setDurationPart(field, max)} className={INPUT_CLASS} />
    </label>
  );
  return (
    <>
      <div className="block">
        <label htmlFor={`${fieldId}-start`} className={LABEL}>{t('createAuction.startTime')}</label>
        <input
          id={`${fieldId}-start`}
          type="datetime-local"
          value={startAtInputValue}
          min={minStartAtInput}
          onChange={handleStartAtChange}
          readOnly={startImmediately}
          aria-invalid={startAtInvalid ? true : undefined}
          aria-describedby={startAtInvalid ? `${fieldId}-start-error` : undefined}
          className={INPUT_CLASS}
        />
        <label className="mt-2 inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
          <input type="checkbox" checked={startImmediately} onChange={handleStartImmediatelyChange} />
          <span>{t('createAuction.startImmediately')}</span>
        </label>
        {startAtInvalid && <div id={`${fieldId}-start-error`} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-300">{t('createAuction.startTimeInvalid')}</div>}
      </div>
      <div role="group" aria-labelledby={`${fieldId}-duration`} className="block md:col-span-2">
        <span id={`${fieldId}-duration`} className={LABEL}>{t('createAuction.duration')}</span>
        <div className="mt-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
          {durationInput('days', t('createAuction.days'))}
          {durationInput('hours', t('createAuction.hours'), 23)}
          {durationInput('minutes', t('createAuction.minutes'), 59)}
        </div>
        <div className="mt-2 text-xs text-slate-700 dark:text-slate-300">{t('createAuction.totalDuration', { duration: durationLabel })}</div>
        {durationInvalid && <div role="alert" className="mt-1 text-xs text-red-600 dark:text-red-300">{t('createAuction.durationInvalid')}</div>}
      </div>
      <div className="md:col-span-2 border rounded-lg bg-gray-50 px-4 py-3 text-sm text-gray-700">
        <div className="font-semibold text-gray-800">{t('createAuction.schedulePreview')}</div>
        <div className="mt-2 flex flex-col gap-1">
          <div><span className="font-semibold">{t('createAuction.starts')}</span> {formatLocalDateTime(effectiveStartAtDate) || '--'}</div>
          <div><span className="font-semibold">{t('createAuction.ends')}</span> {durationMinutes > 0 ? formatLocalDateTime(endsAtDate) : '--'}</div>
        </div>
      </div>
    </>
  );
}
