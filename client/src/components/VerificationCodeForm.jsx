import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The "enter the code we sent you" step every two-step flow ends with. Pair it with
 * hooks/useTwoStepVerification.js.
 *
 * @param {Object} props
 * @param {string} props.code
 * @param {Function} props.onCodeChange - Receives the string value.
 * @param {Function} props.onSubmit - Called on submit (event already prevented).
 * @param {boolean} [props.verifying]
 * @param {string} props.submitLabel
 * @param {string} [props.verifyingLabel]
 * @param {React.Ref} [props.inputRef]
 * @param {('light'|'dark')} [props.variant]
 */
export default function VerificationCodeForm({ code, onCodeChange, onSubmit, verifying = false, submitLabel, verifyingLabel, inputRef, variant = 'light' }) {
  const { t } = useTranslation();
  const inputClass = variant === 'dark'
    ? 'mt-1 w-full rounded-xl border border-white/10 bg-slate-800/70 px-3 py-3 text-white focus:outline-none focus:ring-2 focus:ring-cyan-400'
    : 'mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 focus:border-blue-500 focus:outline-none';
  const buttonClass = variant === 'dark'
    ? 'w-full px-4 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white font-semibold shadow-lg disabled:opacity-60'
    : 'w-full min-h-tap rounded-lg bg-blue-600 px-4 py-2 text-white font-semibold transition disabled:opacity-60 disabled:cursor-not-allowed hover:bg-blue-700';
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <label className="block">
        <span className={`block text-xs font-medium ${variant === 'dark' ? 'text-slate-300' : 'text-gray-700'}`}>{t('auth.verificationCode')}</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          className={inputClass}
          value={code}
          onChange={(e) => onCodeChange(e.target.value)}
          placeholder={t('account.codePlaceholder')}
        />
      </label>
      <button type="submit" disabled={!code.trim() || verifying} className={buttonClass}>
        {verifying ? (verifyingLabel || t('auth.verifying')) : submitLabel}
      </button>
    </form>
  );
}
