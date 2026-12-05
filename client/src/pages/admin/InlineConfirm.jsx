import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const TONES = {
  danger: { box: 'border-red-200 bg-red-50 text-red-900', button: 'bg-red-600 text-white hover:bg-red-700' },
  neutral: { box: 'border-indigo-200 bg-indigo-50 text-slate-900', button: 'bg-indigo-600 text-white hover:bg-indigo-700' },
};
const BUTTON = 'min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-60';

/**
 * A question asked in place, in the row or section whose button was pressed, instead
 * of a browser dialog: what will happen, a button that does it and one that does not.
 * Focus moves to the question when it appears, so a screen reader reads it, and goes
 * back to the button that asked once it is gone.
 *
 * @param {Object} props
 * @param {string} props.title - The question, naming what it is about.
 * @param {string} [props.body] - What will happen, in plain words.
 * @param {string} props.confirmLabel
 * @param {Function} props.onConfirm - Receives the note ('' when none is asked for).
 * @param {Function} props.onCancel
 * @param {boolean} [props.busy]
 * @param {('danger'|'neutral')} [props.tone]
 * @param {string} [props.noteLabel] - When given, a note can be typed and is handed to onConfirm.
 * @param {string} [props.className]
 */
export default function InlineConfirm({ title, body, confirmLabel, onConfirm, onCancel, busy = false, tone = 'danger', noteLabel, className = '' }) {
  const { t } = useTranslation();
  const id = useId();
  const box = useRef(null);
  const opener = useRef(null);
  const [note, setNote] = useState('');
  const look = TONES[tone] || TONES.danger;

  useEffect(() => {
    if (!opener.current) opener.current = document.activeElement;
    box.current?.focus();
    return () => {
      // Only when focus was left nowhere: a click elsewhere keeps what it focused.
      const from = opener.current;
      const active = document.activeElement;
      if (from instanceof HTMLElement && from.isConnected && (!active || active === document.body)) from.focus();
    };
  }, []);

  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-labelledby={`${id}-title`}
      aria-describedby={body ? `${id}-body` : undefined}
      className={`rounded-xl border p-3 space-y-2 text-sm text-start whitespace-normal ${look.box} ${className}`}
    >
      <div id={`${id}-title`} className="font-semibold break-words">{title}</div>
      {body && <div id={`${id}-body`}>{body}</div>}
      {noteLabel && (
        <div>
          <label htmlFor={`${id}-note`} className="block text-xs font-semibold text-slate-700">{noteLabel}</label>
          <input
            id={`${id}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || busy) return;
              e.preventDefault();
              onConfirm(note);
            }}
            disabled={busy}
            autoComplete="off"
            className="mt-1 block w-full px-3 py-1.5 text-sm"
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => onConfirm(note)} className={`${BUTTON} ${look.button}`}>
          {confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className={`${BUTTON} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
