import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorMessage } from '../../utils/errorHandler';
import { formatMoney } from '../../utils/formatMoney';
import { moneyErrorMessage } from '../../utils/moneyErrors';
import ConfirmPanel from './ConfirmPanel';

const BTN = 'w-full min-h-tap px-4 py-3 rounded-xl font-semibold transition disabled:opacity-60';

/**
 * The owner, admin, chat and report buttons under the bid panel. Which ones show is
 * decided by useAuctionDetail's facts; this component only renders and dispatches.
 *
 * Featuring a listing costs money (unless the dealer plan includes it), so it is
 * confirmed first, in a panel under its button, not in a browser dialog.
 *
 * @param {Object} props
 * @param {object} props.auction
 * @param {object} props.facts
 * @param {object} props.user
 * @param {boolean} props.showChat
 * @param {boolean} props.removalRequested - A removal ticket was already sent this visit.
 * @param {Function} props.onEditCar
 * @param {Function} props.onCancel
 * @param {Function} props.onRequestRemoval
 * @param {Function} props.onToggleChat
 * @param {Function} props.onReport - Receives the ticket type.
 * @param {Function} props.onReload
 * @param {Function} props.setError
 */
export default function AuctionActions({
  auction, facts, user, showChat, removalRequested,
  onEditCar, onCancel, onRequestRemoval, onToggleChat, onReport, onReload, setError,
}) {
  const { t } = useTranslation();
  const { car, isOwner, isSeller, viewerIsAdmin, auctionEnded, canEditCar, canCancel, canRequestRemoval, canChat, canReportNoCompletion, state, deal, featureFee, featureIncluded } = facts;
  const [featuring, setFeaturing] = useState(false);
  const [confirmingFeature, setConfirmingFeature] = useState(false);
  const featureButton = useRef(null);
  // The seller's own listing, still running, not featured yet, and the option is on.
  const canFeature = isOwner && !auctionEnded && !auction.featured && featureFee > 0;

  const feature = async () => {
    setFeaturing(true);
    setError('');
    try {
      await backend.featureAuction(auction._id);
      await onReload();
    } catch (e) {
      setError(moneyErrorMessage(e, t, t('auctionDetail.featureFailed')));
    } finally {
      setFeaturing(false);
      setConfirmingFeature(false);
    }
  };

  const runAdmin = async (action, fallback) => {
    try {
      await action();
      await onReload();
    } catch (e) {
      setError(getErrorMessage(e, fallback));
    }
  };

  return (
    <>
      {deal && (
        <Link
          to={`/deals/${deal.id}`}
          className={`${BTN} block text-center border border-emerald-400/40 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/20`}
        >
          {deal.state === 'offered' ? t('deals.viewOffer') : t('deals.openRoom')}
        </Link>
      )}
      <div className="space-y-2">
        {canFeature && (
          <>
            <button
              type="button"
              ref={featureButton}
              onClick={() => setConfirmingFeature((open) => !open)}
              disabled={featuring}
              aria-expanded={confirmingFeature}
              className={`${BTN} border border-amber-300/50 bg-amber-400/15 text-amber-100 hover:bg-amber-400/20`}
            >
              {featureIncluded
                ? t('auctionDetail.featureListingIncluded')
                : t('auctionDetail.featureListing', { amount: formatMoney(featureFee) })}
            </button>
            {confirmingFeature && (
              <ConfirmPanel
                confirmLabel={t('auctionDetail.confirm.feature')}
                cancelLabel={t('common.cancel')}
                onConfirm={feature}
                onCancel={() => setConfirmingFeature(false)}
                busy={featuring}
                returnFocusTo={featureButton}
              >
                {featureIncluded
                  ? t('auctionDetail.featureIncludedConfirm')
                  : t('auctionDetail.featureConfirm', { amount: formatMoney(featureFee) })}
              </ConfirmPanel>
            )}
          </>
        )}
        {isOwner && auction.featured && !auctionEnded && (
          <div className="text-xs text-amber-200 text-center">{t('auctionDetail.featuredNow')}</div>
        )}
        {canEditCar && (
          <button type="button" onClick={onEditCar} className={`${BTN} border border-white/10 bg-white/10 text-white hover:bg-white/15`} title={t('auctionDetail.editCarTooltip')}>
            {t('auctionDetail.editCarDetails')}
          </button>
        )}
        {canCancel && (
          <button type="button" onClick={onCancel} className={`${BTN} border border-amber-400/40 bg-amber-500/15 text-amber-100 hover:bg-amber-500/20`}>
            {t('auctionDetail.cancelAuction')} ({t('auctionDetail.within1Hour')})
          </button>
        )}
        {canRequestRemoval && (
          <button type="button" onClick={onRequestRemoval} disabled={removalRequested} className={`${BTN} border border-cyan-400/40 bg-cyan-500/15 text-cyan-100 hover:bg-cyan-500/20`}>
            {removalRequested ? t('auctionDetail.requestSent') : t('auctionDetail.requestAuctionRemoval')}
          </button>
        )}
        {isOwner && !canCancel && !canRequestRemoval && !auctionEnded && (
          <div className="text-xs text-slate-400 text-center">{t('auctionDetail.cancellationViaTicket')}</div>
        )}
        {viewerIsAdmin && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => runAdmin(() => backend.adminCancelAuction(auction._id), t('auctionDetail.errors.failedToCancel'))}
              className={`${BTN} border border-red-400/50 bg-red-500/20 text-red-50 hover:bg-red-500/25`}
            >
              {t('auctionDetail.forceCancelAdmin')}
            </button>
            {state !== 'sold' && state !== 'ended' && (
              <button
                type="button"
                onClick={() => {
                  if (!car?._id) {
                    setError(t('auctionDetail.errors.carNotFound'));
                    return;
                  }
                  runAdmin(() => backend.deleteCar(car._id), t('auctionDetail.errors.failedToRemoveCar'));
                }}
                className={`${BTN} border border-red-400/50 bg-red-500/20 text-red-50 hover:bg-red-500/25`}
              >
                {t('auctionDetail.removeCarAdmin')}
              </button>
            )}
          </div>
        )}
      </div>

      {canChat && (
        <button type="button" onClick={onToggleChat} aria-expanded={showChat} className={`${BTN} border border-cyan-400/40 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/15`}>
          {showChat ? t('auctionDetail.closeChat') : isSeller ? t('auctionDetail.messageWinner') : t('auctionDetail.chatWithSeller')}
        </button>
      )}
      {user && !auctionEnded && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button type="button" onClick={() => onReport('incorrect_car_details')} className={`${BTN} border border-white/10 bg-white/10 text-white hover:bg-white/15`}>
            {t('auctionDetail.reportIncorrectDetails')}
          </button>
          <button type="button" onClick={() => onReport('fraud_or_scam')} className={`${BTN} border border-red-300/40 bg-red-500/15 text-red-100 hover:bg-red-500/20`}>
            {t('auctionDetail.reportFraudScam')}
          </button>
        </div>
      )}
      {user && canReportNoCompletion && (
        <button type="button" onClick={() => onReport('no_completion_of_deal')} className={`${BTN} border border-amber-300/40 bg-amber-500/15 text-amber-100 hover:bg-amber-500/20`}>
          {t('auctionDetail.reportNoCompletion')}
        </button>
      )}
    </>
  );
}
