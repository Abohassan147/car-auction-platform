import AuthShell from '../components/AuthShell';
import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import FormField, { SubmitButton } from '../components/FormField';
import { getErrorMessage } from '../utils/errorHandler';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Email/phone verification page (route: /verify-email). Reads the email (and
 * queued-email flag) from router state, lets the user enter the email and SMS
 * verification codes, and activates the account once both are verified. Also
 * provides buttons to resend the email and SMS codes.
 */
export default function VerifyEmail() {
  const { t } = useTranslation();
  usePageTitle(t('auth.verifyAccount'));
  const { verifyEmail, verifyPhone, resendVerification, resendPhoneVerification } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // emailQueued is true only if explicitly set to true, otherwise show warning
  const emailQueued = location.state?.emailQueued === true;
  const [email, setEmail] = useState(location.state?.email || '');
  const [emailCode, setEmailCode] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(null); // 'email' | 'phone' | null

  // Runs one verification channel and reports its outcome into the shared lists.
  const verifyChannel = async (label, verify, code, errors, successes) => {
    if (!code.trim()) return null;
    try {
      const res = await verify({ email, code: code.trim() });
      if (!res?.signedIn) successes.push(t('auth.verify.channelVerified', { channel: label }));
      return res;
    } catch (err) {
      errors.push(
        t('auth.verify.channelFailed', {
          channel: label,
          reason: getErrorMessage(err, t('auth.verify.channelFailedFallback')),
        })
      );
      return null;
    }
  };

  // Submits whichever codes were entered, verifying email and/or phone; on a
  // sign-in the account is fully verified and the user is sent home.
  const onVerify = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');
    if (!email) {
      setError(t('auth.verify.emailRequired'));
      return;
    }
    if (!emailCode.trim() && !phoneCode.trim()) {
      setError(t('auth.verify.codeRequired'));
      return;
    }
    setVerifying(true);
    const errors = [];
    const successes = [];
    const emailRes = await verifyChannel(t('auth.verify.channelEmail'), verifyEmail, emailCode, errors, successes);
    const phoneRes = await verifyChannel(t('auth.verify.channelSms'), verifyPhone, phoneCode, errors, successes);

    if (emailRes?.signedIn || phoneRes?.signedIn) {
      setMessage(t('auth.verify.done'));
      navigate('/');
      return;
    }
    if (successes.length) setMessage(successes.join(' '));
    if (errors.length) setError(errors.join(' '));
    if (!errors.length && !successes.length) setMessage(t('auth.verify.nothingChanged'));
    setVerifying(false);
  };

  // Requests a fresh code on one channel. A cooldown now answers 429, so it lands in
  // the error line instead of being shown as a success.
  const resend = async (channel) => {
    setError('');
    setMessage('');
    if (!email) {
      setError(t('auth.verify.emailRequiredToResend'));
      return;
    }
    setResending(channel);
    try {
      await (channel === 'email' ? resendVerification({ email }) : resendPhoneVerification({ email }));
      setMessage(t('auth.verify.codeResent'));
    } catch (err) {
      setError(getErrorMessage(err, t('auth.verify.resendFailed')));
    } finally {
      setResending(null);
    }
  };

  return (
    <AuthShell>
      <div className="w-full max-w-md surface-card rounded-2xl shadow p-6 space-y-4 animate-fade-up min-w-0">
        <h1 className="text-2xl font-bold text-center">{t('auth.verifyAccount')}</h1>
        <p className="text-xs text-center text-gray-500">
          {t('auth.verify.intro')}
        </p>
        {/* surface-card is always light, so this alert carries no dark: variants — they would
            put pale amber text on a white card, which is what made it unreadable. */}
        {!emailQueued && (
          <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 text-amber-900 text-sm text-center px-3 py-2">
            {t('auth.accountCreatedEmailNotSent')}
          </div>
        )}
        {message && <div role="status" className="text-green-700 text-sm text-center">{message}</div>}
        {error && <div role="alert" className="text-red-600 text-sm text-center">{error}</div>}

        <form onSubmit={onVerify} className="space-y-4">
          <FormField label={t('auth.email')} type="email" required value={email} onChange={setEmail} autoComplete="email" />
          <FormField
            label={t('auth.verify.emailCodeLabel')}
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            value={emailCode}
            onChange={setEmailCode}
            placeholder={t('account.codePlaceholder')}
          />
          <FormField
            label={t('auth.verify.smsCodeLabel')}
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            value={phoneCode}
            onChange={setPhoneCode}
            placeholder={t('account.codePlaceholder')}
          />
          <SubmitButton disabled={verifying}>{verifying ? t('auth.verifying') : t('auth.verify.verifyButton')}</SubmitButton>
        </form>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => resend('email')}
            disabled={resending !== null}
            className="min-h-tap py-2 rounded-lg border border-blue-600 text-blue-600 hover:bg-blue-50 transition disabled:opacity-60"
          >
            {resending === 'email' ? t('auth.sending') : t('auth.resendVerification')}
          </button>
          <button
            type="button"
            onClick={() => resend('phone')}
            disabled={resending !== null}
            className="min-h-tap py-2 rounded-lg border border-blue-600 text-blue-600 hover:bg-blue-50 transition disabled:opacity-60"
          >
            {resending === 'phone' ? t('auth.sending') : t('auth.verify.resendSms')}
          </button>
        </div>

        <p className="text-sm text-center text-gray-600">
          {t('auth.verify.alreadyVerified')} <Link to="/login" className="text-blue-600 underline">{t('auth.signIn')}</Link>
        </p>
      </div>
    </AuthShell>
  );
}
