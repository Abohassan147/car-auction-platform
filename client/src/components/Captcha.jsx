import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../services/backend';
import { isCaptchaFailure } from '../pages/securityHelpers';

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '';
/** The widget's normal size is 300px wide; a narrower card gets the compact one. */
const NORMAL_WIDTH = 300;

/** The one load of the widget's script, shared by every form on the page. */
let scriptPromise = null;

/**
 * Loads the Turnstile script once (a single script tag) and resolves with its API.
 * A failed load is forgotten, so that the next call tries again.
 * @returns {Promise<object>}
 */
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = SCRIPT_SRC;
      tag.async = true;
      tag.defer = true;
      tag.onload = () => {
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error('Turnstile did not start'));
      };
      tag.onerror = () => {
        tag.remove();
        reject(new Error('Turnstile did not load'));
      };
      document.head.appendChild(tag);
    }).catch((err) => {
      scriptPromise = null;
      throw err;
    });
  }
  return scriptPromise;
}

/**
 * Whether the server asks for the bot check (`captchaRequired` of the cached policy).
 * False until the answer arrives, and if it never does: the server then says so itself
 * (CAPTCHA_FAILED) and the form turns the check on (see useCaptcha).
 * @returns {boolean}
 */
function useCaptchaRequired() {
  const [required, setRequired] = useState(false);
  useEffect(() => {
    let cancelled = false;
    backend
      .policy()
      .then((policy) => {
        if (!cancelled) setRequired(Boolean(policy?.captchaRequired));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return required;
}

/**
 * What a form needs around <Captcha />: the current token, whether the submit button
 * must wait for one, and a way to get a fresh one (a token works a single time).
 *
 * @returns {{
 *   token: string|null,
 *   required: boolean,
 *   missing: boolean,
 *   reset: (serverAsksForIt?: boolean) => void,
 *   run: (call: () => Promise<*>) => Promise<*>,
 *   props: { onToken: Function, resetKey: number, force: boolean },
 * }} `missing` is true while a token is required and not there yet. `run` wraps the
 * request that spends the token: afterwards the widget is reset, and a refusal of the
 * token is reworded in the user's language. `props` go to <Captcha />.
 */
export function useCaptcha() {
  const { t } = useTranslation();
  const policyRequires = useCaptchaRequired();
  // Set when the server refused a request for want of a token although the policy this
  // page has (cached, or never loaded) did not ask for one.
  const [force, setForce] = useState(false);
  const [token, setToken] = useState(null);
  const [resetKey, setResetKey] = useState(0);
  const required = policyRequires || force;

  const reset = useCallback((serverAsksForIt = false) => {
    if (serverAsksForIt) setForce(true);
    setToken(null);
    setResetKey((n) => n + 1);
  }, []);

  const run = useCallback(async (call) => {
    try {
      const res = await call();
      reset();
      return res;
    } catch (err) {
      const refused = isCaptchaFailure(err);
      reset(refused);
      if (refused) throw new Error(t('security.captcha.failed'));
      throw err;
    }
  }, [reset, t]);

  return { token, required, missing: required && !token, reset, run, props: { onToken: setToken, resetKey, force } };
}

/**
 * The bot check (Cloudflare Turnstile) of the sign-in, registration and password reset
 * forms. Renders nothing and loads nothing unless the server asks for the check and the
 * site key is configured. When the server asks for it and the key is missing, it says
 * that the form cannot be used for now instead of letting every submit fail.
 *
 * @param {Object} props
 * @param {(token: string|null) => void} props.onToken - The token to send as
 *   `captchaToken`, or null when there is none (not solved yet, expired, failed).
 * @param {number} [props.resetKey] - Change it to get a fresh token (after any submit).
 * @param {boolean} [props.force] - The server asked for the check although the policy did not say so.
 */
export default function Captcha({ onToken, resetKey = 0, force = false }) {
  const { t, i18n } = useTranslation();
  const policyRequires = useCaptchaRequired();
  const required = policyRequires || force;
  // The site's language (en, he, ar), without a region the detector may have added.
  const language = (i18n.resolvedLanguage || i18n.language || '').split('-')[0] || 'auto';
  const holder = useRef(null);
  const widgetId = useRef(null);
  const report = useRef(onToken);
  // '' | 'load' (the script did not arrive) | 'widget' (the check itself failed)
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    report.current = onToken;
  }, [onToken]);

  // Draws the widget; again when the language changes or after a failed load is retried.
  useEffect(() => {
    if (!required || !SITE_KEY) return undefined;
    let cancelled = false;
    setProblem('');
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !holder.current) return;
        const id = turnstile.render(holder.current, {
          sitekey: SITE_KEY,
          theme: 'dark',
          language,
          size: holder.current.clientWidth < NORMAL_WIDTH ? 'compact' : 'normal',
          callback: (token) => {
            setProblem('');
            report.current?.(token);
          },
          'expired-callback': () => report.current?.(null),
          'error-callback': () => {
            report.current?.(null);
            setProblem('widget');
            // Handled here: the message below says what happened.
            return true;
          },
        });
        widgetId.current = id ?? null;
        if (widgetId.current === null) setProblem('widget');
      })
      .catch(() => {
        if (!cancelled) setProblem('load');
      });
    return () => {
      cancelled = true;
      const id = widgetId.current;
      widgetId.current = null;
      if (id !== null && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // Already gone.
        }
      }
      report.current?.(null);
    };
  }, [required, language, attempt]);

  // A token works once: the form asks for a new one after every submit.
  useEffect(() => {
    const id = widgetId.current;
    if (id === null || !window.turnstile) return;
    report.current?.(null);
    try {
      window.turnstile.reset(id);
    } catch {
      // The widget was removed in the meantime; the next one starts fresh anyway.
    }
  }, [resetKey]);

  if (!required) return null;
  if (!SITE_KEY) {
    return <div role="alert" className="text-sm text-red-700 text-center">{t('security.captcha.unavailable')}</div>;
  }

  return (
    <div className="space-y-2">
      <div ref={holder} role="group" aria-label={t('security.captcha.label')} className="flex justify-center" />
      {problem === 'widget' && <div role="alert" className="text-sm text-red-700 text-center">{t('security.captcha.error')}</div>}
      {problem === 'load' && (
        <>
          <div role="alert" className="text-sm text-red-700 text-center">{t('security.captcha.loadFailed')}</div>
          <div className="flex justify-center">
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="min-h-tap px-4 text-sm font-semibold text-blue-700 underline">
              {t('security.captcha.retry')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
