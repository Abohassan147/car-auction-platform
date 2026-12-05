import React, { useEffect, useMemo, useState, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import CountdownPill from './CountdownPill';
import StatusPill from './StatusPill';
import BidMetaBar from './BidMetaBar';
import { formatMoney } from '../utils/formatMoney';
import { getCarFallback, resolveCarImage, resolveCarImages } from '../utils/imageFallbacks';
import { carTitle } from '../utils/carTitle';
import { formatNumber } from '../utils/format';
import { deriveState } from '../utils/auctionStatus';
import { formatDateTime } from '../utils/formatTime';

const SWIPE_THRESHOLD = 60;
const AUTO_SLIDE_INTERVAL = 5200;
export default function HeroAuctionSlider({ auctions = [] }) {
  const { t, i18n } = useTranslation();
  const slides = useMemo(() => {
    if (!auctions.length) return [];
    return auctions
      .map((a) => {
        const car = a.carId || {};
        const cover = resolveCarImages(car.images)[0]
          || resolveCarImage(a.media?.find((m) => m?.cover && m?.url)?.url);
        return {
          id: a._id,
          title: carTitle(car, t),
          subtitle: `${car.plateNumber ? t('auctionCard.plate', { plate: car.plateNumber }) : t('auctionCard.unverifiedPlate')} | ${car.mileage ? t('auctionCard.mileage', { mileage: formatNumber(car.mileage) }) : t('auctionCard.mileageNA')}`,
          image: cover,
          bid: a.currentPrice || a.startPrice,
          startBid: a.startPrice,
          bidsCount: a.bidsCount || 0,
          status: deriveState(a),
          endsAt: a.endsAt,
          startsAt: a.startsAt,
          href: `/auctions/${a._id}`,
        };
      });
  }, [auctions, t]);

  const [idx, setIdx] = useState(0);
  const [direction, setDirection] = useState(0);
  const [brokenSlideIds, setBrokenSlideIds] = useState(() => new Set());
  const hasSlides = slides.length > 0;
  const intervalRef = useRef(null);

  useEffect(() => {
    if (!hasSlides) return undefined;
    if (idx >= slides.length) {
      setIdx(0);
    }
    return undefined;
  }, [hasSlides, idx, slides.length]);

  // Function to reset the auto-slide timer
  const resetTimer = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (slides.length >= 2) {
      intervalRef.current = setInterval(() => {
        setDirection(1);
        setIdx((i) => (i + 1) % slides.length);
      }, AUTO_SLIDE_INTERVAL);
    }
  }, [slides.length]);

  // Set up auto-slide timer initially
  useEffect(() => {
    resetTimer();
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [resetTimer]);

  const variants = {
    enter: (dir) => ({
      opacity: 0,
      x: dir > 0 ? 40 : -40,
      scale: 1.01,
    }),
    center: { opacity: 1, x: 0, scale: 1 },
    exit: (dir) => ({
      opacity: 0,
      x: dir > 0 ? -40 : 40,
      scale: 1.01,
    }),
  };

  const goNext = () => {
    if (slides.length < 2) return;
    setDirection(1);
    setIdx((i) => (i + 1) % slides.length);
    resetTimer(); // Reset timer after manual navigation
  };

  const goPrev = () => {
    if (slides.length < 2) return;
    setDirection(-1);
    setIdx((i) => (i - 1 + slides.length) % slides.length);
    resetTimer(); // Reset timer after manual navigation
  };

  if (!hasSlides) {
    return (
      <div className="relative w-full max-w-full min-w-0 h-[420px] md:h-[520px] overflow-hidden rounded-3xl border border-white/10 bg-slate-900 shadow-2xl flex items-center justify-center">
        <div className="text-center px-6">
          <p className="text-xs uppercase tracking-[0.35em] text-slate-400">{t('home.liveAuctions')}</p>
          <p className="text-2xl font-semibold text-white mt-3">{t('heroSlider.noAuctions')}</p>
          <p className="text-sm text-slate-400 mt-2">{t('heroSlider.checkBackSoon')}</p>
        </div>
      </div>
    );
  }

  const active = slides[idx] || slides[0];
  const activeFallback = getCarFallback();
  const activeImage = brokenSlideIds.has(active.id) ? activeFallback : (active.image || activeFallback);
  const isUpcoming = active.status === 'upcoming';
  const featureLabel = active.status === 'live'
    ? t('heroSlider.liveAuctionFeature')
    : isUpcoming
      ? t('heroSlider.upcomingAuction')
      : active.status === 'ended' || active.status === 'sold'
        ? t('heroSlider.auctionResult')
        : t('heroSlider.auctionFeature');
  const startsOnLabel = isUpcoming && active.startsAt
    ? t('heroSlider.startsOn', {
      date: formatDateTime(active.startsAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
    })
    : '';

  return (
    <div className="relative w-full max-w-full min-w-0 h-[420px] md:h-[520px] overflow-hidden rounded-3xl border border-white/10 bg-slate-900 shadow-2xl">
      <AnimatePresence initial={false} custom={direction}>
        <motion.div
          key={active.id}
          className="absolute inset-0 cursor-grab active:cursor-grabbing"
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          drag={slides.length > 1 ? 'x' : false}
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.12}
          onDragEnd={(_, info) => {
            const { offset } = info;
            if (offset.x > SWIPE_THRESHOLD) {
              goPrev();
              return;
            }
            if (offset.x < -SWIPE_THRESHOLD) {
              goNext();
              return;
            }
            // Reset timer even if drag didn't trigger navigation (user interacted)
            resetTimer();
          }}
          role="presentation"
        >
          <img
            src={activeImage}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-xl"
            draggable={false}
          />
          <img
            src={activeImage}
            alt={active.title}
            className="relative h-full w-full max-w-full object-contain"
            draggable={false}
            onError={() => {
              setBrokenSlideIds((prev) => {
                if (prev.has(active.id)) return prev;
                const next = new Set(prev);
                next.add(active.id);
                return next;
              });
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-br from-slate-950/80 via-slate-950/40 to-slate-900/60" />

          <div className="absolute inset-x-0 bottom-0 p-4 sm:p-6 md:p-10 flex flex-col md:flex-row md:items-end md:justify-between gap-4 sm:gap-6 min-w-0">
            <div className="space-y-3 max-w-2xl min-w-0">
              <div className="flex items-center gap-3 min-w-0 flex-wrap">
                <StatusPill status={active.status} />
                {active.status !== 'ended' && active.status !== 'sold' && (
                  <CountdownPill status={active.status} endsAt={active.endsAt} startsAt={active.startsAt} />
                )}
              </div>
              <div className="min-w-0">
                <p className={`text-xs uppercase tracking-[0.3em] break-words ${isUpcoming ? 'text-cyan-200 font-semibold' : 'text-slate-300'}`}>{featureLabel}</p>
                <h2 className="text-2xl sm:text-3xl md:text-5xl font-extrabold text-white leading-tight drop-shadow break-words">{active.title}</h2>
                <p className="text-slate-300 mt-2 max-w-xl break-words">{active.subtitle}</p>
                {startsOnLabel && (
                  <p className="text-sm text-cyan-100 mt-1 break-words">{startsOnLabel}</p>
                )}
              </div>
              <div className="flex items-center gap-4">
                <div>
                  <p className="text-xs text-slate-400 uppercase tracking-[0.2em]">{t(isUpcoming ? 'heroSlider.startingBid' : 'heroSlider.currentBid')}</p>
                  <p className="text-3xl font-bold text-cyan-200 drop-shadow">{formatMoney(active.bid)}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400 uppercase tracking-[0.2em]">{t('heroSlider.bidders')}</p>
                  <p className="text-xl font-semibold text-white">{active.bidsCount}</p>
                </div>
              </div>
              {active.href && (
                <Link
                  to={active.href}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex w-fit items-center gap-2 px-5 py-3 rounded-full bg-gradient-to-r from-cyan-500 to-indigo-500 text-white font-semibold shadow-lg hover:shadow-xl transition"
                >
                  {t('heroSlider.viewAuction')}
                </Link>
              )}
            </div>
            <div className="w-full max-w-full md:w-[340px] min-w-0">
              <BidMetaBar
                currentBid={active.bid}
                startBid={active.startBid}
                bidsCount={active.bidsCount}
                status={active.status}
              />
            </div>
          </div>
        </motion.div>
      </AnimatePresence>

      <div className="absolute top-4 left-1/2 -translate-x-1/2 flex gap-2">
        {slides.map((slide, i) => (
          <button
            key={slide.id || i}
            onClick={(e) => {
              e.stopPropagation();
              setDirection(i > idx ? 1 : -1);
              setIdx(i);
              resetTimer(); // Reset timer after clicking on indicator
            }}
            className={`h-1.5 rounded-full transition-all duration-300 ${i === idx ? 'w-10 bg-white' : 'w-3 bg-white/40 hover:bg-white/70'}`}
          />
        ))}
      </div>
    </div>
  );
}
