import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

const SIZES = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-xl',
  xl: 'max-w-3xl',
};

/**
 * The one modal shell. Renders into document.body so it is never clipped by a card's
 * overflow, closes on backdrop click and Escape, and keeps clicks inside from
 * reaching the element under it (cards are clickable).
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {('sm'|'md'|'lg'|'xl')} [props.size]
 * @param {boolean} [props.bare] - No panel chrome; the children draw themselves (image preview).
 * @param {string} [props.className] - Extra classes for the panel.
 * @param {string} [props.labelledBy] - id of the heading element, for aria-labelledby.
 */
export default function Modal({ open, onClose, size = 'md', bare = false, className = '', labelledBy, children }) {
  const panel = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    // In the capture phase: the panel stops key events from travelling on (so they do
    // not reach a clickable card behind it), which would also stop them reaching here.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  // While it is open the dialog owns the keyboard: focus moves into it, Tab stays
  // inside it, the page behind does not scroll, and on closing focus goes back to
  // whatever opened it.
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const focusable = () =>
      [...(panel.current?.querySelectorAll(FOCUSABLE) || [])].filter((el) => !el.disabled && el.offsetParent !== null);
    (focusable()[0] || panel.current)?.focus();
    const onTab = (e) => {
      if (e.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !panel.current.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onTab, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onTab, true);
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const panelClass = bare
    ? `relative w-full ${SIZES[size] || SIZES.md} ${className}`
    : `w-full ${SIZES[size] || SIZES.md} rounded-2xl bg-slate-900 text-white border border-white/10 p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto ${className}`;

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center px-4 ${bare ? 'bg-black/80' : 'bg-black/60'}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
      role="presentation"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className={panelClass}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(e) => e.stopPropagation()}
        // React events bubble through portals to the React parent: without this,
        // Enter on a modal button reaches the auction card's onKeyDown and navigates.
        onKeyDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}

/**
 * The cancel/confirm row every modal ends with.
 * @param {Object} props
 * @param {React.ReactNode} props.children - The buttons.
 */
export function ModalActions({ children }) {
  return <div className="flex items-center justify-end gap-3 rtl:flex-row-reverse">{children}</div>;
}
