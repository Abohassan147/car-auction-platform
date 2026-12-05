import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Avatar from '../../components/Avatar';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';
import { readFileAsDataUrl } from '../../utils/uploadImages';
import { usePolicy } from '../../context/PolicyContext';

/**
 * Avatar with the "change picture" upload. Validates the file, uploads it as a data
 * URL and refreshes the session user so the new picture persists across reloads.
 *
 * @param {Object} props
 * @param {object} props.user
 * @param {Function} [props.refreshUser]
 */
export default function ProfilePictureCard({ user, refreshUser }) {
    const { t } = useTranslation();
  const { maxProfilePictureBytes } = usePolicy();
  const [picture, setPicture] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const url = typeof user?.profilePicture === 'string' ? user.profilePicture : user?.profilePicture?.url;
    setPicture(url || null);
  }, [user]);

  const onPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select an image file');
      return;
    }
        if (file.size > maxProfilePictureBytes) {
      setError(`File size must be less than ${Math.round(maxProfilePictureBytes / (1024 * 1024))}MB`);
      return;
    }
    setError('');
    setMessage('');
    setLoading(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await backend.accountUpdateProfilePicture({ file: dataUrl, contentType: file.type });
      const url = res?.profilePicture?.url || (typeof res?.profilePicture === 'string' ? res.profilePicture : null);
      if (!url) throw new Error('Failed to get profile picture URL from server');
      setPicture(url);
      setMessage(res?.message || t('account.profilePictureUpdated'));
      await refreshUser?.();
    } catch (err) {
      setError(getErrorMessage(err, t('account.somethingWentWrong')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-shrink-0">
      <Avatar
        src={picture}
        name={user?.name}
        size="lg"
        className="border-2 border-gray-300"
        onError={() => setError('Failed to load profile picture. Please try uploading again.')}
      />
      {/* The picker stays in the tab order (it is only hidden from sight) and its label shows the focus. */}
      <label className="relative mt-2 block rounded focus-within:ring-2 focus-within:ring-blue-500">
        <input type="file" accept="image/*" className="sr-only" onChange={onPick} disabled={loading} />
        <span className="text-xs text-blue-600 hover:text-blue-700 font-semibold cursor-pointer flex min-h-tap sm:min-h-0 items-center justify-center text-center">
          {loading ? t('common.saving') : t('account.changePicture')}
        </span>
      </label>
      {message && <div role="status" className="text-xs text-green-700 mt-1">{message}</div>}
      {error && <div role="alert" className="text-xs text-red-600 mt-1">{error}</div>}
    </div>
  );
}
