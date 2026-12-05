import React, { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { backend } from '../services/backend';
import { useAuth } from '../context/AuthContext';
import FormField, { SubmitButton } from '../components/FormField';
import VerificationCodeForm from '../components/VerificationCodeForm';
import Captcha, { useCaptcha } from '../components/Captcha';
import useTwoStepVerification from '../hooks/useTwoStepVerification';
import { isStrongPassword } from '../constants/passwordPolicy';
import usePageTitle from '../hooks/usePageTitle';

/**
 * Password reset page (route: /reset-password). Three steps: enter the email to
 * request a reset code, enter the code, then choose the new password. Pre-fills the
 * email when a user is already signed in and redirects to login after a successful
 * reset.
 */
export default function ResetPassword() {
  const { t } = useTranslation();
  usePageTitle(t('auth.resetPassword'));
  const errorId = useId();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [email, setEmail] = useState('');
  const [codeConfirmed, setCodeConfirmed] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // Which of the two password fields the message is about, when it is about one.
  const [errorField, setErrorField] = useState('');
  const captcha = useCaptcha();
  const { run: runWithCaptcha } = captcha;

  const reset = useTwoStepVerification({
    // The request for the code is the step the bot check guards.
    request: useCallback((payload) => runWithCaptcha(() => backend.requestPasswordReset(payload)), [runWithCaptcha]),
    verify: useCallback(({ code, newPassword: next }) => backend.resetPassword({ email, code, newPassword: next }), [email]),
    requestedMessage: t('auth.passwordResetCodeSent'),
    verifiedMessage: t('account.passwordUpdated'),
    requestErrorFallback: t('auth.passwordResetRequestFailed'),
    verifyErrorFallback: t('auth.passwordResetFailed'),
    onVerified: () => setTimeout(() => navigate('/login'), 1500),
  });

  useEffect(() => {
    if (user?.email) setEmail(user.email);
  }, [user]);

  // Ties a field to the message above the form while that field is the one in error.
  const errorProps = (field) => (errorField === field && reset.error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {});

  // Step 2 only checks that a code was typed; step 3 sends it with the new password.
  const confirmCode = () => {
    if (!reset.code.trim()) {
      reset.setError(t('auth.codeRequired'));
      return;
    }
    reset.setError('');
    setCodeConfirmed(true);
  };

  const submitNewPassword = (e) => {
    e.preventDefault();
        if (!isStrongPassword(newPassword)) {
      setErrorField('new');
      reset.setError(t('auth.passwordPolicy'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorField('confirm');
      reset.setError(t('auth.passwordsDoNotMatch'));
      return;
    }
    setErrorField('');
    reset.submitCode({ newPassword });
  };

  const step = !reset.codeSent && !codeConfirmed ? 1 : codeConfirmed ? 3 : 2;

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden min-h-[70vh] flex items-center justify-center px-4">
      <div className="w-full max-w-md surface-card rounded-2xl shadow p-6 space-y-4 animate-fade-up min-w-0">
        <h1 className="text-2xl font-bold text-center">{t('auth.forgotPassword')}</h1>
        {reset.error && <div id={errorId} role="alert" className="text-red-600 text-sm text-center">{reset.error}</div>}
        {reset.message && <div role="status" className="text-green-700 text-sm text-center">{reset.message}</div>}

        {step === 1 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              reset.submitRequest(captcha.token ? { email, captchaToken: captcha.token } : { email });
            }}
            className="space-y-4"
          >
            <FormField label={t('auth.email')} type="email" required value={email} onChange={setEmail} autoComplete="email" />
            <Captcha {...captcha.props} />
            <SubmitButton disabled={reset.requesting || captcha.missing}>{reset.requesting ? t('auth.sending') : t('auth.sendResetCode')}</SubmitButton>
          </form>
        )}

        {step === 2 && (
          <VerificationCodeForm
            code={reset.code}
            onCodeChange={reset.setCode}
            onSubmit={confirmCode}
            submitLabel={t('common.next')}
          />
        )}

        {step === 3 && (
          <form onSubmit={submitNewPassword} className="space-y-4">
            <FormField label={t('auth.newPassword')} type="password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" {...errorProps('new')} />
            <FormField label={t('auth.confirmPassword')} type="password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" {...errorProps('confirm')} />
            <SubmitButton disabled={reset.verifying}>{reset.verifying ? t('auth.verifying') : t('auth.resetPassword')}</SubmitButton>
          </form>
        )}
      </div>
    </section>
  );
}
