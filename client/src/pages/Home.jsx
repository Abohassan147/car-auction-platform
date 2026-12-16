import { motion } from 'framer-motion';
import useEntrance from '../components/useEntrance';
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AuctionGrid from '../components/AuctionGrid';
import AuctionControlsBar from '../components/AuctionControlsBar';
import SectionTag from '../components/SectionTag';
import HeroAuctionSlider from '../components/HeroAuctionSlider';
import ResultsCarousel from '../components/ResultsCarousel';
import ActivityTicker from '../components/ActivityTicker';
import Leaderboard from '../components/Leaderboard';
import { backend } from '../services/backend';
import useWatchlistToggle from '../hooks/useWatchlistToggle';
import usePageTitle, { usePageDescription } from '../hooks/usePageTitle';
import { formatMoney } from '../utils/formatMoney';
import { formatTimeShort } from '../utils/formatTime';
import { carTitle } from '../utils/carTitle';
import { getErrorMessage } from '../utils/errorHandler';

const HERO_SLIDE_COUNT = 6;
const HERO_UPCOMING_SLOTS = 2;
/** The three steps of the "how it works" strip (`home.howItWorks.steps.<key>`). */
const HOW_IT_WORKS_STEPS = ['find', 'bid', 'complete'];

/**
 * Home/landing page (route: /). Shows navigation to browse auctions by status
 * and simple auction lists grouped by status
 * (Live / Upcoming / Ended), fronted by a rotating hero banner and a three-step
 * "how it works" strip for first-time visitors. Logged-in users can
 * toggle auctions in their watchlist.
 */
export default function Home() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  usePageTitle();
  usePageDescription(t('home.metaDescription'));
  const [live, setLive] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [ended, setEnded] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { renderWatchAction, watchError } = useWatchlistToggle();

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [liveRes, upcomingRes, endedRes] = await Promise.all([
          backend.auctions({ status: 'live', limit: 9, sort: 'ending' }),
          backend.auctions({ status: 'upcoming', limit: 6, sort: 'newest' }),
          backend.auctions({ status: 'ended', limit: 9, sort: 'price_desc' }),
        ]);
        setLive(liveRes.items || []);
        setUpcoming(upcomingRes.items || []);
        setEnded(endedRes.items || []);
        setError('');
      } catch (e) {
        setError(getErrorMessage(e, t('auctions.failedToLoad')));
        setLive([]);
        setUpcoming([]);
        setEnded([]);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [t]);

  // The banner leads with what a visitor can still act on, so live lots come before upcoming,
  // but a couple of slots are reserved so upcoming drops still get advertised when live is busy.
  const heroAuctions = useMemo(() => {
    const reservedUpcoming = Math.min(upcoming.length, HERO_UPCOMING_SLOTS);
    const livePick = live.slice(0, HERO_SLIDE_COUNT - reservedUpcoming);
    return [...livePick, ...upcoming].slice(0, HERO_SLIDE_COUNT);
  }, [live, upcoming]);

  // Recent bid activity, falling back to closing prices when nothing is live.
  const activity = useMemo(() => {
    const items = live.slice(0, 6).map((a) => ({
      id: a._id,
      status: 'live',
      title: carTitle({ make: a.carId?.make, model: a.carId?.model }, t),
      message: `${t('home.currentBid')} ${formatMoney(a.currentPrice || a.startPrice)} • ${a.bidsCount || 0} ${t('home.bids')}`,
      timeLabel: formatTimeShort(a.endsAt, t),
    }));
    if (!items.length && ended.length) {
      return ended.slice(0, 4).map((a) => ({
        id: a._id,
        status: 'ended',
        title: carTitle({ make: a.carId?.make, model: a.carId?.model }, t),
        message: `${t('home.finalPrice')} ${formatMoney(a.currentPrice || a.startPrice)}`,
        timeLabel: t('home.ended'),
      }));
    }
    return items;
  }, [ended, live, t]);

  // The three auctions with the most bids, preferring live lots so the ranking stays actionable.
  const leaderboardData = useMemo(() => {
    const source = live.length ? live : ended;
    return [...source]
      .filter((a) => (a.bidsCount || 0) > 0)
      .sort((a, b) => (b.bidsCount || 0) - (a.bidsCount || 0))
      .slice(0, 3)
      .map((a) => ({
        id: a._id,
        name: carTitle({ make: a.carId?.make, model: a.carId?.model }, t),
        bids: a.bidsCount || 0,
        volume: a.currentPrice || a.startPrice || 0,
      }));
  }, [ended, live, t]);

  const entrance = useEntrance();
  const openAuction = (a) => navigate(`/auctions/${a._id}`);

  return (
    <div className="relative pb-20 w-full max-w-full overflow-x-hidden min-w-0 text-white">
      <div className="relative w-full max-w-full min-w-0 px-4 sm:px-6 md:px-10 lg:max-w-7xl mx-auto space-y-8 sm:space-y-12 pt-4 sm:pt-10">
        {/* The page's own heading: the slideshow below is about one auction, not the site. */}
        <h1 className="sr-only">{t('home.pageHeading')}</h1>
        <motion.section {...entrance}>
          <HeroAuctionSlider auctions={heroAuctions} />
        </motion.section>

        <motion.section {...entrance} className="space-y-4">
          <div className="flex items-center justify-between gap-4 min-w-0">
            <SectionTag label={t('home.liveNow')} />
            {loading && <span className="text-xs text-slate-400 shrink-0">{t('home.refreshing')}</span>}
          </div>
          {(error || watchError) && <div className="text-sm text-red-400">{error || watchError}</div>}
          <AuctionGrid
            title={t('home.liveAuctionsClimbing')}
            subtitle={t('home.realTimeBids')}
            items={live}
            onSelect={openAuction}
            size="lg"
            emptyText={t('home.noLiveAuctions')}
            renderAction={renderWatchAction}
          />
        </motion.section>

        <motion.section {...entrance} className="space-y-4">
          <SectionTag label={t('auctions.auctionControls')} />
          <AuctionControlsBar mode="navigate" />
        </motion.section>

        {upcoming.length > 0 && (
        <motion.section {...entrance} className="space-y-4">
          <SectionTag label={t('home.upcoming')} />
          <AuctionGrid
            title={t('home.scheduledDrops')}
            subtitle={t('home.notifyBookmark')}
            items={upcoming}
            onSelect={openAuction}
            emptyText={t('home.noUpcomingAuctions')}
            renderAction={renderWatchAction}
          />
        </motion.section>
        )}

        <motion.section {...entrance} aria-labelledby="home-how-title" className="ui-card ui-card-pad space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 min-w-0">
            <h2 id="home-how-title" className="ui-title">{t('home.howItWorks.title')}</h2>
            <Link
              to="/how-it-works"
              className="inline-flex min-h-tap items-center text-sm font-semibold text-brand hover:text-brand-soft hover:underline"
            >
              {t('home.howItWorks.link')}
            </Link>
          </div>
          <ol role="list" className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
            {HOW_IT_WORKS_STEPS.map((step, index) => (
              <li key={step} className="flex gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-brand/40 bg-brand/10 text-xs font-bold text-brand-soft"
                >
                  {index + 1}
                </span>
                <div className="min-w-0 space-y-1">
                  <h3 className="font-semibold text-ink break-words">{t(`home.howItWorks.steps.${step}.title`)}</h3>
                  <p className="hidden md:block text-sm text-ink-muted break-words">{t(`home.howItWorks.steps.${step}.text`)}</p>
                </div>
              </li>
            ))}
          </ol>
        </motion.section>

        {ended.length > 0 && (
        <motion.section {...entrance} className="space-y-4">
          <SectionTag label={t('home.recentlyEnded')} />
          <ResultsCarousel items={ended.slice(0, 8)} onSelect={openAuction} />
        </motion.section>
        )}

        {(activity.length > 0 || leaderboardData.length > 0) && (
        <motion.section {...entrance} className="grid grid-cols-1 lg:grid-cols-[1.4fr,1fr] gap-4 sm:gap-6 items-start min-w-0">
          <div className="space-y-3 min-w-0">
            <SectionTag label={t('home.communitySignals')} />
            <ActivityTicker items={activity} />
          </div>
          <div className="space-y-3 min-w-0">
            <SectionTag label={t('home.bidderMomentum')} />
            <Leaderboard
              items={leaderboardData}
              onSelect={(row) => {
                if (row?.id) navigate(`/auctions/${row.id}`);
              }}
            />
          </div>
        </motion.section>
        )}
      </div>
    </div>
  );
}
