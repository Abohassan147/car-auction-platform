import { motion, useReducedMotion } from 'framer-motion';
import useEntrance from './useEntrance';
import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import CountdownPill from './CountdownPill';
import StatusPill from './StatusPill';
import BidMetaBar from './BidMetaBar';
import ReportAuctionModal from './ReportAuctionModal';
import { useAuth } from '../context/AuthContext';
import useReportAuction from '../hooks/useReportAuction';
import { formatMoney } from '../utils/formatMoney';
import { formatNumber } from '../utils/format';
import { carTitle } from '../utils/carTitle';
import { idOf, sameId } from '../utils/ids';
import { deriveState, isFinalState } from '../utils/auctionStatus';
import { getCarFallback, resolveCarImage, resolveCarImages } from '../utils/imageFallbacks';

/**
 * Clickable auction card: cover image, title, plate/mileage, current high bid,
 * a "verified dealer" badge when the seller is one (`auction.dealer`),
 * status/countdown pills and the bid meta bar. Logged-in users get the contextual
 * report actions (incorrect details, fraud, owner corrections, no-completion), all
 * served by one ReportAuctionModal. The title is a real link to the auction, stretched
 * over the whole card, so the card can be opened in a new tab, is found by search
 * engines, and holds no button inside another button: the report and watch buttons sit
 * above the link. Parents may pass `onClick` to handle the navigation themselves.
 *
 * @param {Object} props
 * @param {Object} props.auction - Auction record (with nested carId, media, prices, timestamps, seller/winner).
 * @param {Function} [props.onClick] - Click/keyboard handler invoked when the card is activated.
 * @param {('md'|'lg')} [props.size] - Visual size variant controlling padding and image height.
 * @param {React.ReactNode} [props.action] - Optional action element rendered in the card body (clicks are isolated from the card).
 */
export default function AuctionCard({ auction, onClick, size = 'md', action, index = 0 }) {
  const entrance = useEntrance(index);
  const reduced = useReducedMotion();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { report, openReport, closeReport } = useReportAuction();
  const car = auction.carId || {};
  const state = deriveState(auction);
  const mediaCover = resolveCarImage(
    auction.media?.find((m) => m?.cover && m?.url)?.url || auction.media?.[0]?.url
  );
  const cover = mediaCover || resolveCarImages(car.images)[0] || getCarFallback();
  const title = carTitle(car, t);
  // Set by the server only when the seller is a verified dealer.
  const dealerName = auction.dealer?.businessName || '';
  const cardPadding = size === 'lg' ? 'p-5' : 'p-4';
  const imageHeight = size === 'lg' ? 'h-60' : 'h-48';

  const sellerId = idOf(auction.sellerUserId) || idOf(car.createdBy);
  const isEnded = isFinalState(state);
  const isSeller = Boolean(user && sameId(sellerId, user.id));
  const isWinner = Boolean(user && sameId(auction.winnerUserId, user.id));
  const canReportNoCompletion = isEnded && (isSeller || isWinner);

  const meta = useMemo(() => ({
    current: auction.currentPrice || auction.startPrice,
    start: auction.startPrice,
    bids: auction.bidsCount || 0,
    endsAt: auction.endsAt,
    startsAt: auction.startsAt,
  }), [auction.currentPrice, auction.startPrice, auction.bidsCount, auction.endsAt, auction.startsAt]);

  const reportButton = (type, label, className) => (
    <button
      type="button"
      onClick={() => openReport(type)}
      className={`relative z-10 px-3 py-1 rounded-full border ${className}`}
    >
      {label}
    </button>
  );

  return (
    <>
      <motion.div
        {...entrance}
        whileHover={reduced ? undefined : { y: -4, transition: { duration: 0.18 } }}
        className="group relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-slate-900/80 via-slate-900/60 to-slate-800/70 shadow-lg hover:shadow-[0_12px_32px_rgba(34,211,238,0.14)] transition-shadow duration-300 w-full max-w-full min-w-0 h-full flex flex-col focus-within:ring-2 focus-within:ring-cyan-400"
      >
        <div className={`${imageHeight} shrink-0 overflow-hidden ${cardPadding}`}>
          <div className="relative h-full w-full rounded-xl overflow-hidden bg-slate-800">
            <img src={cover} alt={title} className="h-full w-full max-w-full object-contain motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.035]" />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/20 to-transparent" />
            <div className="absolute top-3 inset-x-3 flex flex-wrap items-center gap-2">
              <StatusPill status={state} />
              {auction.featured && !isEnded && (
                <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-400 text-slate-900 shadow">
                  {t('auctionCard.featured')}
                </span>
              )}
              {!isEnded && <CountdownPill status={state} endsAt={meta.endsAt} startsAt={meta.startsAt} />}
            </div>
          </div>
        </div>
        <div className={`${cardPadding} pt-0 space-y-3 flex-1 flex flex-col`}>
          <div className="flex items-start justify-between gap-3 min-w-0">
            <div className="min-w-0 flex-1">
              <p className="text-xs uppercase tracking-[0.25em] text-slate-400">{t('auctionCard.lot')}</p>
              <h3 className="text-lg font-semibold text-white leading-tight break-words">
                <Link
                  to={`/auctions/${idOf(auction)}`}
                  onClick={(e) => {
                    // A plain click goes through the parent when it has its own way of
                    // opening the auction; a new-tab click is left to the browser.
                    if (!onClick || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    onClick(e);
                  }}
                  className="focus:outline-none after:absolute after:inset-0 after:content-['']"
                >
                  {title}
                </Link>
              </h3>
              <p className="text-sm text-slate-400 mt-1 break-words overflow-hidden">
                {car.plateNumber ? t('auctionCard.plate', { plate: car.plateNumber }) : t('auctionCard.unverifiedPlate')}
                <br />
                {car.mileage ? t('auctionCard.mileage', { mileage: formatNumber(car.mileage) }) : t('auctionCard.mileageNA')}
              </p>
            </div>
            <div className="text-end shrink-0">
              <p className="text-[11px] text-slate-400">{t('auctionCard.highBid')}</p>
              <p className="text-xl font-bold text-cyan-200">{formatMoney(meta.current)}</p>
            </div>
          </div>
          {dealerName && (
            <div className="min-w-0">
              <span className="ui-badge-success" title={dealerName}>
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5 shrink-0">
                  <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.7-9.3a1 1 0 00-1.4-1.4L9 10.58 7.7 9.3a1 1 0 00-1.4 1.4l2 2a1 1 0 001.4 0l4-4z"
                  />
                </svg>
                <span className="shrink-0">{t('auctionCard.verifiedDealer')}</span>
                <bdi className="min-w-0 truncate font-normal">{dealerName}</bdi>
              </span>
            </div>
          )}
          {action && (
            <div className="flex justify-end">
              <div className="relative z-10">{action}</div>
            </div>
          )}
          {user && !isEnded && (
            <div className="flex flex-wrap gap-2 text-xs">
              {reportButton('incorrect_car_details', t('auctionDetail.reportIncorrectDetails'), 'border-white/10 text-white bg-white/10 hover:bg-white/15')}
              {reportButton('fraud_or_scam', t('auctionDetail.reportFraudScam'), 'border-red-300/40 text-red-100 bg-red-500/10 hover:bg-red-500/15')}
              {isSeller && (
                <div className="w-full pt-1">
                  <div className="text-[11px] uppercase tracking-[0.2em] text-slate-400 mb-1">{t('auctionDetail.ownerActions')}</div>
                  <div className="flex flex-wrap gap-2">
                    {reportButton('incorrect_car_details', t('auctionDetail.requestDataCorrection'), 'border-cyan-300/40 text-cyan-100 bg-cyan-500/10 hover:bg-cyan-500/15')}
                    {reportButton('request_car_removal', t('auctionDetail.requestCarRemoval'), 'border-amber-300/40 text-amber-100 bg-amber-500/10 hover:bg-amber-500/15')}
                  </div>
                </div>
              )}
            </div>
          )}
          {user && canReportNoCompletion && (
            <div className="flex flex-wrap gap-2 text-xs">
              {reportButton('no_completion_of_deal', t('auctionDetail.reportNoCompletion'), 'border-amber-300/40 text-amber-100 bg-amber-500/10 hover:bg-amber-500/15')}
            </div>
          )}
          <div className="mt-auto pt-1">
            <BidMetaBar currentBid={meta.current} startBid={meta.start} bidsCount={meta.bids} status={state} />
          </div>
        </div>
        <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-cyan-500/10 via-transparent to-transparent pointer-events-none opacity-0 group-hover:opacity-100 transition" />
      </motion.div>
      <ReportAuctionModal
        open={report.open}
        type={report.type}
        auctionId={auction._id}
        carId={car._id}
        onClose={closeReport}
      />
    </>
  );
}
