import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { useAuth } from '../../context/AuthContext';
import PasswordField from '../../components/PasswordField';
import { INPUT_CLASS } from '../../constants/formStyles';
import { getErrorCode } from '../../utils/errorHandler';
import { groupSecret, recoveryCodesLow, recoveryCodesText, securityErrorMessage } from '../securityHelpers';
import { TWO_FACTOR_ANCHOR } from '../TwoFactorSetupNotice';
import { PRIMARY_BTN, SECONDARY_BTN, SettingsCard } from './SettingsCard';

const DANGER_BTN = 'min-h-tap rounded-lg bg-red-700 px-4 py-2 text-white font-semibold transition disabled:opacity-60 disabled:cursor-not-allowed hover:bg-red-800';
const STEP_TITLE = 'text-sm font-semibold text-gray-800 text-start focus:outline-none';
const TEXT = 'text-sm text-gray-700 text-start';
const WARNING_BOX = 'rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 text-start';
const NO_COPY_NOTE = { text: '', failed: false };

/** The field for a code from the authenticator app (or, where allowed, a recovery code). */
function CodeField({ id, label, hint, value, onChange, numeric, invalid, errorId }) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-gray-700">{label}</label>
      <input
        id={id}
        type="text"
        dir="ltr"
        inputMode={numeric ? 'numeric' : 'text'}
        autoComplete="one-time-code"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        maxLength={20}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={[hintId, invalid ? errorId : undefined].filter(Boolean).join(' ') || undefined}
        className={INPUT_CLASS}
      />
      {hint && <p id={hintId} className="mt-1 text-xs text-gray-600 text-start">{hint}</p>}
    </div>
  );
}

/**
 * Two-step sign-in card of the account page: a code from an authenticator app on top
 * of the password.
 *
 * Off: an explanation and "Set up", which asks for the current password, then shows
 * the key for the app (as a QR code and as text) and asks for the first code. Turning
 * it on answers with the recovery codes, shown this one time. On: how many recovery
 * codes are left, and a form to turn it off (password and a code).
 *
 * For an administrator it is not a choice: the administrator tools stay locked until
 * it is on, and lock again when it is turned off. The card says so.
 */
export default function TwoFactorCard() {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const { refreshUser, confirmingPassword } = useAuth();
  const uid = useId();
  const errorId = `${uid}-error`;
  // { enabled, required, recoveryCodesLeft } once the server answered.
  const [status, setStatus] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // idle | password | scan | codes | disable
  const [step, setStep] = useState('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // { secret, otpauthUrl } between "the password was right" and "the first code was right".
  const [setup, setSetup] = useState(null);
  const [qr, setQr] = useState({ url: '', failed: false });
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Which field the error is about: 'password' | 'code' | ''.
  const [errorField, setErrorField] = useState('');
  const [message, setMessage] = useState('');
  const [copyNote, setCopyNote] = useState(NO_COPY_NOTE);
  const wrapper = useRef(null);
  const stepFocus = useRef(null);
  const shownStep = useRef(step);
  const scrolled = useRef(false);

  const loadStatus = useCallback(async () => {
    setLoadFailed(false);
    try {
      const res = await backend.twoFactorStatus();
      setStatus({
        enabled: Boolean(res?.enabled),
        required: Boolean(res?.required),
        mustStayOn: Boolean(res?.mustStayOn),
        recoveryCodesLeft: Number(res?.recoveryCodesLeft) || 0,
      });
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  // The administrators' notice links straight to this card.
  useEffect(() => {
    if (!status || scrolled.current || hash !== `#${TWO_FACTOR_ANCHOR}`) return;
    scrolled.current = true;
    wrapper.current?.scrollIntoView({ block: 'start' });
  }, [status, hash]);

  // Each step replaces the one before it, so the keyboard and the screen reader are
  // taken to the start of the new one.
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    stepFocus.current?.focus();
  }, [step]);

  // The key for the app as a picture. Drawn here: the key never leaves the page.
  useEffect(() => {
    if (!setup?.otpauthUrl) {
      setQr({ url: '', failed: false });
      return undefined;
    }
    let cancelled = false;
    QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 220 })
      .then((url) => {
        if (!cancelled) setQr({ url, failed: false });
      })
      .catch(() => {
        if (!cancelled) setQr({ url: '', failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [setup]);

  const clearNotes = () => {
    setError('');
    setErrorField('');
    setMessage('');
    setCopyNote(NO_COPY_NOTE);
  };

  const open = (next) => {
    clearNotes();
    setPassword('');
    setCode('');
    setStep(next);
  };

  const cancel = () => {
    setSetup(null);
    open('idle');
  };

  // Shows why a call failed, next to the field it is about.
  const fail = (err) => {
    const failure = getErrorCode(err);
    setErrorField(failure === 'INVALID_CREDENTIALS' ? 'password' : failure === 'INVALID_CODE' ? 'code' : '');
    setError(securityErrorMessage(err, t, t('account.somethingWentWrong')));
  };

  // The server says the card shows the wrong state (changed in another tab): read it again.
  const resync = (messageKey) => {
    setSetup(null);
    open('idle');
    setMessage(t(messageKey));
    loadStatus();
  };

  const copy = async (text, doneKey) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyNote({ text: t(doneKey), failed: false });
    } catch {
      setCopyNote({ text: t('security.twoFactor.copyFailed'), failed: true });
    }
  };

  // Step 1 of the setup: the password, answered with the key for the app.
  const startSetup = async (e) => {
    e.preventDefault();
    clearNotes();
    setBusy(true);
    try {
      const res = await confirmingPassword(() => backend.twoFactorSetup(password));
      setSetup({ secret: res?.secret || '', otpauthUrl: res?.otpauthUrl || '' });
      setPassword('');
      setCode('');
      setStep('scan');
    } catch (err) {
      if (getErrorCode(err) === 'TWO_FACTOR_ALREADY_ON') resync('security.twoFactor.errors.alreadyOn');
      else fail(err);
    } finally {
      setBusy(false);
    }
  };

  // Step 2: the first code proves the app has the key. Answered with the recovery codes.
  const turnOn = async (e) => {
    e.preventDefault();
    clearNotes();
    setBusy(true);
    try {
      const res = await backend.twoFactorEnable(code.trim());
      const codes = Array.isArray(res?.recoveryCodes) ? res.recoveryCodes : [];
      setRecoveryCodes(codes);
      setSetup(null);
      setCode('');
      setStatus({ enabled: true, required: false, recoveryCodesLeft: codes.length });
      setStep('codes');
      // Already now, not only on "Done": an administrator's tools open from this moment.
      refreshUser();
    } catch (err) {
      const failure = getErrorCode(err);
      if (failure === 'TWO_FACTOR_ALREADY_ON') {
        resync('security.twoFactor.errors.alreadyOn');
      } else if (failure === 'TWO_FACTOR_NOT_STARTED') {
        // The key is gone on the server (set up again elsewhere): back to the password.
        setSetup(null);
        setCode('');
        setStep('password');
        fail(err);
      } else {
        fail(err);
      }
    } finally {
      setBusy(false);
    }
  };

  // The recovery codes were stored: they are dropped from the page for good.
  const finish = async () => {
    setRecoveryCodes([]);
    open('idle');
    setMessage(t('security.twoFactor.card.turnedOn'));
    await refreshUser();
    loadStatus();
  };

  const turnOff = async (e) => {
    e.preventDefault();
    clearNotes();
    setBusy(true);
    try {
      await confirmingPassword(() => backend.twoFactorDisable({ currentPassword: password, code: code.trim() }));
      setStatus((prev) => ({ required: false, ...prev, enabled: false, recoveryCodesLeft: 0 }));
      open('idle');
      setMessage(t('security.twoFactor.disable.done'));
      await refreshUser();
      loadStatus();
    } catch (err) {
      if (getErrorCode(err) === 'TWO_FACTOR_OFF') resync('security.twoFactor.errors.alreadyOff');
      else if (getErrorCode(err) === 'TWO_FACTOR_REQUIRED') resync('security.twoFactor.card.adminLocked');
      else fail(err);
    } finally {
      setBusy(false);
    }
  };

  const copyNoteLine = copyNote.text && (
    <div role={copyNote.failed ? 'alert' : 'status'} className={`text-sm ${copyNote.failed ? 'text-red-600' : 'text-green-700'}`}>
      {copyNote.text}
    </div>
  );

  return (
    <div id={TWO_FACTOR_ANCHOR} ref={wrapper} className="scroll-mt-24">
      <SettingsCard title={t('security.twoFactor.title')}>
        {status?.required && !status.enabled && (
          <div className={WARNING_BOX}>
            <p className="font-semibold">{t('security.twoFactor.card.requiredTitle')}</p>
            <p>{t('security.twoFactor.card.requiredBody')}</p>
          </div>
        )}

        {!status && !loadFailed && <div role="status" className="text-sm text-gray-600">{t('common.loading')}</div>}
        {!status && loadFailed && (
          <>
            <div role="alert" className="text-sm text-red-600">{t('security.twoFactor.errors.loadFailed')}</div>
            <button type="button" onClick={loadStatus} className={SECONDARY_BTN}>{t('security.twoFactor.card.retry')}</button>
          </>
        )}

        {status && step === 'idle' && !status.enabled && (
          <div className="space-y-3">
            <p ref={stepFocus} tabIndex={-1} className={`${TEXT} focus:outline-none`}>
              <span className="font-semibold">{t('security.twoFactor.card.off')}</span>{' '}
              {t('security.twoFactor.card.offIntro')}
            </p>
            <button type="button" onClick={() => open('password')} className={PRIMARY_BTN}>
              {t('security.twoFactor.card.setUp')}
            </button>
          </div>
        )}

        {status && step === 'idle' && status.enabled && (
          <div className="space-y-3">
            <p ref={stepFocus} tabIndex={-1} className={`${TEXT} focus:outline-none`}>
              <span className="font-semibold text-green-800">{t('security.twoFactor.card.on')}</span>{' '}
              {t('security.twoFactor.card.onIntro')}
            </p>
            <p className={TEXT}>{t('security.twoFactor.card.codesLeft', { left: status.recoveryCodesLeft })}</p>
            {recoveryCodesLow(status.recoveryCodesLeft) && <div className={WARNING_BOX}>{t('security.twoFactor.card.codesLow')}</div>}
            {status.mustStayOn ? (
              <p className={TEXT}>{t('security.twoFactor.card.adminLocked')}</p>
            ) : (
              <button type="button" onClick={() => open('disable')} className={SECONDARY_BTN}>
                {t('security.twoFactor.card.turnOff')}
              </button>
            )}
          </div>
        )}

        {step === 'password' && (
          <form className="space-y-3" onSubmit={startSetup}>
            <h4 ref={stepFocus} tabIndex={-1} className={STEP_TITLE}>{t('security.twoFactor.setup.passwordTitle')}</h4>
            <p className={TEXT}>{t('security.twoFactor.setup.passwordIntro')}</p>
            <PasswordField
              label={t('account.currentPassword')}
              value={password}
              onChange={setPassword}
              required
              autoComplete="current-password"
              invalid={errorField === 'password'}
              describedBy={errorField === 'password' ? errorId : undefined}
            />
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className={`flex-1 ${PRIMARY_BTN}`}>
                {busy ? t('security.twoFactor.setup.starting') : t('security.twoFactor.setup.continue')}
              </button>
              <button type="button" onClick={cancel} className={`flex-1 ${SECONDARY_BTN}`}>{t('common.cancel')}</button>
            </div>
          </form>
        )}

        {step === 'scan' && setup && (
          <form className="space-y-3" onSubmit={turnOn}>
            <h4 ref={stepFocus} tabIndex={-1} className={STEP_TITLE}>{t('security.twoFactor.setup.scanTitle')}</h4>
            <p className={TEXT}>{t('security.twoFactor.setup.scanIntro')}</p>
            {qr.url && (
              <div className="flex justify-center">
                {/* White behind the code whatever the surface: a scanner needs the contrast. */}
                <div className="rounded-lg border border-gray-200 bg-white p-3">
                  <img src={qr.url} width={220} height={220} alt={t('security.twoFactor.setup.qrAlt')} />
                </div>
              </div>
            )}
            {qr.failed && <div role="alert" className="text-sm text-red-600">{t('security.twoFactor.setup.qrFailed')}</div>}
            <div className="space-y-2">
              <p className={TEXT}>{t('security.twoFactor.setup.manualIntro')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <code
                  dir="ltr"
                  className="min-w-0 break-all rounded-lg border border-gray-200 bg-white px-3 py-2 font-mono text-sm text-gray-900 select-all"
                >
                  {groupSecret(setup.secret)}
                </code>
                <button type="button" onClick={() => copy(setup.secret, 'security.twoFactor.setup.keyCopied')} className={SECONDARY_BTN}>
                  {t('security.twoFactor.setup.copyKey')}
                </button>
              </div>
              {copyNoteLine}
            </div>
            <CodeField
              id={`${uid}-first-code`}
              label={t('security.twoFactor.setup.codeLabel')}
              hint={t('security.twoFactor.setup.codeHint')}
              value={code}
              onChange={setCode}
              numeric
              invalid={errorField === 'code'}
              errorId={errorId}
            />
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !code.trim()} className={`flex-1 ${PRIMARY_BTN}`}>
                {busy ? t('security.twoFactor.setup.turningOn') : t('security.twoFactor.setup.turnOn')}
              </button>
              <button type="button" onClick={cancel} className={`flex-1 ${SECONDARY_BTN}`}>{t('common.cancel')}</button>
            </div>
          </form>
        )}

        {step === 'codes' && (
          <div className="space-y-3">
            <h4 ref={stepFocus} tabIndex={-1} className={STEP_TITLE}>{t('security.twoFactor.recovery.title')}</h4>
            <p className={TEXT}>{t('security.twoFactor.recovery.intro')}</p>
            <div className={WARNING_BOX}>{t('security.twoFactor.recovery.onceOnly')}</div>
            <ul
              role="list"
              dir="ltr"
              aria-label={t('security.twoFactor.recovery.listLabel')}
              className="grid grid-cols-1 gap-2 rounded-lg border border-gray-200 bg-white p-3 font-mono text-sm text-gray-900 sm:grid-cols-2"
            >
              {recoveryCodes.map((value) => (
                <li key={value} className="text-center select-all">{value}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => copy(recoveryCodesText(recoveryCodes), 'security.twoFactor.recovery.copied')}
              className={`w-full ${SECONDARY_BTN}`}
            >
              {t('security.twoFactor.recovery.copyAll')}
            </button>
            {copyNoteLine}
            <p className={TEXT}>{t('security.twoFactor.recovery.devices')}</p>
            <button type="button" onClick={finish} className={`w-full ${PRIMARY_BTN}`}>
              {t('security.twoFactor.recovery.done')}
            </button>
          </div>
        )}

        {step === 'disable' && (
          <form className="space-y-3" onSubmit={turnOff}>
            <h4 ref={stepFocus} tabIndex={-1} className={STEP_TITLE}>{t('security.twoFactor.disable.title')}</h4>
            <p className={TEXT}>{t('security.twoFactor.disable.intro')}</p>
            <PasswordField
              label={t('account.currentPassword')}
              value={password}
              onChange={setPassword}
              required
              autoComplete="current-password"
              invalid={errorField === 'password'}
              describedBy={errorField === 'password' ? errorId : undefined}
            />
            <CodeField
              id={`${uid}-off-code`}
              label={t('security.twoFactor.disable.codeLabel')}
              hint={t('security.twoFactor.disable.codeHint')}
              value={code}
              onChange={setCode}
              invalid={errorField === 'code'}
              errorId={errorId}
            />
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !code.trim()} className={`flex-1 ${DANGER_BTN}`}>
                {busy ? t('security.twoFactor.disable.turningOff') : t('security.twoFactor.disable.confirm')}
              </button>
              <button type="button" onClick={cancel} className={`flex-1 ${SECONDARY_BTN}`}>{t('common.cancel')}</button>
            </div>
          </form>
        )}

        {message && <div role="status" className="text-sm text-green-700">{message}</div>}
        {error && <div id={errorId} role="alert" className="text-sm text-red-600">{error}</div>}
      </SettingsCard>
    </div>
  );
}
