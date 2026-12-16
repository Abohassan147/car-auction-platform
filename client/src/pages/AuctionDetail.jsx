import { motion } from 'framer-motion';
import useEntrance from '../components/useEntrance';
import LivePrice from './auction-detail/LivePrice';
import React, { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ChatPanel from '../components/ChatPanel';
import Countdown from '../components/Countdown';
import ReportAuctionModal from '../components/ReportAuctionModal';
import usePageTitle, { usePageDescription } from '../hooks/usePageTitle';
import useReportAuction from '../hooks/useReportAuction';
import useAuctionDetail from './auction-detail/useAuctionDetail';
import useLiveSignals from './auction-detail/useLiveSignals';
import AuctionHeader from './auction-detail/AuctionHeader';
import AuctionGallery from './auction-detail/AuctionGallery';
import AuctionSummary from './auction-detail/AuctionSummary';
import AuctionActions from './auction-detail/AuctionActions';
import BidForm from './auction-detail/BidForm';
import BidHistory from './auction-detail/BidHistory';
import SellerPanel from './auction-detail/SellerPanel';
import StandingBanner from './auction-detail/StandingBanner';
import { CancelAuctionModal, EditCarModal, RequestRemovalModal } from './auction-detail/AuctionModals';
import { carTitle } from '../utils/carTitle';
import { formatMoney } from '../utils/formatMoney';

/**
 * Auction detail page (route: /auctions/:id). Loads a single auction with its
 * bid history and follows it live while it is running (see useAuctionDetail). Shows the
 * live auction state (highest bid, anonymous leading bidder, time remaining, bid
 * count), the car gallery and specs, who the seller is, lets eligible users place
 * bids, and exposes contextual actions: seller edit/cancel/removal-request, admin
 * cancel/remove, post-sale chat between buyer and seller, and reporting via modals.
 * Bidder identity is anonymized by the backend for non-admin viewers.
 *
 * What happens while the page is open is made noticeable (see useLiveSignals): a new
 * bid flashes in the history, bumps the price and is said to a screen reader; an end
 * that moved is noted next to the countdown; a bidder is told whether they lead.
 */
export default function AuctionDetail() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { auction, bids, error, setError, reload, user, facts, setAuction, viewers, extended, applyDeposit } = useAuctionDetail(id);
  const entrance = useEntrance();
  const { freshBidIds, priceBump, announcedPrice, timeExtended } = useLiveSignals(auction, bids, facts?.state ?? null);
  const { report, openReport, closeReport } = useReportAuction();
  const [showChat, setShowChat] = useState(false);
  const [wasExtended, setWasExtended] = useState(false);
  const [removalRequested, setRemovalRequested] = useState(false);
  const [modal, setModal] = useState(null); // 'cancel' | 'removal' | 'edit' | null
  const closeModal = () => setModal(null);
  // Whether the bid form is on screen: the bar at the bottom of a phone hides while it is.
  const bidFormRef = useRef(null);
  const [bidFormVisible, setBidFormVisible] = useState(false);
  const bidFormShown = Boolean(facts?.canBid);
  useEffect(() => {
    const node = bidFormRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => setBidFormVisible(entry.isIntersecting), { threshold: 0.2 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [bidFormShown]);
  // The tab is named after the car once it is known.
  usePageTitle(auction && facts ? carTitle(facts.car, t) : null);
  // What a search engine is told about this car: its name, its price and that it is for sale by auction.
  const listedTitle = auction && facts ? carTitle(facts.car, t) : '';
  const listedPrice = auction ? auction.currentPrice || auction.startPrice : null;
  const listedImage = (auction?.media || []).find((item) => item?.url && /^https?:/.test(item.url))?.url || null;
  usePageDescription(
    listedTitle ? t('auctionDetail.metaDescription', { car: listedTitle, price: formatMoney(listedPrice) }) : null,
    {
      image: listedImage,
      structuredData: listedTitle
        ? {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: listedTitle,
            ...(listedImage ? { image: listedImage } : {}),
            offers: {
              '@type': 'Offer',
              priceCurrency: 'ILS',
              price: listedPrice,
              availability: facts?.state === 'live' ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
              url: typeof window === 'undefined' ? undefined : `${window.location.origin}${window.location.pathname}`,
            },
          }
        : null,
    }
  );

  if (error && !auction) return <div role="alert" className="py-10 text-center text-red-600">{error}</div>;
  if (!auction || !facts) return <div role="status" className="py-10 text-center text-gray-500">{t('common.loading')}</div>;

  const { car, state, isSuspended, canBid, bidBlockedReason, countdownTarget, minBidAmount, canChat, isSeller, sellerId, winnerUserId, winnerName } = facts;

  // A late bid extends the auction (anti-sniping); tell the bidder clearly, and apply
  // the fresh price/count/end time immediately; live updates keep it in sync after.
  const onBidPlaced = async (res) => {
    setWasExtended(Boolean(res?.extended));
    if (res?.auction) setAuction((prev) => (prev ? { ...prev, ...res.auction } : prev));
    await reload();
  };

  // The deposit went down: show it as the server describes it, then load the rest.
  const onDeposit = (deposit) => {
    applyDeposit(deposit);
    reload();
  };

  // The seller of a listing that waits for approval is told that, not that it was suspended.
  const suspendedText = t(
    auction?.suspensionReason === 'PENDING_REVIEW' ? 'auctionDetail.awaitingReviewMessage' : 'auctionDetail.suspendedMessage'
  );
  const blockedNotice = isSuspended
    ? suspendedText
    : state === 'sold'
      ? t('auctionDetail.auctionSold')
      : state === 'upcoming'
        ? <>{t('nav.upcoming')} - <Countdown target={countdownTarget} /></>
        : state === 'live' && bidBlockedReason
          ? bidBlockedReason
          : t('auctionDetail.auctionEnded');

  return (
    <section className={`relative w-full max-w-full min-w-0 overflow-x-hidden py-10 px-4 sm:px-6 ${canBid ? 'pb-28 lg:pb-10' : ''}`}>
      <div className="relative w-full max-w-full min-w-0 lg:max-w-6xl mx-auto space-y-8">
        <AuctionHeader auction={auction} facts={facts} timeExtended={timeExtended} />

        {/* A new price, said to a screen reader: at most once every few seconds. */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {announcedPrice !== null ? t('auctionDetail.announce.newBid', { amount: formatMoney(announcedPrice) }) : ''}
        </div>

        <motion.div {...entrance} className="grid grid-cols-1 lg:grid-cols-[1.1fr,0.9fr] gap-4 sm:gap-6 items-start min-w-0">
          <AuctionGallery key={id} car={car} alt={carTitle(car, t)} />

          <div className="rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-4 sm:p-6 space-y-5 min-w-0">
            {isSuspended && (
              <div className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-amber-100 text-sm font-semibold">
                {suspendedText}
              </div>
            )}
            {(wasExtended || extended) && state === 'live' && (
              <div className="rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-3 text-cyan-100 text-sm font-semibold">
                {t('auctionDetail.extendedDueToLateBid')}
              </div>
            )}

            <AuctionSummary key={auction._id} signedIn={Boolean(user)} auction={auction} facts={facts} viewers={state === 'live' ? viewers : null} priceBump={priceBump} />

            <SellerPanel facts={facts} />

            {canBid ? (
              <>
                <StandingBanner standing={facts.standing} />
                <div id="bid-form" ref={bidFormRef} className="scroll-mt-24">
                <BidForm
                  auction={auction}
                  minBidAmount={minBidAmount}
                  isLeading={facts.isLeading}
                  myMaxAmount={facts.myMaxAmount}
                  deposit={facts.deposit}
                  onDeposit={onDeposit}
                  signedIn={Boolean(user)}
                  onPlaced={onBidPlaced}
                  error={error}
                  setError={setError}
                />
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-white/10 bg-slate-800/70 px-4 py-3 text-slate-200">{blockedNotice}</div>
            )}
            {!canBid && error && <div role="alert" className="text-red-400 text-sm">{error}</div>}

            <AuctionActions
              auction={auction}
              facts={facts}
              user={user}
              showChat={showChat}
              removalRequested={removalRequested}
              onEditCar={() => setModal('edit')}
              onCancel={() => setModal('cancel')}
              onRequestRemoval={() => setModal('removal')}
              onToggleChat={() => setShowChat((v) => !v)}
              onReport={openReport}
              onReload={reload}
              setError={setError}
            />
          </div>
        </motion.div>

        <motion.div {...entrance}>
          <BidHistory bids={bids} freshBidIds={freshBidIds} />
        </motion.div>

        {showChat && canChat && (
          <ChatPanel
            auctionId={auction._id}
            carId={car._id}
            sellerId={sellerId}
            defaultPeerId={isSeller ? winnerUserId : sellerId}
            defaultPeerName={isSeller ? winnerName : car.createdBy?.name}
            title={isSeller ? t('auctionDetail.chatWithWinner') : t('auctionDetail.chatWithSellerWinner')}
          />
        )}
      </div>

      {/* On a phone the bid form sits below the photos and the details. While it is out
          of view, the price and a way to it stay at the bottom of the screen. */}
      {canBid && !bidFormVisible && (
        <div className="lg:hidden fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t border-white/10 bg-slate-950/95 px-4 py-3 backdrop-blur">
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400">{t('auctionDetail.currentBid')}</div>
            <div className="truncate text-lg font-bold text-cyan-200"><LivePrice value={auction.currentPrice || auction.startPrice} /></div>
          </div>
          <button
            type="button"
            onClick={() => bidFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            className="min-h-tap shrink-0 rounded-xl bg-gradient-to-r from-cyan-700 to-blue-700 px-5 py-2 font-semibold text-white"
          >
            {t('auctionDetail.placeBid')}
          </button>
        </div>
      )}

      <ReportAuctionModal open={report.open} type={report.type} auctionId={auction._id} carId={car._id} onClose={closeReport} />
      <CancelAuctionModal open={modal === 'cancel'} onClose={closeModal} auctionId={auction._id} onDone={reload} />
      <RequestRemovalModal open={modal === 'removal'} onClose={closeModal} auctionId={auction._id} carId={car._id} onDone={() => setRemovalRequested(true)} />
      <EditCarModal open={modal === 'edit'} onClose={closeModal} car={car} onSaved={reload} />
    </section>
  );
}
