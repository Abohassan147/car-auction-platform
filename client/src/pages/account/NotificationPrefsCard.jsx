import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';
import { Feedback, SettingsCard } from './SettingsCard';

const CHANNELS = [
  { key: 'emailNotifications', label: 'account.notifications.email', hint: 'account.notifications.emailHint' },
  { key: 'smsNotifications', label: 'account.notifications.sms', hint: 'account.notifications.smsHint' },
];

/** An on/off switch. The knob sits at the end of the track when on, in either direction. */
function Switch({ on, label, describedBy, disabled, onToggle }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onToggle}
      className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-60 disabled:cursor-not-allowed ${
        on ? 'justify-end bg-blue-600' : 'justify-start bg-gray-300'
      }`}
    >
      <span aria-hidden="true" className="h-5 w-5 rounded-full bg-white shadow" />
    </button>
  );
}

/**
 * Which messages the site may send by email and by SMS. Each switch saves when it is
 * flipped. Sign-in and verification codes are not covered: those are always sent.
 *
 * @param {Object} props
 * @param {object} props.prefs - From useAccountPreferences (`emailNotifications`, `smsNotifications`).
 * @param {Function} props.setPrefs
 * @param {boolean} props.prefsLoading
 */
export default function NotificationPrefsCard({ prefs, setPrefs, prefsLoading }) {
  const { t } = useTranslation();
  const [savingKey, setSavingKey] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const uid = useId();

  const toggle = async (key) => {
    const next = !prefs[key];
    setSavingKey(key);
    setMessage('');
    setError('');
    // Shown at once; put back if the server does not take it.
    setPrefs((prev) => ({ ...prev, [key]: next }));
    try {
      const res = await backend.accountUpdatePreferences({ [key]: next });
      setPrefs((prev) => ({ ...prev, [key]: typeof res?.[key] === 'boolean' ? res[key] : next }));
      setMessage(t('account.notifications.saved'));
    } catch (err) {
      setPrefs((prev) => ({ ...prev, [key]: !next }));
      setError(getErrorMessage(err, t('account.notifications.failed')));
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <SettingsCard title={t('account.notifications.title')}>
      {CHANNELS.map((channel) => (
        <div key={channel.key} className="flex items-start justify-between gap-3">
          <div className="min-w-0 text-start">
            <div className="text-sm font-medium text-gray-800">{t(channel.label)}</div>
            <div id={`${uid}-${channel.key}`} className="text-xs text-gray-600">{t(channel.hint)}</div>
          </div>
          <Switch
            on={Boolean(prefs[channel.key])}
            label={t(channel.label)}
            describedBy={`${uid}-${channel.key}`}
            disabled={prefsLoading || savingKey !== null}
            onToggle={() => toggle(channel.key)}
          />
        </div>
      ))}
      <p className="text-xs text-gray-600">{t('account.notifications.alwaysSent')}</p>
      {savingKey && <div role="status" className="text-sm text-gray-600">{t('common.saving')}</div>}
      <Feedback message={message} error={error} />
    </SettingsCard>
  );
}
