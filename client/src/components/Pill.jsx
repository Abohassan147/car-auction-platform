import React from 'react';

/** Dark (glass) and light tone classes per colour name. */
const TONES = {
  emerald: {
    dark: { bg: 'bg-emerald-600/25', text: 'text-emerald-50', dot: 'bg-emerald-200' },
    light: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  },
  cyan: {
    dark: { bg: 'bg-cyan-600/25', text: 'text-cyan-50', dot: 'bg-cyan-200' },
    light: 'text-cyan-700 bg-cyan-50 border-cyan-200',
  },
  sky: {
    dark: { bg: 'bg-sky-600/25', text: 'text-sky-50', dot: 'bg-sky-200' },
    light: 'text-sky-700 bg-sky-50 border-sky-200',
  },
  amber: {
    dark: { bg: 'bg-amber-600/25', text: 'text-amber-50', dot: 'bg-amber-200' },
    light: 'text-amber-700 bg-amber-50 border-amber-200',
  },
  orange: {
    dark: { bg: 'bg-orange-600/25', text: 'text-orange-50', dot: 'bg-orange-200' },
    light: 'text-orange-700 bg-orange-50 border-orange-200',
  },
  rose: {
    dark: { bg: 'bg-rose-600/25', text: 'text-rose-50', dot: 'bg-rose-200' },
    light: 'text-rose-700 bg-rose-50 border-rose-200',
  },
  red: {
    dark: { bg: 'bg-red-600/25', text: 'text-red-50', dot: 'bg-red-200' },
    light: 'text-red-700 bg-red-100 border-red-200',
  },
  blue: {
    dark: { bg: 'bg-blue-600/25', text: 'text-blue-50', dot: 'bg-blue-200' },
    light: 'text-blue-700 bg-blue-100 border-blue-200',
  },
  green: {
    dark: { bg: 'bg-green-600/25', text: 'text-green-50', dot: 'bg-green-200' },
    light: 'text-green-700 bg-green-100 border-green-200',
  },
  yellow: {
    dark: { bg: 'bg-yellow-600/25', text: 'text-yellow-50', dot: 'bg-yellow-200' },
    light: 'text-amber-700 bg-yellow-100 border-amber-200',
  },
  slate: {
    dark: { bg: 'bg-slate-800/70', text: 'text-slate-100', dot: 'bg-slate-200' },
    light: 'text-slate-600 bg-slate-100 border-slate-200',
  },
};

/**
 * The status pill every badge in the app is built from.
 *
 * @param {Object} props
 * @param {keyof TONES} [props.tone] - Colour name; unknown names fall back to slate.
 * @param {('dark'|'light')} [props.variant] - Glass pill on dark surfaces, flat pill on light tables.
 * @param {boolean} [props.dot] - Leading status dot (dark variant only).
 * @param {boolean} [props.pulse] - Animate the dot (live auctions).
 * @param {string} [props.className]
 * @param {string} [props.title]
 */
export default function Pill({ tone = 'slate', variant = 'dark', dot = false, pulse = false, className = '', title, children }) {
  const palette = TONES[tone] || TONES.slate;
  if (variant === 'light') {
    return (
      <span title={title} className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${palette.light} ${className}`}>
        {children}
      </span>
    );
  }
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-semibold min-w-0 max-w-full ${palette.dark.bg} ${palette.dark.text} border border-white/15 shadow-sm backdrop-blur ${className}`}
    >
      {dot && <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${palette.dark.dot} ${pulse ? 'animate-ping' : ''}`} />}
      <span className="truncate">{children}</span>
    </span>
  );
}
