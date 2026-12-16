import React from 'react';
import { motion } from 'framer-motion';

/**
 * Renders a small animated "tag" badge (gradient dot + label) used to head page
 * sections. Fades/slides into view once when scrolled into the viewport.
 *
 * @param {Object} props
 * @param {string} props.label - Text shown inside the tag.
 * @param {string} [props.className] - Additional CSS classes to merge onto the badge.
 */
export default function SectionTag({ label, className = '' }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-40px' }}
      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border border-white/10 bg-white/5 text-xs font-semibold uppercase tracking-[0.2em] text-slate-200 shrink-0 min-w-0 max-w-full ${className}`}
    >
      <span aria-hidden="true" className="w-2 h-2 rounded-full bg-gradient-to-r from-violet-500 to-cyan-500 shrink-0" />
      <span className="truncate">{label}</span>
    </motion.div>
  );
}

