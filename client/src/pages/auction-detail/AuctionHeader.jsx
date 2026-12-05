import React from 'react';
import { useTranslation } from 'react-i18next';
import Countdown from '../../components/Countdown';
import Pill from '../../components/Pill';
import { AUCTION_STATE_TONES, getAuctionStatusLabel } from '../../utils/auctionStatus';
import { carTitle } from '../../utils/carTitle';
import ConnectionChip from './ConnectionChip';
import ShareButton from './ShareButton';
import { LAST_MINUTE_MS } from './liveSignals';

/**
 * Lot number, state pill, countdown pill (urgent in its last minute), the note that
 * the end just moved, how the page is kept current, the admin marker; then the car
 * title with the share button, and the description.
 * @param {Object} props
 * @param {object} props.auction
 * @param {object} props.facts - From useAuctionDetail.
 * @param {boolean} [props.timeExtended] - A late bid has just pushed the end out.
 */
export default function AuctionHeader({ auction, facts, timeExtended = false }) {
  const { t } = useTranslation();
  const { car, state, countdownTarget, viewerIsAdmin } = facts;
  const title = carTitle(car, t);
  const showExtended = timeExtended && state === 'live';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0">
        <Pill tone="slate" className="shrink-0">{t('auctionDetail.lot')} #{auction._id?.slice(-6)}</Pill>
        <Pill tone={AUCTION_STATE_TONES[state] || 'slate'}>{getAuctionStatusLabel(state, t)}</Pill>
        {state === 'live' && (
          <Pill tone="cyan">{t('auctionDetail.timeRemaining')}: <Countdown target={countdownTarget} urgentUnderMs={LAST_MINUTE_MS} /></Pill>
        )}
        {state === 'upcoming' && countdownTarget && (
          <Pill tone="cyan">{t('auctionDetail.startsIn')} <Countdown target={countdownTarget} /></Pill>
        )}
        {/* Always there, so a screen reader is told when the words appear. */}
        <span role="status" className={showExtended ? 'ui-badge-info animate-slide-in' : 'sr-only'}>
          {showExtended ? t('auctionDetail.countdown.timeExtended') : ''}
        </span>
        <ConnectionChip state={state} />
        {viewerIsAdmin && <Pill tone="amber">{t('auctionDetail.adminOverride')}</Pill>}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3 min-w-0">
        <h1 className="text-2xl sm:text-3xl md:text-4xl font-extrabold text-white leading-tight break-words min-w-0">
          {title}
        </h1>
        <ShareButton auctionId={auction._id} title={title} className="shrink-0" />
      </div>
      <p className="text-slate-300 max-w-3xl break-words min-w-0">{car.description || t('auctionDetail.noDescription')}</p>
    </div>
  );
}
