import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import VerificationCodeForm from '../../components/VerificationCodeForm';
import useTwoStepVerification from '../../hooks/useTwoStepVerification';
import { Feedback, FieldInput, PRIMARY_BTN, SECONDARY_BTN, SettingsCard, ValueRow } from './SettingsCard';

/**
 * Change-email card: current password + new address, then the emailed code. The
 * server ends the other sessions on success; this one stays signed in by its cookie.
 *
 * @param {Object} props
 * @param {string} props.currentEmail
 * @param {Function} props.onEmailChanged - Receives the new email.
 */
export default function EmailChangeCard({ currentEmail, onEmailChanged }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ newEmail: '', currentPassword: '' });

  const flow = useTwoStepVerification({
    request: useCallback((payload) => backend.accountRequestEmailChange(payload), []),
    verify: useCallback(({ code }) => backend.accountVerifyEmailChange({ code }), []),
    verifiedMessage: t('account.emailUpdated'),
    requestErrorFallback: t('account.somethingWentWrong'),
    verifyErrorFallback: t('account.somethingWentWrong'),
    onVerified: (res) => {
      if (res?.email) onEmailChanged(res.email);
      setForm({ newEmail: '', currentPassword: '' });
      setOpen(false);
    },
  });

  const request = (e) => {
    e.preventDefault();
    if (!form.newEmail || !form.currentPassword) {
      flow.setError('Email and current password are required.');
      return;
    }
    flow.submitRequest(form);
  };

  return (
    <SettingsCard title={t('account.changeEmail')}>
      {!open ? (
        <ValueRow value={currentEmail} onChange={() => setOpen(true)} changeLabel={t('account.change')} />
      ) : (
        <form className="space-y-3" onSubmit={request}>
          <FieldInput label="New email" type="email" value={form.newEmail} onChange={(v) => setForm((p) => ({ ...p, newEmail: v }))} placeholder="you@example.com" required autoComplete="email" />
          <FieldInput label={t('account.currentPassword')} type="password" value={form.currentPassword} onChange={(v) => setForm((p) => ({ ...p, currentPassword: v }))} placeholder={t('account.currentPassword')} required autoComplete="current-password" />
          <div className="flex gap-2">
            <button type="submit" disabled={flow.requesting} className={`flex-1 ${PRIMARY_BTN}`}>
              {flow.requesting ? t('auth.sending') : t('account.sendVerificationCode')}
            </button>
            <button type="button" onClick={() => { setOpen(false); flow.reset(); }} className={`flex-1 ${SECONDARY_BTN}`}>
              {t('common.cancel')}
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
          submitLabel={t('account.confirmEmailChange')}
          verifyingLabel={t('account.confirming')}
        />
      )}
      <Feedback message={flow.message} error={flow.error} />
    </SettingsCard>
  );
}
