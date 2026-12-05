import React, { useId } from 'react';
import { INPUT_CLASS } from '../constants/formStyles';


/**
 * Label plus input for the light-surface forms (sign in, sign up, reset, account).
 * Any input attribute passes through; `onChange` receives the string value. The label
 * is tied to the input by id, and the hint and the error are announced with it.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {Function} props.onChange
 * @param {string} [props.hint] - Small text under the input.
 * @param {string} [props.error] - This field's own error: shown under it and marks it invalid.
 * @param {string} [props.className] - Extra classes for the input.
 */
export default function FormField({ label, hint, error, onChange, className = '', id, 'aria-describedby': describedBy, ...inputProps }) {
  const autoId = useId();
  const inputId = id || autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  return (
    <div className="text-sm font-medium">
      <label htmlFor={inputId} className="block text-sm text-gray-600">{label}</label>
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        {...inputProps}
        aria-describedby={[describedBy, hintId, errorId].filter(Boolean).join(' ') || undefined}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT_CLASS} ${className}`}
      />
      {hint && <span id={hintId} className="text-xs text-gray-500">{hint}</span>}
      {error && <span id={errorId} role="alert" className="block text-xs text-red-700">{error}</span>}
    </div>
  );
}

/** The primary submit button those forms share. */
export function SubmitButton({ children, className = '', ...props }) {
  return (
    <button
      type="submit"
      {...props}
      className={`btn-shine w-full min-h-tap py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus-visible:outline-blue-700 transition disabled:opacity-60 ${className}`}
    >
      {children}
    </button>
  );
}
