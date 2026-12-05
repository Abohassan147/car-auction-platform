import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal, { ModalActions } from './Modal';
import { backend } from '../services/backend';
import { getErrorMessage } from '../utils/errorHandler';

/**
 * Report dialog shared by the auction card and the detail page: incorrect details,
 * fraud, owner correction/removal requests and no-completion reports. Owns the reason
 * text and submission state; resets them every time it opens.
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {string} props.type - Ticket type.
 * @param {string} props.auctionId
 * @param {string} [props.carId]
 * @param {Function} props.onClose
 * @param {Function} [props.onSent] - Called after a successful submission.
 */
export default function ReportAuctionModal({ open, type, auctionId, carId, onClose, onSent }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const fieldId = useId();

  useEffect(() => {
    if (open) {
      setReason('');
      setError('');
      setSubmitting(false);
    }
  }, [open, type]);

  const title = type === 'no_completion_of_deal'
    ? t('auctionDetail.reportModal.titleNoCompletion')
    : type === 'fraud_or_scam'
      ? t('auctionDetail.reportModal.titleFraud')
      : t('auctionDetail.reportModal.titleIncorrect');

  const submit = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(t('auctionDetail.reportModal.reasonRequired'));
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      if (type === 'no_completion_of_deal') {
        await backend.reportNoCompletion(auctionId, { reason: trimmed });
      } else {
        await backend.openTicket({ auctionId, carId, reason: trimmed, type });
      }
      onSent?.(type);
      onClose();
    } catch (e) {
      setError(getErrorMessage(e, t('auctionDetail.reportModal.failedToSubmit')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} labelledBy="report-auction-title">
      <h3 id="report-auction-title" className="text-xl font-bold">{title}</h3>
      <p id={`${fieldId}-help`} className="text-sm text-slate-300">{t('auctionDetail.reportModal.description')}</p>
      <textarea
        className="w-full rounded-xl border border-white/10 bg-slate-800/80 px-3 py-2 text-white placeholder:text-slate-400"
        rows={4}
        aria-label={t('auctionDetail.reportModal.describeIssue')}
        aria-required="true"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${fieldId}-help ${fieldId}-error` : `${fieldId}-help`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={t('auctionDetail.reportModal.describeIssue')}
      />
      {error && <div id={`${fieldId}-error`} role="alert" className="text-sm text-red-400">{error}</div>}
      <ModalActions>
        <button type="button" onClick={onClose} className="min-h-tap px-4 py-2 rounded-lg border border-white/10 hover:bg-white/10">
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={submitting}
          className="min-h-tap px-4 py-2 rounded-lg bg-cyan-700 text-white font-semibold hover:bg-cyan-800 disabled:opacity-60"
        >
          {submitting ? t('auth.sending') : t('auctionDetail.reportModal.submitReport')}
        </button>
      </ModalActions>
    </Modal>
  );
}
