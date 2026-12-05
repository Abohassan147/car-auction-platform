import React, { useCallback, useId, useState } from 'react';
import PhoneInput from 'react-phone-number-input/input';
import { isAcceptedPhone } from '../../utils/phone';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import VerificationCodeForm from '../../components/VerificationCodeForm';
import useTwoStepVerification from '../../hooks/useTwoStepVerification';
import { LANGUAGE_OPTIONS } from '../../constants/languages';
import { INPUT_CLASS } from '../../constants/formStyles';
import { Feedback, PRIMARY_BTN, SECONDARY_BTN, SettingsCard, ValueRow } from './SettingsCard';

/**
 * Phone verification (number, then SMS code) and the language preference, which
 * share the "Phone & SMS" card.
 *
 * @param {Object} props
 * @param {object} props.prefs - From useAccountPreferences.
 * @param {Function} props.setPrefs
 * @param {boolean} props.prefsLoading
 * @param {string} props.prefsError
 * @param {Function} props.savePreferences
 * @param {boolean} props.prefsSaving
 * @param {string} props.prefsMessage
 */
export default function PhoneCard({ prefs, setPrefs, prefsLoading, prefsError, savePreferences, prefsSaving, prefsMessage }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const uid = useId();

  const flow = useTwoStepVerification({
    request: useCallback((payload) => backend.accountRequestPhoneVerification(payload), []),
    verify: useCallback(({ code }) => backend.accountVerifyPhone({ code }), []),
    verifiedMessage: t('account.phoneVerified'),
    requestErrorFallback: t('account.somethingWentWrong'),
    verifyErrorFallback: t('account.somethingWentWrong'),
    onVerified: (res) => {
      setPhone('');
      setCurrentPassword('');
      setPrefs((prev) => ({ ...prev, phone: res?.phone || prev.phone, pendingPhone: '', isPhoneVerified: true }));
      setOpen(false);
    },
  });

  const request = (e) => {
    e.preventDefault();
    if (!phone) {
      flow.setError(t('auth.phoneRequired'));
      return;
    }
    if (!isAcceptedPhone(phone)) {
      flow.setError(t('security.phoneCountry'));
      return;
    }
    // The phone is a way to sign in, so changing it asks for the password.
    flow.submitRequest({ phone, currentPassword });
  };

  const showForm = open || !prefs.isPhoneVerified;

  return (
    <SettingsCard title={t('account.phoneSms')}>
      {prefsLoading && <div role="status" className="text-sm text-gray-600">{t('common.loading')}</div>}
      {prefsError && <div role="alert" className="text-sm text-red-600">{prefsError}</div>}

      {!showForm ? (
        <ValueRow value={prefs.phone} onChange={() => setOpen(true)} changeLabel={t('account.change')} />
      ) : (
        <form className="space-y-3" onSubmit={request}>
          <div>
            <label htmlFor={`${uid}-phone`} className="block text-xs font-medium text-gray-700">{t('account.phoneNumberE164')}</label>
            <PhoneInput
              id={`${uid}-phone`}
              country="IL"
              value={phone}
              onChange={(value) => setPhone(value || '')}
              placeholder={t('account.phonePlaceholder')}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor={`${uid}-password`} className="block text-xs font-medium text-gray-700">{t('account.currentPassword')}</label>
            <input
              id={`${uid}-password`}
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('account.currentPassword')}
              autoComplete="current-password"
              required
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex gap-2 rtl:flex-row-reverse">
            <button type="submit" disabled={flow.requesting} className={`flex-1 ${PRIMARY_BTN}`}>
              {flow.requesting ? t('auth.sending') : t('account.sendVerificationCode')}
            </button>
            {prefs.isPhoneVerified && (
              <button type="button" onClick={() => { setOpen(false); flow.reset(); }} className={`flex-1 ${SECONDARY_BTN}`}>
                {t('common.cancel')}
              </button>
            )}
          </div>
        </form>
      )}

      {showForm && flow.codeSent && (
        <VerificationCodeForm
          code={flow.code}
          onCodeChange={flow.setCode}
          onSubmit={() => flow.submitCode()}
          verifying={flow.verifying}
          submitLabel={t('account.confirmPhone')}
          verifyingLabel={t('account.confirming')}
        />
      )}
      <Feedback message={flow.message} error={flow.error} />

      <div className="border-t border-gray-200 pt-3 space-y-3">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            savePreferences();
          }}
        >
          <div>
            <label htmlFor={`${uid}-language`} className="block text-xs font-medium text-gray-700">{t('account.preferredLanguage')}</label>
            <select
              id={`${uid}-language`}
              className={INPUT_CLASS}
              value={prefs.preferredLanguage}
              onChange={(e) => setPrefs((prev) => ({ ...prev, preferredLanguage: e.target.value }))}
            >
              {LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.code} value={lang.code}>{t(lang.labelKey)}</option>
              ))}
            </select>
          </div>
          <button type="submit" disabled={prefsSaving} className={`w-full ${PRIMARY_BTN}`}>
            {prefsSaving ? t('common.saving') : t('common.save')}
          </button>
        </form>
        {prefsMessage && <div role="status" className="text-sm text-green-700">{prefsMessage}</div>}
      </div>
    </SettingsCard>
  );
}
