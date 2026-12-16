import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { useAuth } from '../../context/AuthContext';
import usePolling from '../../hooks/usePolling';
import { useRealtimeConnected, useRealtimeEvent } from '../../hooks/useRealtime';
import { onResync, realtimeEnabled, watchAuction } from '../../services/realtime';
import { applyAuctionMessage, isBehind, mergeBids } from '../../utils/liveUpdates';
import { serverNow, setServerTime } from '../../utils/serverClock';
import { deriveState, isFinalState } from '../../utils/auctionStatus';
import { getErrorMessage } from '../../utils/errorHandler';
import { idOf, sameId } from '../../utils/ids';
import { bidderLabel } from '../../utils/bidderLabel';
import { isWithinCancelWindow, minimumNextBid } from '../../constants/auctionPolicy';
import { usePolicy } from '../../context/PolicyContext';
import { highestBid, viewerStanding } from './liveSignals';


// How often the page asks again while there is no live connection to the server.
const POLL_INTERVAL_MS = 5000;
// With a live connection the server announces the result when an auction ends. If
// nothing has arrived this long after the end time, the page asks.
const END_ANNOUNCEMENT_GRACE_MS = 1500;
// A response that turns out older than what a live message already showed is asked
// for again, this many times at most.
const MAX_STALE_RETRIES = 2;

/**
 * Everything the auction detail page knows: the auction and its bids, a clock that
 * advances only when it changes a derived fact, and the facts derived for the viewer
 * (state, ownership, what they may do). The running countdown is not among them:
 * components/Countdown.jsx ticks on its own, so the page does not re-render each second.
 *
 * The auction is loaded by id and then kept current by the server's live messages
 * (new bids, the end, viewers). Without a live connection it is polled while live
 * and refreshed when the clock crosses the end time, as before.
 *
 * @param {string} id - Auction id from the route.
 * @returns {{
 *   auction: object|null, bids: object[], error: string, setError: Function,
 *   reload: Function, clock: number, user: object|null, facts: object|null,
 *   viewers: number|null, extended: boolean, applyDeposit: Function,
 * }}
 */
export default function useAuctionDetail(id) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { minBidIncrementRatio, ownerSelfCancelWindowMs } = usePolicy();
  const [auction, setAuction] = useState(null);
  const [bids, setBids] = useState([]);
  const [winnerDisplayName, setWinnerDisplayName] = useState('');
  // The viewer's own automatic-bidding ceiling on this auction, when they set one.
  const [myMaxAmount, setMyMaxAmount] = useState(null);
  // New server only: the bidding deposit, the deal that followed, the price of featuring.
  // Also who the seller is: the dealer badge and what a buyer may know before bidding.
  const [money, setMoney] = useState({ deposit: null, deal: null, featureFee: null, dealer: null, sellerTrust: null, featureIncluded: false });
  const [error, setError] = useState('');
  const [clock, setClock] = useState(() => serverNow());
  // How many browsers have this auction open, as the server last said; null if unknown.
  const [viewers, setViewers] = useState(null);
  // A late bid, anyone's, pushed the end time out.
  const [extended, setExtended] = useState(false);
  const connected = useRealtimeConnected();
  const auctionRef = useRef(auction);
  auctionRef.current = auction;

  // Monotonic counter so a slow response from an earlier load (a poll tick that
  // started before a bid, or the previous auction after navigating) can never
  // overwrite newer state with stale price/bids/endsAt.
  const loadSeq = useRef(0);

  // Loads the auction and its bids by id. `force` bypasses the short response cache
  // (used by the poller, whose interval equals the cache TTL). Re-created when the
  // signed-in user changes so the requester-specific fields (isOwn, winner name,
  // seller actions) refresh after login/logout without waiting for a poll.
  const userId = user?.id || null;
  const load = useCallback(async ({ force = false, staleRetries = 0 } = {}) => {
    const seq = ++loadSeq.current;
    try {
      // With live updates nothing re-fetches on a timer, so a cached copy a few
      // seconds old would stay on screen: always ask the server.
      const res = await backend.auction(id, { force: force || realtimeEnabled });
      if (seq !== loadSeq.current) return;
      if (res.serverTime) setServerTime(Date.parse(res.serverTime));
      // A live message can overtake a response that was already on its way. Showing
      // the response would take the page back in time, so ask again instead.
      const shown = auctionRef.current;
      if (shown && sameId(idOf(shown), id) && isBehind(shown, res.auction) && staleRetries < MAX_STALE_RETRIES) {
        load({ force: true, staleRetries: staleRetries + 1 });
        return;
      }
      setAuction(res.auction);
      setBids(res.bids);
      setWinnerDisplayName(res.winnerDisplayName || '');
      setMyMaxAmount(res.myMaxAmount ?? null);
      setMoney({
        deposit: res.deposit || null,
        deal: res.deal || null,
        featureFee: res.featureFee ?? null,
        dealer: res.dealer || null,
        sellerTrust: res.sellerTrust || null,
        featureIncluded: res.featureIncluded === true,
      });
      setError('');
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setError(getErrorMessage(e, t('auctionDetail.errors.failedToLoad')));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, t, userId]);

  const reload = useCallback(() => load({ force: true }), [load]);

  // The answer to placing a deposit carries the deposit as it now stands
  // ({ required, amount, held, hasCard }): shown at once, without waiting for a reload.
  const applyDeposit = useCallback((deposit) => {
    if (deposit && typeof deposit === 'object') setMoney((prev) => ({ ...prev, deposit }));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Live messages for this auction. Joining is confirmed by the server, on the first
  // connection and on every reconnection; whatever happened before that moment will
  // not be announced, so the auction is loaded again each time.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    setViewers(null);
    setExtended(false);
    return watchAuction(id, () => reloadRef.current());
  }, [id]);
  useEffect(() => onResync(() => reloadRef.current()), []);

  const applyMessage = useCallback((message) => {
    if (!sameId(message?.auctionId, id)) return;
    setAuction((prev) => applyAuctionMessage(prev, message));
    if (message.voided) {
      // Bids were taken out. The history cannot be patched from the message, so it is
      // loaded again; what is shown is lowered first, or the fresh answer would look
      // older than the page and be asked for again.
      auctionRef.current = applyAuctionMessage(auctionRef.current, message);
      reloadRef.current();
      return;
    }
    setBids((prev) => mergeBids(prev, message.bids));
    if (message.extended) setExtended(true);
  }, [id]);
  useRealtimeEvent('auction:bid', applyMessage);
  useRealtimeEvent('auction:state', applyMessage);
  useRealtimeEvent('auction:viewers', (message) => {
    if (sameId(message?.auctionId, id)) setViewers(message.count);
  });
  // Something happened to the viewer on this auction (outbid, leading, won, sold).
  // What that changes on the page is theirs alone, so it is fetched, not pushed.
  useRealtimeEvent('me:activity', (message) => {
    if (sameId(message?.auctionId, id)) reload();
  });

    // While the auction is not settled, a one-second timer checks whether the time now
  // changes anything derived from it (upcoming -> live at startsAt, live -> ended at
  // endsAt, the seller's cancel window closing) and advances `clock` only then.
  // Nothing else re-renders an upcoming auction's page (polling only starts once it
  // is live), so without this the page stayed "Upcoming" with no polling until a
  // manual reload. Ticking `clock` every second re-rendered the whole page each
  // second; the countdown itself lives in components/Countdown.jsx.
  const settled = !auction || isFinalState(auction.status);
  useEffect(() => {
    if (settled) return undefined;
    const phaseAt = (at) => {
      const current = auctionRef.current;
      return `${deriveState(current, at)}|${isWithinCancelWindow(current?.createdAt, at, ownerSelfCancelWindowMs)}`;
    };
    const tick = setInterval(() => {
      const now = serverNow();
      setClock((prev) => (phaseAt(prev) === phaseAt(now) ? prev : now));
    }, 1000);
    return () => clearInterval(tick);
  }, [ownerSelfCancelWindowMs, settled]);


  const state = auction ? deriveState(auction, clock) : null;
  // Polling is the fallback: it runs only while the live connection is down.
  const shouldPoll = state === 'live' && !connected;
  usePolling(reload, POLL_INTERVAL_MS, [reload, shouldPoll], shouldPoll);

  // The clock crossed the end time: fetch the final status (sold/ended) once per end
  // time. Keyed on id+endsAt rather than on the auction object, because a reload
  // that does not change the status (a suspended auction is frozen server-side)
  // must not trigger another reload.
  // With a live connection the server announces the result itself, which ends this
  // effect before its timer fires; the page only asks when no announcement came.
  const endsAtMs = auction?.endsAt ? new Date(auction.endsAt).getTime() : null;
  const clockPastEnd = Boolean(endsAtMs) && clock >= endsAtMs;
  const stillRunningStatus = auction?.status === 'live' || auction?.status === 'upcoming';
  const endRefreshedFor = useRef(null);
  useEffect(() => {
    if (!clockPastEnd || !stillRunningStatus || auction?.isSuspended) return undefined;
    const key = `${id}:${endsAtMs}`;
    if (endRefreshedFor.current === key) return undefined;
    const ask = () => {
      endRefreshedFor.current = key;
      reload();
    };
    if (!connected) {
      ask();
      return undefined;
    }
    const timer = setTimeout(ask, END_ANNOUNCEMENT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [auction?.isSuspended, clockPastEnd, connected, endsAtMs, id, reload, stillRunningStatus]);

  const facts = useMemo(() => {
    if (!auction || !state) return null;
    const car = auction.carId || {};
    const sellerId = idOf(auction.sellerUserId) || idOf(car.createdBy);
    const winnerUserId = idOf(auction.winnerUserId);
    const topBid = highestBid(bids);
    const auctionEnded = isFinalState(state);
    const isOwner = Boolean(user && sameId(sellerId, user.id));
    const isSeller = auctionEnded && isOwner;
    const isWinner = Boolean(auctionEnded && user && sameId(winnerUserId, user.id));
    const viewerIsAdmin = user?.role === 'admin';
        const withinCancelWindow = isWithinCancelWindow(auction.createdAt, clock, ownerSelfCancelWindowMs);
    const stillRunning = !auctionEnded;
    const bidBlockedReason = isOwner
      ? t('auctionDetail.cannotBidOwn')
      : viewerIsAdmin
        ? t('auctionDetail.cannotBidAsAdmin')
        : !sellerId
          ? t('auctionDetail.biddingUnavailable')
          : null;
    return {
      car,
      state,
      sellerId,
      winnerUserId,
      topBid,
      isLeading: Boolean(topBid?.isOwn),
      // 'leading' | 'outbid' | null: where a signed-in viewer who bid stands while it runs.
      standing: viewerStanding({ signedIn: Boolean(user), state, bids, myMaxAmount }),
      myMaxAmount,
      // { required, amount, held, hasCard }: hasCard says whether the viewer has a card on file.
      deposit: money.deposit,
      deal: money.deal,
      featureFee: money.featureFee,
      // True when the seller's dealer plan covers featuring this listing.
      featureIncluded: money.featureIncluded,
      // Set when the seller is a verified dealer: { id, businessName, verifiedAt }.
      // Their public page is /dealers/<id>.
      dealer: money.dealer,
      // { identityVerified, completedSales, memberSince } about the seller, when the server says.
      sellerTrust: money.sellerTrust,
      winnerName: winnerDisplayName || (topBid ? bidderLabel(topBid, t) : ''),
      auctionEnded,
      isOwner,
      isSeller,
      isWinner,
      viewerIsAdmin,
      isSuspended: Boolean(auction.isSuspended),
      canChat: auctionEnded && ((isSeller && Boolean(winnerUserId)) || isWinner),
      canReportNoCompletion: auctionEnded && (isSeller || isWinner),
      canBid: state === 'live' && !bidBlockedReason,
      bidBlockedReason,
      canEditCar: isOwner && (state === 'live' || state === 'upcoming'),
      canCancel: isOwner && withinCancelWindow && stillRunning,
      canRequestRemoval: isOwner && !withinCancelWindow && stillRunning,
            minBidAmount: minimumNextBid(auction.currentPrice || auction.startPrice || 0, minBidIncrementRatio),
      // The moment the running countdown counts to: the end while live, the start
      // while upcoming, nothing otherwise. Rendered by <Countdown target={...} />.
      countdownTarget: state === 'live' ? auction.endsAt : state === 'upcoming' ? auction.startsAt || null : null,
    };
  }, [auction, bids, clock, minBidIncrementRatio, money, myMaxAmount, ownerSelfCancelWindowMs, state, t, user, winnerDisplayName]);

  return { auction, bids, error, setError, reload, clock, user, facts, setAuction, viewers, extended, applyDeposit };
}
