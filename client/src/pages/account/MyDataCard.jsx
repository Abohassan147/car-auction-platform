import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { useAuth } from '../../context/AuthContext';
import PasswordField from '../../components/PasswordField';
import { getErrorMessage } from '../../utils/errorHandler';
import { PRIMARY_BTN, SECONDARY_BTN, SettingsCard } from './SettingsCard';

const DANGER_BTN = 'min-h-tap rounded-lg bg-red-600 px-4 py-2 text-white font-semibold transition disabled:opacity-60 hover:bg-red-700';

/** Hands the browser a file to save, made from data that is already in memory. */
function saveAsFile(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * "My information" card: download everything the site holds that the user gave or
 * did, and close the account. Closing asks for the password again and is refused by
 * the server while an auction, a bid, a sale or a fee is still open.
 */
export default function MyDataCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [downloading, setDownloading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const download = async () => {
    setDownloading(true);
    setError('');
    try {
      saveAsFile('my-data.json', await backend.exportMyData());
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
    } finally {
      setDownloading(false);
    }
  };

  const close = async (e) => {
    e.preventDefault();
    if (!password) return;
    setClosing(true);
    setError('');
    try {
      await backend.closeMyAccount(password);
      // The server ended the session; this forgets it here as well.
      logout();
      navigate('/');
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
      setClosing(false);
    }
  };

  return (
    <SettingsCard title={t('account.myData.title')}>
      <p className="text-sm text-gray-700">{t('account.myData.exportBody')}</p>
      <button type="button" onClick={download} disabled={downloading} className={SECONDARY_BTN}>
        {downloading ? t('common.loading') : t('account.myData.exportButton')}
      </button>

      <div className="border-t border-gray-200 pt-3 space-y-3">
        <p className="text-sm text-gray-700">{t('account.myData.deleteBody')}</p>
        {!open ? (
          <button type="button" onClick={() => setOpen(true)} className={`${SECONDARY_BTN} text-red-700 border-red-300`}>
            {t('account.myData.deleteButton')}
          </button>
        ) : (
          <form onSubmit={close} className="space-y-3">
            <PasswordField
              label={t('account.currentPassword')}
              value={password}
              onChange={setPassword}
              placeholder={t('account.currentPassword')}
              required
              autoComplete="current-password"
            />
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={closing || !password} className={DANGER_BTN}>
                {closing ? t('common.saving') : t('account.myData.deleteConfirm')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setPassword('');
                  setError('');
                }}
                className={PRIMARY_BTN}
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
      </div>
      {error && <div role="alert" className="text-sm text-red-600">{error}</div>}
    </SettingsCard>
  );
}
