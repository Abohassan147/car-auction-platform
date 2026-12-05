import React, { useEffect, useId, useRef } from 'react';

/**
 * A question asked in the page, where the button that raised it is, instead of in a
 * browser dialog (the same pattern as the cancel and report panels of the deal room).
 * Nothing happens until one of its two buttons is pressed.
 *
 * It takes the focus when it appears, so a keyboard or screen-reader user lands on
 * the question; Escape answers no. When it goes away the focus returns to the button
 * that raised it, if that button is still there.
 *
 * @param {Object} props
 * @param {React.ReactNode} props.children - The question.
 * @param {string} props.confirmLabel
 * @param {string} props.cancelLabel
 * @param {Function} props.onConfirm
 * @param {Function} props.onCancel
 * @param {boolean} [props.busy] - The answer is being acted on.
 * @param {React.RefObject<HTMLElement>} [props.returnFocusTo] - The button that raised the question.
 */
export default function ConfirmPanel({ children, confirmLabel, cancelLabel, onConfirm, onCancel, busy = false, returnFocusTo }) {
  const questionId = useId();
  const panel = useRef(null);

  useEffect(() => {
    panel.current?.focus();
    return () => {
      // Removing the panel drops the focus on the page itself: put it back.
      const opener = returnFocusTo?.current;
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && opener?.isConnected && !opener.disabled) opener.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={panel}
      role="group"
      tabIndex={-1}
      aria-labelledby={questionId}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
      className="rounded-xl border border-warning/40 bg-warning/10 p-4 space-y-3 text-sm text-warning-soft animate-slide-in"
    >
      <p id={questionId} className="font-semibold break-words">{children}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onConfirm} className="ui-btn-primary">
          {confirmLabel}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className="ui-btn-ghost">
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
