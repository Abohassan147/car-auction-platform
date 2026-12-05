import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

function EyeIcon({ off }) {
  return off ? (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M2 2l20 20" />
      <path d="M10.5 10.5a3 3 0 0 0 4.2 4.2" />
      <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a20.29 20.29 0 0 1-4.36 5.14" />
      <path d="M6.61 6.61A20.29 20.29 0 0 0 1 12s4 8 11 8a10.94 10.94 0 0 0 5.76-1.65" />
    </svg>
  ) : (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/**
 * Password input with the show/hide toggle, as used on the sign-in and sign-up forms.
 * The label names only the input (the toggle sits outside it and has its own name).
 *
 * @param {Object} props
 * @param {string} props.value
 * @param {Function} props.onChange - Receives the new string value.
 * @param {string} [props.label]
 * @param {string} [props.placeholder]
 * @param {boolean} [props.required]
 * @param {string} [props.autoComplete]
 * @param {boolean} [props.invalid] - Marks the input as the one in error.
 * @param {string} [props.describedBy] - id of the message that explains the error.
 */
export default function PasswordField({ value, onChange, label, placeholder, required = false, autoComplete, invalid = false, describedBy }) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const inputId = useId();
  return (
    <div className="text-sm font-medium">
      {label && <label htmlFor={inputId} className="block text-sm text-gray-600">{label}</label>}
      <div className="relative mt-1">
        <input
          id={inputId}
          type={show ? 'text' : 'password'}
          required={required}
          value={value}
          autoComplete={autoComplete}
          placeholder={placeholder}
          aria-label={label ? undefined : placeholder || t('auth.password')}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          // Important: the global input rule in index.css outranks a plain padding utility,
          // and without the room the toggle sits on top of a long password.
          className="w-full border rounded-lg px-3 py-2 !pe-14 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="button"
          onClick={() => setShow((prev) => !prev)}
          className="absolute inset-y-0 end-2 flex min-w-tap items-center justify-center gap-1 text-xs text-gray-500 hover:text-gray-700"
          aria-label={show ? t('a11y.shell.hidePassword') : t('a11y.shell.showPassword')}
        >
          <EyeIcon off={show} />
          <span>{show ? t('auth.hidePassword') : t('auth.showPassword')}</span>
        </button>
      </div>
    </div>
  );
}
