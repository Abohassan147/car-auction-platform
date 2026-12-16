import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { formatMoney } from '../../utils/formatMoney';
import { noWheel } from '../../utils/numberInput';
import { getErrorCode } from '../../utils/errorHandler';
import { moneyErrorMessage, needsBillingPage } from '../../utils/moneyErrors';
import { commissionParams, hasCommission } from '../../utils/feeText';
import ConfirmPanel from './ConfirmPanel';
import DepositExplainer from './DepositExplainer';
import { depositStage } from './liveSignals';

const INPUT =
  'w-full rounded-xl border border-white/10 bg-slate-800/70 px-3 py-3 text-white focus:outline-none focus:ring-2 focus:ring-cyan-400';

/**
 * The bid controls: a bid, an optional automatic maximum, and the buy-now button
 * when the seller offers one. On success it applies the server's fresh
 * price/count/end time to the page immediately and asks for a full reload; a late bid
 * that extended the auction shows a notice.
 *
 * The automatic maximum is the most the bidder will pay. The server keeps bidding for
 * them, one step at a time, whenever someone else bids below it. The current leader
 * cannot bid again but can still change their maximum. Whether the viewer leads or
 * was outbid is said by the banner above this form (StandingBanner); when they lose
 * the lead the bid field is simply offered again.
 *
 * Before the first bid the deposit is explained in three steps. A viewer with no
 * card on file is sent to add one instead of being offered fields that cannot work.
 *
 * Nothing here opens a browser dialog: buying outright, and a bid far above the
 * price, are confirmed in a panel inside the form.
 *
 * @param {Object} props
 * @param {object} props.auction
 * @param {number} props.minBidAmount
 * @param {boolean} props.isLeading - The viewer holds the highest bid.
 * @param {number|null} props.myMaxAmount - The viewer's stored maximum, if any.
 * @param {{required: boolean, amount: number, held: boolean, hasCard?: boolean}|null} props.deposit -
 *   The refundable deposit bidding needs, when the marketplace asks for one. It is
 *   blocked on the bidder's card with their first bid, by the same click.
 * @param {Function} [props.onDeposit] - Called once the deposit is in place, with the
 *   deposit as the server now describes it (when it says).
 * @param {boolean} props.signedIn
 * @param {Function} props.onPlaced - Receives the bid response.
 * @param {string} props.error - Page-level error to show under the input.
 * @param {Function} props.setError
 */
export default function BidForm({
  auction, minBidAmount, isLeading, myMaxAmount, deposit = null, onDeposit, signedIn, onPlaced, error, setError,
}) {
  const { t } = useTranslation();
  // The fee schedule in force. The request is cached, and a failure only hides the line.
  const [fees, setFees] = useState(null);
  useEffect(() => {
    let alive = true;
    backend.fees().then((res) => alive && setFees(res)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const fieldId = useId();
  const [amount, setAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [notice, setNotice] = useState('');
  const [placing, setPlacing] = useState(false);
  const [buying, setBuying] = useState(false);
  // The refusal was about money (no card, an unpaid fee): the fix is on the payments page.
  const [toBilling, setToBilling] = useState(false);
  // A question waiting for a yes or a no: { kind: 'buyNow' } | { kind: 'largeBid', bid, max } | null.
  const [confirming, setConfirming] = useState(null);
  const submitButton = useRef(null);
  const buyNowButton = useRef(null);
  const stage = depositStage({ signedIn, deposit });
  const depositDue = stage === 'ready' || stage === 'needsCard';

  /**
   * Runs a bid or a purchase, putting the deposit down first when one is due. The
   * server is the judge: if it still answers "deposit required" (the page was stale),
   * the deposit is placed and the action sent once more.
   */
  const putDepositDown = async () => {
    const res = await backend.placeDeposit(auction._id);
    // The answer says how the deposit now stands ({ required, amount, held, hasCard }).
    onDeposit?.(res?.deposit);
  };

  const withDeposit = async (action) => {
    if (depositDue) await putDepositDown();
    try {
      return await action();
    } catch (err) {
      if (getErrorCode(err) !== 'DEPOSIT_REQUIRED') throw err;
      await putDepositDown();
      return action();
    }
  };

  const showFailure = (err, fallback) => {
    setToBilling(needsBillingPage(err));
    setError(moneyErrorMessage(err, t, fallback));
  };

  // Someone else took the lead while this page was open: what the form last said
  // about the viewer's own bid no longer holds.
  const wasLeading = useRef(isLeading);
  useEffect(() => {
    if (wasLeading.current && !isLeading) setNotice('');
    wasLeading.current = isLeading;
  }, [isLeading]);

  const bidAccepted = (res) => {
    setAmount('');
    setMaxAmount('');
    if (res?.leading === false) setNotice(t('auctionDetail.outbidByAutoBid'));
    else if (res?.maxAmount) setNotice(t('auctionDetail.maxSaved', { amount: formatMoney(res.maxAmount) }));
    onPlaced(res);
  };

  const place = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setToBilling(false);
    setConfirming(null);
    const bid = !isLeading && amount !== '' ? Number(amount) : undefined;
    const max = maxAmount !== '' ? Number(maxAmount) : undefined;
    if (bid === undefined && max === undefined) {
      setError(t('auctionDetail.enterAmountOrMax'));
      return;
    }
    setPlacing(true);
    try {
      let res;
      try {
        res = await withDeposit(() => backend.bid(auction._id, bid, { maxAmount: max }));
      } catch (err) {
        // Far above the current price: most likely a slip (an extra zero), and a bid
        // cannot be taken back. Ask, and send it again only on a clear yes.
        if (getErrorCode(err) !== 'LARGE_BID_UNCONFIRMED') throw err;
        setConfirming({ kind: 'largeBid', bid, max });
        return;
      }
      bidAccepted(res);
    } catch (err) {
      showFailure(err, t('auctionDetail.failedToPlaceBid'));
    } finally {
      setPlacing(false);
    }
  };

  const placeLargeBid = async () => {
    const { bid, max } = confirming;
    setError('');
    setPlacing(true);
    try {
      const res = await backend.bid(auction._id, bid, { maxAmount: max, confirmLarge: true });
      setConfirming(null);
      bidAccepted(res);
    } catch (err) {
      setConfirming(null);
      showFailure(err, t('auctionDetail.failedToPlaceBid'));
    } finally {
      setPlacing(false);
    }
  };

  const askBuyNow = () => {
    setError('');
    setNotice('');
    setToBilling(false);
    setConfirming({ kind: 'buyNow' });
  };

  const buyNow = async () => {
    setBuying(true);
    try {
      const res = await withDeposit(() => backend.buyNow(auction._id));
      setConfirming(null);
      onPlaced(res);
    } catch (err) {
      setConfirming(null);
      showFailure(err, t('auctionDetail.failedToBuyNow'));
    } finally {
      setBuying(false);
    }
  };

  // The amounts a pending question is about must be the ones on screen.
  const changeField = (set) => (e) => {
    set(e.target.value);
    setConfirming((pending) => (pending?.kind === 'largeBid' ? null : pending));
  };

  const busy = placing || buying;
  const needsCard = stage === 'needsCard';

  const reserveNote = auction.hasReserve && (
    <div className={`text-xs font-semibold ${auction.reserveMet ? 'text-emerald-300' : 'text-amber-300'}`}>
      {auction.reserveMet ? t('auctionDetail.reserveMet') : t('auctionDetail.reserveNotMet')}
    </div>
  );

  const errorNote = error && (
    <div role="alert" className="text-red-400 text-sm">
      {error}
      {toBilling && (
        <>
          {' '}
          <Link to="/billing" className="font-semibold text-cyan-300 underline">{t('money.goToBilling')}</Link>
        </>
      )}
    </div>
  );

  const buyNowLabel = auction.buyNowPrice ? t('auctionDetail.buyNow', { amount: formatMoney(auction.buyNowPrice) }) : '';
  const buyNowButtonClass =
    'w-full min-h-tap px-4 py-3 rounded-xl border border-amber-300/50 bg-amber-400/15 text-amber-100 font-semibold disabled:opacity-60';

  // No card on file: neither a bid nor a purchase can go through, so the way forward
  // is the payments page, not fields that would only produce a refusal.
  if (needsCard) {
    const hintId = `${fieldId}-card-hint`;
    return (
      <div className="space-y-3">
        {reserveNote}
        <DepositExplainer amount={deposit.amount}>
          <Link to="/billing" aria-describedby={hintId} className="ui-btn-primary w-full">
            {t('auctionDetail.deposit.addCard')}
          </Link>
          <p id={hintId} className="text-xs text-ink-faint">{t('auctionDetail.deposit.addCardHint')}</p>
        </DepositExplainer>
        {errorNote}
        {auction.buyNowPrice ? (
          <button type="button" disabled aria-describedby={hintId} className={buyNowButtonClass}>
            {buyNowLabel}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={place} className="space-y-3">
      {reserveNote}
      {(stage === 'ready' || stage === 'visitor') && (
        <DepositExplainer amount={deposit.amount}>
          {stage === 'visitor' && (
            <Link to="/login" className="inline-block text-sm font-semibold text-brand-soft underline">
              {t('auctionDetail.pleaseLogInBid')}
            </Link>
          )}
        </DepositExplainer>
      )}
      {!isLeading && (
        <div>
          <label htmlFor={`${fieldId}-amount`} className="block text-sm text-slate-300 mb-1">{t('auctionDetail.enterAmount')}</label>
          <input
            id={`${fieldId}-amount`}
            type="number"
            ref={noWheel}
            min={minBidAmount}
            step="1"
            value={amount}
            onChange={changeField(setAmount)}
            className={INPUT}
            placeholder={`${t('auctionDetail.min')} ${formatMoney(minBidAmount)}`}
          />
        </div>
      )}
      <div>
        <label htmlFor={`${fieldId}-max`} className="block text-sm text-slate-300 mb-1">{t('auctionDetail.maxBidLabel')}</label>
        <input
          id={`${fieldId}-max`}
          type="number"
          ref={noWheel}
          min={minBidAmount}
          step="1"
          value={maxAmount}
          onChange={changeField(setMaxAmount)}
          aria-describedby={`${fieldId}-max-hint`}
          className={INPUT}
          placeholder={t('auctionDetail.maxBidPlaceholder')}
        />
        <p id={`${fieldId}-max-hint`} className="mt-1 text-xs text-slate-400">{t('auctionDetail.maxBidHint')}</p>
        {/* A maximum the bidding has already passed no longer does anything. */}
        {myMaxAmount && myMaxAmount >= (auction.currentPrice || 0) ? (
          <p className="mt-1 text-xs font-semibold text-cyan-200">
            {t('auctionDetail.yourMax', { amount: formatMoney(myMaxAmount) })}
          </p>
        ) : null}
      </div>
      {stage === 'held' && (
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          {t('auctionDetail.depositHeld', { amount: formatMoney(deposit.amount) })}
        </div>
      )}
      {notice && <div role="status" className="text-cyan-200 text-sm">{notice}</div>}
      {errorNote}
      {/* What winning costs on top of the price, said before the bid and not after it. */}
      {fees?.enabled && hasCommission(fees.buyerCommission) && (
        <p className="text-xs text-slate-300">
          {t('auctionDetail.feeOnWin', commissionParams(fees.buyerCommission))}{' '}
          <Link to="/how-it-works" className="text-link underline">{t('auctionDetail.feeDetails')}</Link>
        </p>
      )}
      {confirming?.kind === 'largeBid' && (
        <ConfirmPanel
          confirmLabel={t('auctionDetail.confirm.placeLargeBid')}
          cancelLabel={t('common.cancel')}
          onConfirm={placeLargeBid}
          onCancel={() => setConfirming(null)}
          busy={busy}
          returnFocusTo={submitButton}
        >
          {t('auctionDetail.confirmLargeBid', {
            amount: formatMoney(Math.max(confirming.bid || 0, confirming.max || 0)),
            price: formatMoney(auction.currentPrice || auction.startPrice),
          })}
        </ConfirmPanel>
      )}
      <button
        type="submit"
        ref={submitButton}
        aria-busy={placing}
        disabled={busy}
        className="bid-submit relative overflow-hidden w-full min-h-tap px-4 py-3 rounded-xl bg-gradient-to-r from-cyan-700 to-blue-700 text-white font-semibold shadow-lg disabled:opacity-60"
      >
        {placing
          ? t('auctionDetail.placingBid')
          : isLeading
            ? t('auctionDetail.updateMax')
            : depositDue
              ? t('auctionDetail.placeBidWithDeposit', { amount: formatMoney(deposit.amount) })
              : t('auctionDetail.placeBid')}
      </button>
      {auction.buyNowPrice && signedIn ? (
        <>
          <button
            type="button"
            ref={buyNowButton}
            onClick={() => (confirming?.kind === 'buyNow' ? setConfirming(null) : askBuyNow())}
            disabled={busy}
            aria-expanded={confirming?.kind === 'buyNow'}
            className={buyNowButtonClass}
          >
            {buying ? t('auctionDetail.buying') : buyNowLabel}
          </button>
          {confirming?.kind === 'buyNow' && (
            <ConfirmPanel
              confirmLabel={buying ? t('auctionDetail.buying') : t('auctionDetail.confirm.buyNow')}
              cancelLabel={t('common.cancel')}
              onConfirm={buyNow}
              onCancel={() => setConfirming(null)}
              busy={busy}
              returnFocusTo={buyNowButton}
            >
              {t('auctionDetail.buyNowConfirm', { amount: formatMoney(auction.buyNowPrice) })}
            </ConfirmPanel>
          )}
        </>
      ) : null}
    </form>
  );
}
