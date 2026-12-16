import React, { useEffect, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import LivePrice from './LivePrice';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../utils/formatMoney';
import { formatNumber } from '../../utils/format';
import { bidderLabel } from '../../utils/bidderLabel';

/**
 * The specs shown for a car. Core facts always show; everything else appears only
 * when the seller (or the plate lookup) provided a value, so the panel never fills
 * with "Not available".
 * @param {object} car
 * @param {Function} t
 * @returns {Array<{label: string, value: string}>}
 */
function buildSpecs(car, t) {
  const na = t('auctionDetail.notAvailable');
  return [
    { label: t('auctionDetail.plate'), value: car.plateNumber || na },
    { label: t('auctionDetail.year'), value: car.year || na },
    { label: t('auctionDetail.mileage'), value: car.mileage ? `${formatNumber(car.mileage)} km` : na },
    { label: t('auctionDetail.roadworthy'), value: car.isDamaged ? t('auctionDetail.reportedDamage') : t('auctionDetail.clear') },
    { label: t('auctionDetail.color'), value: car.color },
    { label: t('auctionDetail.fuelType'), value: car.fuelType },
    { label: t('auctionDetail.hand'), value: Number.isFinite(car.hand) ? String(car.hand) : '' },
    { label: t('auctionDetail.vin'), value: car.vin },
    { label: t('auctionDetail.commercialName'), value: car.kinuyMishari },
    { label: t('auctionDetail.ownership'), value: car.governmentalMeta?.ownership },
    { label: t('auctionDetail.licenseValid'), value: car.governmentalMeta?.licenseValidUntil },
  ].filter((spec) => spec.value);
}

/**
 * Price block (highest bid, start, leading bidder, bid count) and the specs grid.
 * Who the seller is has its own panel (SellerPanel).
 * @param {Object} props
 * @param {object} props.auction
 * @param {object} props.facts
 * @param {number|null} [props.viewers] - Browsers with this auction open right now, when known.
 * @param {number} [props.priceBump] - Moves each time a new bid arrives; the price
 *   bumps once when it does. 0 until the first one, so nothing moves on load.
 */
export default function AuctionSummary({ auction, facts, signedIn, viewers = null, priceBump = 0 }) {
  const { t } = useTranslation();
  const { car, topBid } = facts;
  const priceBox = useRef(null);
  const reduced = useReducedMotion();
  const leading = Boolean(signedIn) && facts.standing === 'leading';
  const wasLeading = useRef(leading);

  useEffect(() => {
    const tookLead = leading && !wasLeading.current;
    wasLeading.current = leading;
    if (!tookLead || reduced) return;

    let cancelled = false;
    async function celebrate() {
      const confetti = (await import('canvas-confetti')).default;
      if (cancelled || !priceBox.current) return;
      const box = priceBox.current.getBoundingClientRect();
      const x = (box.left + box.width / 2) / window.innerWidth;
      const y = (box.top + box.height / 2) / window.innerHeight;
      if (y < 0 || y > 1) return;
      confetti({
        origin: { x, y }, disableForReducedMotion: true,
        particleCount: 28, spread: 105, ticks: 48, startVelocity: 16,
        gravity: 0.65, scalar: 0.65, colors: ['#67e8f9', '#a5b4fc', '#99f6e4'],
      });
    }
    // A missing optional chunk must never interfere with bidding.
    celebrate().catch(() => {});
    return () => { cancelled = true; };
  }, [leading, reduced]);

  const specs = buildSpecs(car, t);
  return (
    <>
      <div className="flex items-start justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <div className="text-sm text-slate-400">{t('auctionDetail.highestBid')}</div>
          <div ref={priceBox} className="relative w-fit max-w-full text-2xl sm:text-3xl font-extrabold text-cyan-200">
            {priceBump > 0 && <span key={priceBump} aria-hidden="true" className="price-glow" />}
            <LivePrice value={auction.currentPrice || auction.startPrice} />
          </div>
          <div className="text-xs text-slate-400 mt-1 break-words">{t('auctionDetail.startingAt')} {formatMoney(auction.startPrice)}</div>
          {topBid && (
            <div className="text-xs text-slate-300 mt-1 break-words">
              {t('auctionDetail.leadingBidder')}: <span className="font-semibold text-white">{bidderLabel(topBid, t)}</span>
            </div>
          )}
        </div>
        <div className="text-end shrink-0">
          <div className="text-sm text-slate-400">{t('auctionDetail.totalBids')}</div>
          <div className="text-2xl font-bold text-white">{auction.bidsCount || 0}</div>
          {viewers > 0 && (
            <div className="text-xs text-emerald-300 mt-1 flex items-center justify-end gap-1.5">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
              {t('auctionDetail.watchingNow', { count: viewers })}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3 text-sm text-slate-200 min-w-0">
        {specs.map((spec) => (
          <div key={spec.label} className="rounded-2xl border border-white/5 bg-white/5 px-3 py-2 min-w-0 overflow-hidden">
            <div className="text-xs uppercase tracking-[0.2em] text-slate-400 truncate">{spec.label}</div>
            <div className="font-semibold text-white mt-1 truncate" title={spec.value}>{spec.value}</div>
          </div>
        ))}
      </div>
    </>
  );
}
