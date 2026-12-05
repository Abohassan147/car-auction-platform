import React, { useEffect, useId, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../services/backend';
import TicketStatusBadge from '../components/TicketStatusBadge';
import ImagePicker from '../components/ImagePicker';
import { getErrorMessage } from '../utils/errorHandler';
import { getTicketTypeLabels } from '../utils/ticketUtils';
import { uploadDataUrls } from '../utils/uploadImages';
import { INPUT_CLASS } from '../constants/formStyles';
import { usePolicy } from '../context/PolicyContext';
import usePageTitle from '../hooks/usePageTitle';


/**
 * Contact Support page (route: /contact-support, protected). Renders a form for
 * opening a support ticket: ticket type, message, image attachments, and
 * optional car/auction reference fields. Pre-fills fields from query params
 * (e.g. when arriving from an auction) and redirects to the account page after
 * the ticket is created.
 */
export default function ContactSupport() {
  const { t } = useTranslation();
  usePageTitle(t('nav.contactSupport'));
  const formId = useId();
  const { maxTicketAttachments } = usePolicy();
  // A sale that did not go through is reported from its deal page, not as a ticket.
  const typeLabels = useMemo(() => {
    const { no_completion_of_deal: _reportedOnTheDeal, ...rest } = getTicketTypeLabels(t);
    return rest;
  }, [t]);
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const [type, setType] = useState(() => {
    const wanted = searchParams.get('type');
    return wanted && wanted !== 'no_completion_of_deal' ? wanted : 'other';
  });
  const [reason, setReason] = useState('');
  const [carMakeModel, setCarMakeModel] = useState(searchParams.get('carTitle') || '');
  const [carPlateOrVin, setCarPlateOrVin] = useState(searchParams.get('plate') || '');
  const [auctionRef, setAuctionRef] = useState(searchParams.get('auctionId') || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [attachments, setAttachments] = useState([]);

  useEffect(() => {
    // Keep state in sync when query params change (e.g. navigating from different auction)
    setType(searchParams.get('type') || 'other');
    setCarMakeModel(searchParams.get('carTitle') || '');
    setCarPlateOrVin(searchParams.get('plate') || '');
    setAuctionRef(searchParams.get('auctionId') || '');
  }, [searchParams]);

  // Uploads any image attachments (keeping only their storage keys), builds a combined
  // reason string from the form fields, opens the support ticket, and navigates to the
  // account page.
  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!reason.trim()) {
      setError(t('contactSupport.pleaseDescribeIssue'));
      return;
    }
    setSubmitting(true);
    try {
      // Only the storage key is kept: signed URLs expire, so the server re-signs the
      // key every time the ticket is opened.
      let attachmentKeys = [];
      try {
        const uploaded = await uploadDataUrls(attachments, 'ticket-attachments');
        // In the order the user picked them, not the order the uploads finished.
        attachmentKeys = attachments.map((img) => uploaded.get(img)?.key).filter(Boolean);
      } catch (uploadErr) {
        throw new Error(t('contactSupport.attachmentUploadFailed'));
      }

      const combinedReason = [
        carMakeModel && `Car: ${carMakeModel}`,
        carPlateOrVin && `Plate/VIN: ${carPlateOrVin}`,
        auctionRef && `Auction link/id: ${auctionRef}`,
        `Message: ${reason.trim()}`,
      ]
        .filter(Boolean)
        .join('\n');

      await backend.openTicket({ type, reason: combinedReason, attachments: attachmentKeys });
      setSuccess(t('contactSupport.ticketCreated'));
      navigate('/account');
    } catch (err) {
      setError(getErrorMessage(err, t('contactSupport.somethingWentWrong')));
    } finally {
      setSubmitting(false);
    }
  };

  const textField = (name, label, value, onChange) => (
    <div>
      <label htmlFor={`${formId}-${name}`} className="block text-sm font-semibold text-gray-800">{label}</label>
      <input id={`${formId}-${name}`} type="text" className={INPUT_CLASS} value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} />
    </div>
  );
  // The only check made here is that the issue was described.
  const reasonMissing = Boolean(error) && !reason.trim();

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-10 px-4 sm:px-6">
      <div className="w-full max-w-full min-w-0 lg:max-w-3xl mx-auto space-y-6">
        {/* White text needs the darker end of these colours to reach 4.5:1. */}
        <div className="rounded-3xl p-6 bg-gradient-to-r from-cyan-700 via-blue-600 to-indigo-600 text-white shadow-xl">
          <div className="text-sm uppercase tracking-wide text-[var(--card-bg)]">{t('contactSupport.title')}</div>
          <h1 className="text-3xl font-extrabold">{t('nav.contactSupport')}</h1>
          <div>{t('contactSupport.subtitle')}</div>
        </div>

        <div className="surface-card rounded-2xl shadow p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-gray-900">{t('contactSupport.openTicket')}</h2>
              <div className="text-sm text-gray-600">{t('contactSupport.openTicketDescription')}</div>
            </div>
            <TicketStatusBadge status="open" />
          </div>

          <form className="space-y-4" onSubmit={handleSubmit}>
            <div>
              <label htmlFor={`${formId}-type`} className="block text-sm font-semibold text-gray-800">{t('contactSupport.type')}</label>
              <select id={`${formId}-type`} value={type} onChange={(e) => setType(e.target.value)} className={INPUT_CLASS}>
                {Object.entries(typeLabels).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${formId}-reason`} className="block text-sm font-semibold text-gray-800">{t('contactSupport.reason')}</label>
              <textarea
                id={`${formId}-reason`}
                className={INPUT_CLASS}
                rows={5}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t('contactSupport.pleaseDescribeIssue')}
                aria-required="true"
                aria-invalid={reasonMissing ? true : undefined}
                aria-describedby={reasonMissing ? `${formId}-error` : undefined}
              />
            </div>
            <div role="group" aria-labelledby={`${formId}-attachments`} aria-describedby={`${formId}-attachments-hint`}>
              <span id={`${formId}-attachments`} className="block text-sm font-semibold text-gray-800">{t('contactSupport.attachments')}</span>
              <div className="mt-1">
                <ImagePicker images={attachments} onChange={setAttachments} max={maxTicketAttachments} variant="compact" />
              </div>
              <p id={`${formId}-attachments-hint`} className="mt-1 text-xs text-gray-500">{t('contactSupport.attachmentsHint')}</p>
            </div>
            <div className="grid md:grid-cols-2 gap-4">
              {textField('car', t('contactSupport.carMakeModel'), carMakeModel, setCarMakeModel)}
              {textField('plate', t('contactSupport.carPlateOrVin'), carPlateOrVin, setCarPlateOrVin)}
            </div>
            {textField('auction', t('contactSupport.auctionRef'), auctionRef, setAuctionRef)}

            {error && <div id={`${formId}-error`} role="alert" className="text-sm text-red-600">{error}</div>}
            {success && <div role="status" className="text-sm text-green-700">{success}</div>}

            <div className="flex items-center gap-3 rtl:flex-row-reverse">
              <button type="submit" disabled={submitting} className="min-h-tap px-4 py-2 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-60">
                {submitting ? t('contactSupport.submitting') : t('contactSupport.submit')}
              </button>
              <button type="button" onClick={() => navigate('/account')} className="min-h-tap px-4 py-2 rounded-lg border border-gray-300 text-gray-800 hover:bg-gray-50">
                {t('account.tickets')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
