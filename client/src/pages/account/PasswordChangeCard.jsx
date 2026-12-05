import React, { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import VerificationCodeForm from '../../components/VerificationCodeForm';
import PasswordField from '../../components/PasswordField';
import useTwoStepVerification from '../../hooks/useTwoStepVerification';
import { Feedback, PRIMARY_BTN, SECONDARY_BTN, SettingsCard, ValueRow } from './SettingsCard';

const EMPTY_FORM = { currentPassword: '', newPassword: '', confirmPassword: '' };

/**
 * Change-password card: current + new password, then the emailed code. The server
 * signs every other session out on success; this one stays signed in.
 */
export default function PasswordChangeCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);

  const flow = useTwoStepVerification({
    request: useCallback((payload) => backend.accountRequestPasswordChange(payload), []),
    verify: useCallback(({ code }) => backend.accountVerifyPasswordChange({ code }), []),
    verifiedMessage: t('account.passwordUpdated'),
    requestErrorFallback: t('account.somethingWentWrong'),
    verifyErrorFallback: t('account.somethingWentWrong'),
    onVerified: (res) => {
      setForm(EMPTY_FORM);
      setOpen(false);
    },
  });

  const request = (e) => {
    e.preventDefault();
    if (!form.currentPassword || !form.newPassword) {
      flow.setError('Current and new password are required.');
      return;
    }
    if (form.newPassword !== form.confirmPassword) {
      flow.setError(t('auth.passwordsDoNotMatch'));
      return;
    }
    // The confirmation is checked here only; the server receives just the two passwords.
    flow.submitRequest({ currentPassword: form.currentPassword, newPassword: form.newPassword });
  };

  return (
    <SettingsCard title={t('account.changePassword')}>
      {!open ? (
        <ValueRow value={t('account.passwordIsSet')} onChange={() => setOpen(true)} changeLabel={t('account.change')} />
      ) : (
        <form className="space-y-3" onSubmit={request}>
          <PasswordField label={t('account.currentPassword')} value={form.currentPassword} onChange={(v) => setForm((p) => ({ ...p, currentPassword: v }))} placeholder={t('account.currentPassword')} required autoComplete="current-password" />
          <PasswordField label={t('account.newPassword')} value={form.newPassword} onChange={(v) => setForm((p) => ({ ...p, newPassword: v }))} placeholder={t('account.newPassword')} required autoComplete="new-password" />
          <PasswordField label={t('auth.confirmPassword')} value={form.confirmPassword} onChange={(v) => setForm((p) => ({ ...p, confirmPassword: v }))} placeholder={t('auth.confirmPassword')} required autoComplete="new-password" />
          {form.confirmPassword && form.newPassword !== form.confirmPassword && (
            <div className="text-xs text-red-600">{t('auth.passwordsDoNotMatch')}</div>
          )}
          <div className="flex gap-2 rtl:flex-row-reverse">
            <button type="submit" disabled={flow.requesting} className={`flex-1 ${PRIMARY_BTN}`}>
              {flow.requesting ? t('auth.sending') : t('account.sendVerificationCode')}
            </button>
            <button type="button" onClick={() => { setOpen(false); flow.reset(); }} className={`flex-1 ${SECONDARY_BTN}`}>
              {t('common.cancel')}
            </button>
          </div>
          <div className="flex justify-end pt-1">
            <button type="button" onClick={() => navigate('/reset-password')} className="text-xs text-blue-600 hover:text-blue-700 font-medium underline-offset-2 hover:underline">
              {t('auth.forgotPassword')}
            </button>
          </div>
        </form>
      )}
      {open && flow.codeSent && (
        <VerificationCodeForm
          code={flow.code}
          onCodeChange={flow.setCode}
          onSubmit={() => flow.submitCode()}
          verifying={flow.verifying}
          submitLabel={t('account.confirmPasswordChange')}
          verifyingLabel={t('account.confirming')}
        />
      )}
      <Feedback message={flow.message} error={flow.error} />
    </SettingsCard>
  );
}
