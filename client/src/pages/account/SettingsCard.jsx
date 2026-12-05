import React, { createContext, useContext, useId } from 'react';
import { INPUT_CLASS } from '../../constants/formStyles';

export const PRIMARY_BTN = 'min-h-tap rounded-lg bg-blue-600 px-4 py-2 text-white font-semibold transition disabled:opacity-60 disabled:cursor-not-allowed hover:bg-blue-700';
export const SECONDARY_BTN = 'min-h-tap rounded-lg border border-gray-300 px-4 py-2 text-gray-700 font-semibold hover:border-gray-400';

/** The id of the heading of the card a control sits in, so that "Change" can say what it changes. */
const CardTitleId = createContext(undefined);

/** Grey settings card with a small heading. */
export function SettingsCard({ title, children }) {
  const titleId = useId();
  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3">
      <h3 id={titleId} className="text-sm font-semibold text-gray-800">{title}</h3>
      <CardTitleId.Provider value={titleId}>{children}</CardTitleId.Provider>
    </div>
  );
}

/** "current value + Change" row shown while a setting's form is collapsed. */
export function ValueRow({ value, onChange, changeLabel }) {
  const titleId = useContext(CardTitleId);
  return (
    <div className="flex items-center justify-between rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700">
      <span>{value}</span>
      <button type="button" onClick={onChange} aria-describedby={titleId} className="text-blue-600 hover:text-blue-700 font-semibold">
        {changeLabel}
      </button>
    </div>
  );
}

/** Labelled input in the settings cards; `onChange` receives the string value. */
export function FieldInput({ label, onChange, ...inputProps }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-gray-700">{label}</label>
      <input id={id} {...inputProps} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS} />
    </div>
  );
}

/** Green/red status lines under a card's form. */
export function Feedback({ message, error }) {
  return (
    <>
      {message && <div role="status" className="text-sm text-green-700">{message}</div>}
      {error && <div role="alert" className="text-sm text-red-600">{error}</div>}
    </>
  );
}
