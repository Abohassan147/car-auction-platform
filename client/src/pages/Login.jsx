import AuthShell from '../components/AuthShell';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import PhoneInput from 'react-phone-number-input/input';
import { isAcceptedPhone } from '../utils/phone';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import FormField, { SubmitButton } from '../components/FormField';
import PasswordField from '../components/PasswordField';
import VerificationCodeForm from '../components/VerificationCodeForm';
import Captcha, { useCaptcha } from '../components/Captcha';
import useTwoStepVerification from '../hooks/useTwoStepVerification';
import usePageTitle from '../hooks/usePageTitle';
import { INPUT_CLASS } from '../constants/formStyles';
import { getErrorCode, getErrorMessage } from '../utils/errorHandler';
import { securityErrorMessage } from './securityHelpers';

const VERIFICATION_CODES = ['EMAIL_NOT_VERIFIED', 'PHONE_NOT_VERIFIED', 'ACCOUNT_NOT_VERIFIED'];
/** The shortest thing the second step accepts: a six-digit code from the app. */
const MIN_SECOND_STEP_CODE = 6;

/**
 * Login page (route: /login). Offers two sign-in modes: email + password, or
 * passwordless phone login via an SMS code. On success it navigates home; if the
 * account is unverified it surfaces a link to the verification page. Also links
 * to password reset and registration.
 *
 * For an account with two-step sign-in on, either mode answers with a challenge
 * instead of a session, and the form is replaced by the second step: a code from the
 * authenticator app, or a recovery code. The challenge lives in this component's
 * state only.
 */
export default function Login() {
  const { t } = useTranslation();
  usePageTitle(t('auth.signIn'));
  const errorId = useId();
  const secondCodeId = useId();
  const secondHintId = useId();
  const secondErrorId = useId();
  const { login, requestPhoneLogin, verifyPhoneLogin, verifyTwoFactor } = useAuth();
  const navigate = useNavigate();
  // Where a protected page sent the visitor from. Only a path inside this site is
  // followed, so a crafted link cannot send someone elsewhere after signing in.
  const from = useLocation().state?.from;
  const isLocalPath = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !/[\\\s]/.test(from);
  const returnTo = isLocalPath ? from : '/';
  const [mode, setMode] = useState('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [needsVerification, setNeedsVerification] = useState(false);
  const [loading, setLoading] = useState(false);
  const phoneCodeInputRef = useRef(null);
  const captcha = useCaptcha();
  const { run: runWithCaptcha } = captcha;

  // The second step of a two-step sign-in. `challenge` is what the first step answered
  // with; while it is set, the page shows the code form instead of the sign-in form.
  const [challenge, setChallenge] = useState(null);
  const [secondCode, setSecondCode] = useState('');
  const [secondError, setSecondError] = useState('');
  const [secondBusy, setSecondBusy] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [returned, setReturned] = useState(false);
  const secondCodeRef = useRef(null);
  const headingRef = useRef(null);

  const beginSecondStep = (nextChallenge) => {
    setPassword('');
    setError('');
    setNeedsVerification(false);
    setSecondCode('');
    setSecondError('');
    setUseRecovery(false);
    setChallenge(nextChallenge);
  };

  const phoneLogin = useTwoStepVerification({
    request: useCallback(
      ({ phone: value, captchaToken }) => runWithCaptcha(() => requestPhoneLogin({ phone: value, captchaToken })),
      [requestPhoneLogin, runWithCaptcha]
    ),
    verify: useCallback(({ code }) => verifyPhoneLogin({ phone, code }), [phone, verifyPhoneLogin]),
    requestedMessage: t('auth.loginCodeSent'),
    requestErrorFallback: t('auth.failedToSendCode'),
    verifyErrorFallback: t('auth.phoneLoginFailed'),
    onRequested: () => {
      setTimeout(() => phoneCodeInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    },
    onVerified: (res) => {
      if (res?.requiresTwoFactor) beginSecondStep(res.challenge);
      else navigate(returnTo, { replace: true });
    },
  });
  const { setError: setPhoneError, setMessage: setPhoneMessage } = phoneLogin;

  // Back to the first step, with the reason when there is one (the challenge expired).
  const backToFirstStep = (message = '') => {
    setChallenge(null);
    setSecondCode('');
    setSecondError('');
    setPhoneMessage('');
    if (mode === 'email') setError(message);
    else setPhoneError(message);
    setReturned(true);
  };

  // The keyboard and the screen reader follow the step: into the code field when the
  // second step opens, back to the heading when the first step returns.
  useEffect(() => {
    if (challenge) secondCodeRef.current?.focus();
  }, [challenge, useRecovery]);
  useEffect(() => {
    if (!returned) return;
    setReturned(false);
    headingRef.current?.focus();
  }, [returned]);

  // Submits email/password credentials; flags unverified accounts and navigates home on success.
  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setNeedsVerification(false);
    setLoading(true);
    try {
      const res = await runWithCaptcha(() => login({ email, password, captchaToken: captcha.token || undefined }));
      if (res?.requiresTwoFactor) {
        beginSecondStep(res.challenge);
        return;
      }
      navigate(returnTo, { replace: true });
    } catch (err) {
      if (VERIFICATION_CODES.includes(getErrorCode(err))) setNeedsVerification(true);
      setError(getErrorMessage(err, t('auth.loginFailed')));
    } finally {
      setLoading(false);
    }
  };

  const onPhoneRequest = (e) => {
    e.preventDefault();
    if (!phone) {
      phoneLogin.setError(t('auth.phoneRequired'));
      return;
    }
    if (!isAcceptedPhone(phone)) {
      phoneLogin.setError(t('security.phoneCountry'));
      return;
    }
    phoneLogin.submitRequest({ phone, captchaToken: captcha.token || undefined });
  };

  // Sends the code of the second step; a session starts when it is right.
  const onSecondStep = async (e) => {
    e.preventDefault();
    const code = secondCode.trim();
    if (!code) {
      setSecondError(t('auth.codeRequired'));
      secondCodeRef.current?.focus();
      return;
    }
    if (code.length < MIN_SECOND_STEP_CODE) {
      setSecondError(t('security.twoFactor.errors.invalidCode'));
      secondCodeRef.current?.focus();
      return;
    }
    setSecondError('');
    setSecondBusy(true);
    try {
      await verifyTwoFactor({ challenge, code });
      navigate(returnTo, { replace: true });
    } catch (err) {
      // Too long since the first step, or the password changed meanwhile: start again.
      if (getErrorCode(err) === 'CHALLENGE_EXPIRED') {
        backToFirstStep(t('security.twoFactor.errors.challengeExpired'));
        return;
      }
      setSecondError(securityErrorMessage(err, t, t('security.twoFactor.errors.verifyFailed')));
      secondCodeRef.current?.focus();
    } finally {
      setSecondBusy(false);
    }
  };

  const modeButton = (value, label) => (
    <button
      type="button"
      onClick={() => setMode(value)}
      aria-pressed={mode === value}
      className={`min-h-tap py-2 rounded-lg text-sm font-semibold border ${mode === value ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600'}`}
    >
      {label}
    </button>
  );

  const shownError = mode === 'email' ? error : phoneLogin.error;

  if (challenge) {
    return (
      <AuthShell>
        <div className="w-full max-w-md surface-card rounded-2xl shadow p-6 space-y-4 animate-fade-up min-w-0">
          <h1 className="text-2xl font-bold text-center">{t('security.twoFactor.signIn.title')}</h1>
          <p className="text-sm text-gray-600 text-center">
            {useRecovery ? t('security.twoFactor.signIn.recoveryIntro') : t('security.twoFactor.signIn.intro')}
          </p>
          {secondError && <div id={secondErrorId} role="alert" className="text-red-600 text-sm text-center">{secondError}</div>}

          <form onSubmit={onSecondStep} className="space-y-4" noValidate>
            <div className="text-sm font-medium">
              <label htmlFor={secondCodeId} className="block text-sm text-gray-600">
                {useRecovery ? t('security.twoFactor.signIn.recoveryLabel') : t('security.twoFactor.signIn.codeLabel')}
              </label>
              {/* One field for both kinds of code: a recovery code has letters, so the
                  value is never limited to digits; only the keyboard offered changes. */}
              <input
                id={secondCodeId}
                ref={secondCodeRef}
                type="text"
                dir="ltr"
                inputMode={useRecovery ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={20}
                required
                value={secondCode}
                onChange={(e) => setSecondCode(e.target.value)}
                aria-invalid={secondError ? true : undefined}
                aria-describedby={secondError ? `${secondHintId} ${secondErrorId}` : secondHintId}
                className={INPUT_CLASS}
              />
              <p id={secondHintId} className="mt-1 text-xs font-normal text-gray-600 text-start">
                {useRecovery ? t('security.twoFactor.signIn.recoveryHint') : t('security.twoFactor.signIn.codeHint')}
              </p>
            </div>
            <SubmitButton disabled={secondBusy}>{secondBusy ? t('auth.verifying') : t('auth.verifyAndSignIn')}</SubmitButton>
          </form>

          <div className="flex flex-col items-center text-sm">
            <button type="button" onClick={() => setUseRecovery((prev) => !prev)} className="min-h-tap px-2 text-blue-600 underline">
              {useRecovery ? t('security.twoFactor.signIn.useApp') : t('security.twoFactor.signIn.useRecovery')}
            </button>
            <button type="button" onClick={() => backToFirstStep()} className="min-h-tap px-2 text-blue-600 underline">
              {t('security.twoFactor.signIn.startOver')}
            </button>
          </div>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="w-full max-w-md surface-card rounded-2xl shadow p-6 space-y-4 animate-fade-up min-w-0">
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold text-center focus:outline-none">{t('auth.signIn')}</h1>
        {shownError && <div id={errorId} role="alert" className="text-red-600 text-sm text-center">{shownError}</div>}
        {needsVerification && (
          <div className="text-sm text-center text-gray-600">
            {t('auth.needCode')}{' '}
            <Link to="/verify-email" state={{ email: email.trim() }} className="text-blue-600 underline">
              {t('auth.verifyAccount')}
            </Link>
          </div>
        )}

        <div role="group" aria-label={t('a11y.shell.signInMethod')} className="grid grid-cols-2 gap-2">
          {modeButton('email', t('auth.emailLogin'))}
          {modeButton('phone', t('auth.phoneLogin'))}
        </div>
        <div className="text-xs text-gray-500 text-center">{t('auth.signInWithEmailPassword')}</div>

        {mode === 'email' ? (
          <form onSubmit={onSubmit} className="space-y-4">
            <FormField label={t('auth.email')} type="email" required value={email} onChange={setEmail} autoComplete="email" />
            <PasswordField label={t('auth.password')} value={password} onChange={setPassword} required autoComplete="current-password" />
            <Captcha {...captcha.props} />
            <SubmitButton disabled={loading || captcha.missing}>{loading ? t('auth.signingIn') : t('auth.signInButton')}</SubmitButton>
            <div className="flex justify-between text-xs text-gray-600 mt-2">
              <button type="button" onClick={() => navigate('/reset-password')} className="text-blue-600 underline">
                {t('auth.forgotPassword')}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <form onSubmit={onPhoneRequest} className="space-y-3">
              <label className="block">
                <span className="block text-sm text-gray-600">{t('auth.phone')}</span>
                <PhoneInput
                  country="IL"
                  value={phone}
                  onChange={(value) => setPhone(value || '')}
                  placeholder="+972XXXXXXXXX"
                  aria-invalid={phoneLogin.error && !phone ? true : undefined}
                  aria-describedby={phoneLogin.error ? errorId : undefined}
                  className="mt-1 w-full border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </label>
              <Captcha {...captcha.props} />
              <SubmitButton disabled={phoneLogin.requesting || captcha.missing}>
                {phoneLogin.requesting ? t('auth.sending') : t('auth.sendLoginCode')}
              </SubmitButton>
            </form>

            {phoneLogin.message && <div role="status" className="text-sm text-green-700 text-center">{phoneLogin.message}</div>}

            {phoneLogin.codeSent && (
              <VerificationCodeForm
                inputRef={phoneCodeInputRef}
                code={phoneLogin.code}
                onCodeChange={phoneLogin.setCode}
                onSubmit={() => phoneLogin.submitCode()}
                verifying={phoneLogin.verifying}
                submitLabel={t('auth.verifyAndSignIn')}
              />
            )}
          </div>
        )}

        <p className="text-sm text-center text-gray-600">
          {t('auth.newHere')} <Link to="/register" className="text-blue-600 underline">{t('auth.createAccount')}</Link>
        </p>
      </div>
    </AuthShell>
  );
}
