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
/** Shown when there is no auction to feature. Licence: public/demo-cars/CREDITS.md. */
const WELCOME_PHOTO = '/demo-cars/porsche-911-gt3.jpg';
/** The site's own hero art, one cut per screen shape. Used when the files exist in public/. */
const WELCOME_ART = { phone: '/hero-phone.webp', desktop: '/hero-desktop.webp' };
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
  const [ownArt, setOwnArt] = useState(true);
  const intervalRef = useRef(null);
  // Moving content must be stoppable. It also never starts for a visitor whose system
  // asks for reduced motion.
  const [paused, setPaused] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );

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
    if (slides.length >= 2 && !paused) {
      intervalRef.current = setInterval(() => {
        setDirection(1);
        setIdx((i) => (i + 1) % slides.length);
      }, AUTO_SLIDE_INTERVAL);
    }
  }, [slides.length, paused]);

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
    // Nothing to show yet: say what the site is and where to go, instead of an empty frame.
    return (
      <div className="relative w-full max-w-full min-w-0 overflow-hidden rounded-3xl border border-white/10 bg-slate-950 shadow-2xl md:min-h-[460px] md:flex md:items-center">
        {/* A real car first: on a phone the photo sits above the words, on a desktop behind them. */}
        <div className="relative h-52 sm:h-64 md:absolute md:inset-0 md:h-full">
          {ownArt ? (
            <picture>
              <source media="(min-width: 768px)" srcSet={WELCOME_ART.desktop} />
              {/* Mirrored right-to-left on a desktop, so the car stays clear of the words. */}
              <img
                src={WELCOME_ART.phone}
                alt=""
                aria-hidden="true"
                className="h-full w-full object-cover object-center rtl:md:-scale-x-100"
                draggable={false}
                onError={() => setOwnArt(false)}
              />
            </picture>
          ) : (
            <img src={WELCOME_PHOTO} alt="" aria-hidden="true" className="h-full w-full object-cover object-center" draggable={false} />
          )}
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/30 to-transparent md:bg-gradient-to-r md:from-slate-950 md:via-slate-950/85 md:to-slate-950/10 rtl:md:bg-gradient-to-l" />
        </div>
        <div className="relative max-w-xl space-y-5 px-5 pb-8 pt-2 sm:px-10 md:py-16">
          <p className="text-xs font-semibold uppercase tracking-[0.3em] text-cyan-200">{t('home.pageHeading')}</p>
          <h2 className="text-3xl sm:text-4xl md:text-5xl font-extrabold leading-tight text-white break-words">{t('heroSlider.welcomeTitle')}</h2>
          <p className="text-base text-slate-300 break-words">{t('heroSlider.welcomeText')}</p>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/auctions"
              className="inline-flex min-h-tap items-center px-5 py-3 rounded-full bg-gradient-to-r from-cyan-700 to-indigo-600 text-white font-semibold shadow-lg"
            >
              {t('howItWorks.cta.browse')}
            </Link>
            <Link
              to="/auctions/new"
              className="inline-flex min-h-tap items-center px-5 py-3 rounded-full border border-white/25 bg-white/5 text-white font-semibold"
            >
              {t('howItWorks.cta.sell')}
            </Link>
          </div>
          <ul role="list" className="flex flex-wrap gap-2 pt-1">
            {['find', 'bid', 'complete'].map((step) => (
              <li key={step} className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-200">
                <span aria-hidden="true" className="text-cyan-300">✓</span>
                {t(`home.howItWorks.steps.${step}.title`)}
              </li>
            ))}
          </ul>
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
                  className="inline-flex w-fit items-center gap-2 px-5 py-3 rounded-full bg-gradient-to-r from-cyan-700 to-indigo-600 text-white font-semibold shadow-lg hover:shadow-xl transition"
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
        {slides.length >= 2 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPaused((value) => !value);
            }}
            aria-pressed={paused}
            aria-label={t(paused ? 'heroSlider.play' : 'heroSlider.pause')}
            className="min-h-tap min-w-tap -my-3 flex items-center justify-center text-white/80 hover:text-white text-xs"
          >
            <span aria-hidden="true">{paused ? '▶' : '❚❚'}</span>
          </button>
        )}
        {slides.map((slide, i) => (
          <button
            type="button"
            key={slide.id || i}
            onClick={(e) => {
              e.stopPropagation();
              setDirection(i > idx ? 1 : -1);
              setIdx(i);
              resetTimer(); // Reset timer after clicking on indicator
            }}
            aria-label={t('heroSlider.goToSlide', { number: i + 1, total: slides.length })}
            aria-current={i === idx ? 'true' : undefined}
            className="group -my-3 py-3"
          >
            {/* The bar is 6px tall; the button around it is tall enough to press. */}
            <span
              className={`block h-1.5 rounded-full transition-all duration-300 ${i === idx ? 'w-10 bg-white' : 'w-3 bg-white/40 group-hover:bg-white/70'}`}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
