import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal, { ModalActions } from '../../components/Modal';
import ImagePicker from '../../components/ImagePicker';
import { backend } from '../../services/backend';
import { getErrorCode, getErrorMessage } from '../../utils/errorHandler';
import { toStoredImageRefs, uploadDataUrls } from '../../utils/uploadImages';
import { usePolicy } from '../../context/PolicyContext';

const GHOST = 'min-h-tap px-4 py-2 rounded-lg border border-white/10 hover:bg-white/10 disabled:opacity-60';
const TEXTAREA = 'mt-2 w-full rounded-xl border border-white/10 bg-slate-800/80 px-3 py-2 text-white';

/**
 * Runs an async action with a local error/busy state; the three small modals share it.
 * @param {Function} action
 * @param {string} fallback - Error text when the server gives none.
 * @returns {{busy: boolean, error: string, setError: Function, run: Function}}
 */
function useModalAction(fallback, byCode = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action) => {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(byCode[getErrorCode(e)] || getErrorMessage(e, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/**
 * "Cancel this auction?" confirmation for the owner inside the self-cancel window.
 */
export function CancelAuctionModal({ open, onClose, auctionId, onDone }) {
  const { t } = useTranslation();
  const { busy, error, run } = useModalAction(t('auctionDetail.errors.failedToCancel'));
  return (
    <Modal open={open} onClose={onClose} labelledBy="cancel-auction-title">
      <h3 id="cancel-auction-title" className="text-xl font-bold">{t('auctionDetail.cancelAuction')}</h3>
      <p className="text-sm text-slate-300">{t('auctionDetail.cancelAuctionDescription')}</p>
      {error && <div role="alert" className="text-sm text-red-400">{error}</div>}
      <ModalActions>
        <button type="button" onClick={onClose} className={GHOST}>{t('auctionDetail.keepRunning')}</button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(async () => {
            await backend.cancelAuction(auctionId);
            onClose();
            await onDone();
          })}
          className="min-h-tap px-4 py-2 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-500 disabled:opacity-60"
        >
          {t('auctionDetail.confirmCancel')}
        </button>
      </ModalActions>
    </Modal>
  );
}

/**
 * Owner's "request auction removal" ticket, used once the self-cancel window closed.
 */
export function RequestRemovalModal({ open, onClose, auctionId, carId, onDone }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const { busy, error, setError, run } = useModalAction(t('auctionDetail.errors.failedToSubmitRequest'));
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const submit = () => {
    if (!reason.trim()) {
      setError(t('auctionDetail.reportModal.reasonRequired'));
      return;
    }
    run(async () => {
      await backend.openTicket({ auctionId, carId, reason: reason.trim(), type: 'request_auction_stop' });
      onDone();
      onClose();
    });
  };
  return (
    <Modal open={open} onClose={onClose} labelledBy="request-removal-title">
      <h3 id="request-removal-title" className="text-xl font-bold">{t('auctionDetail.requestAuctionRemoval')}</h3>
      <p className="text-sm text-slate-300">{t('auctionDetail.requestAuctionRemovalDescription')}</p>
      <label className="block text-sm text-slate-300">
        {t('auctionDetail.ticketReason')} ({t('common.required')})
        <textarea className={TEXTAREA} rows={4} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && <div role="alert" className="text-sm text-red-400">{error}</div>}
      <ModalActions>
        <button type="button" onClick={onClose} className={GHOST}>{t('common.close')}</button>
        <button type="button" onClick={submit} disabled={busy} className="min-h-tap px-4 py-2 rounded-lg bg-cyan-600 text-white font-semibold hover:bg-cyan-500 disabled:opacity-60">
          {t('auctionDetail.submitRequest')}
        </button>
      </ModalActions>
    </Modal>
  );
}

/**
 * Owner's edit of description and photos. New photos are uploaded first; if any
 * upload fails the save is aborted so the seller's new pictures are never silently
 * dropped.
 */
export function EditCarModal({ open, onClose, car, onSaved }) {
  const { t } = useTranslation();
  const { maxListingImages } = usePolicy();
  const [description, setDescription] = useState('');
  const [images, setImages] = useState([]);
  const [preview, setPreview] = useState(null);
  const { busy, error, setError, run } = useModalAction(t('auctionDetail.errors.failedToUpdateCar'), {
    LISTING_LOCKED: t('auctionDetail.errors.listingLocked'),
  });

  // Seed the form when the modal opens (or a different car is edited), never when
  // the car object is merely refreshed by a poll: that wiped the seller's edits every
  // five seconds on a live auction.
  const carId = car?._id;
  useEffect(() => {
    if (!open) return;
    setDescription(car?.description || '');
        setImages((car?.images || []).slice(0, maxListingImages));
    setPreview(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, carId, maxListingImages]);

  const save = () => run(async () => {
    let uploaded;
    try {
      uploaded = await uploadDataUrls(images, 'car-images');
    } catch (uploadErr) {
      setError(t('validation.mediaUploadFailed'));
      return;
    }
    await backend.updateCar(car._id, { description, images: toStoredImageRefs(images, uploaded) });
    onClose();
    await onSaved();
  });

  return (
    <>
      <Modal open={open} onClose={onClose} size="lg" labelledBy="edit-car-title">
        <h3 id="edit-car-title" className="text-xl font-bold">{t('auctionDetail.editCarDetails')}</h3>
        <p className="text-sm text-slate-300">{t('auctionDetail.editCarDescription')}</p>
        <label className="block text-sm text-slate-300">
          {t('auctionDetail.description')}
          <textarea className={TEXTAREA} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <ImagePicker images={images} onChange={setImages} max={maxListingImages} variant="dark" onPreview={setPreview} />
        {error && <div role="alert" className="text-sm text-red-400">{error}</div>}
        <ModalActions>
          <button type="button" onClick={onClose} className={GHOST}>{t('common.cancel')}</button>
          <button type="button" onClick={save} disabled={busy} className="min-h-tap px-4 py-2 rounded-lg bg-white/90 text-slate-900 font-semibold hover:bg-white disabled:opacity-60">
            {busy ? t('common.saving') : t('auctionDetail.saveChanges')}
          </button>
        </ModalActions>
      </Modal>
      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} size="xl" bare>
        <img src={preview || ''} alt={t('auctionDetail.images')} className="w-full max-h-[80vh] object-contain rounded-2xl border border-white/20 shadow-2xl" />
        <button
          type="button"
          onClick={() => setPreview(null)}
          className="absolute top-3 end-3 min-h-tap rounded-full bg-black/70 text-white px-4 py-1 text-sm border border-white/40 hover:bg-black/90"
        >
          {t('common.close')}
        </button>
      </Modal>
    </>
  );
}
