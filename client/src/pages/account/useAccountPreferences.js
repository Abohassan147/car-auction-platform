import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';

const EMPTY_PREFS = {
  preferredLanguage: 'en',
  phone: '',
  pendingPhone: '',
  isPhoneVerified: false,
  // On unless the user turned them off (NotificationPrefsCard saves these itself).
  emailNotifications: true,
  smsNotifications: true,
};

/**
 * Loads and saves the account preferences (language, phone status), and loads the
 * notification switches.
 * @param {object|null} user - Loading is skipped while signed out.
 */
export default function useAccountPreferences(user) {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState(EMPTY_PREFS);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!user) return;
    setError('');
    setLoading(true);
    try {
      const res = await backend.accountPreferences();
      setPrefs((prev) => ({
        ...prev,
        preferredLanguage: res?.preferredLanguage || prev.preferredLanguage,
        phone: res?.phone || '',
        pendingPhone: res?.pendingPhone || '',
        isPhoneVerified: Boolean(res?.isPhoneVerified),
        emailNotifications: res?.emailNotifications !== false,
        smsNotifications: res?.smsNotifications !== false,
      }));
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
    } finally {
      setLoading(false);
    }
  }, [t, user]);

  useEffect(() => { load(); }, [load]);

  const save = useCallback(async () => {
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const res = await backend.accountUpdatePreferences({ preferredLanguage: prefs.preferredLanguage });
      setPrefs((prev) => ({ ...prev, preferredLanguage: res?.preferredLanguage || prev.preferredLanguage }));
      setMessage(res?.message || t('account.preferencesUpdated'));
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
    } finally {
      setSaving(false);
    }
  }, [prefs.preferredLanguage, t]);

  return { prefs, setPrefs, prefsLoading: loading, prefsSaving: saving, prefsMessage: message, prefsError: error, savePreferences: save };
}
