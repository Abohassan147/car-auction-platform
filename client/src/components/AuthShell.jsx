import React, { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

/** The picture beside the form. Used when the file exists in public/. */
const ART = '/auth-art.webp';
const STEPS = ['find', 'bid', 'complete'];

/**
 * The frame around the sign-in, register and password pages: the form on a pane of
 * glass over the site's background, next to a picture panel that says what the site
 * is. On a phone the panel is a short banner above the form. The form keeps its own
 * markup; `.auth-shell` in index.css turns its light card to glass.
 */
export default function AuthShell({ children }) {
  const { t } = useTranslation();
  const [hasArt, setHasArt] = useState(true);
  const reduced = useReducedMotion();
  const rise = (delay) => (reduced
    ? { initial: false }
    : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.5, delay, ease: [0.22, 1, 0.36, 1] } });

  return (
    <section className="auth-shell w-full max-w-full min-w-0 overflow-x-hidden min-h-[78vh] flex items-center justify-center px-4 py-6 sm:py-10">
      <motion.div
        {...(reduced ? { initial: false } : { initial: { opacity: 0, scale: 0.97, y: 16 }, animate: { opacity: 1, scale: 1, y: 0 }, transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] } })}
        className="auth-frame relative grid w-full max-w-5xl min-w-0 overflow-hidden rounded-3xl border border-white/15 bg-slate-950/35 shadow-2xl backdrop-blur-xl lg:grid-cols-2"
      >
        <div className="relative min-h-[11rem] overflow-hidden bg-gradient-to-br from-indigo-950/70 via-slate-900/40 to-transparent lg:min-h-[36rem]">
          {hasArt && (
            <img src={ART} alt="" aria-hidden="true" className="auth-art absolute inset-0 h-full w-full object-cover" onError={() => setHasArt(false)} />
          )}
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/45 to-transparent" />
          <span aria-hidden="true" className="auth-sweep" />
          <div className="relative flex h-full flex-col justify-end gap-3 p-5 sm:p-8">
            <motion.p {...rise(0.15)} className="text-xs font-semibold uppercase tracking-[0.3em] text-cyan-200">{t('home.pageHeading')}</motion.p>
            <motion.p {...rise(0.25)} className="text-xl sm:text-2xl lg:text-3xl font-extrabold leading-tight text-white break-words">{t('heroSlider.welcomeTitle')}</motion.p>
            <ul role="list" className="hidden lg:flex flex-col gap-2 pt-2">
              {STEPS.map((step, index) => (
                <motion.li key={step} {...rise(0.35 + index * 0.1)} className="flex items-center gap-2 text-sm text-slate-200">
                  <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-cyan-400/20 text-xs text-cyan-200">✓</span>
                  {t(`home.howItWorks.steps.${step}.title`)}
                </motion.li>
              ))}
            </ul>
          </div>
        </div>
        <motion.div {...rise(0.2)} className="relative flex min-w-0 items-center justify-center p-4 sm:p-8">
          {children}
        </motion.div>
      </motion.div>
    </section>
  );
}
