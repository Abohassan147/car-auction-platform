import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ChatPanel from '../components/ChatPanel';
import SectionTag from '../components/SectionTag';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh, useRealtimeEvent } from '../hooks/useRealtime';
import { backend } from '../services/backend';
import { formatMoney } from '../utils/formatMoney';
import { formatDateTime } from '../utils/formatTime';
import { moneyErrorMessage, needsBillingPage } from '../utils/moneyErrors';
import DealDocuments from './deal-room/DealDocuments';
import usePageTitle from '../hooks/usePageTitle';

const PANEL = 'rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-4 sm:p-6 space-y-4 min-w-0';
const BTN = 'px-4 py-3 rounded-xl font-semibold transition disabled:opacity-60';
const POLL_INTERVAL_MS = 15 * 1000;
/** States in which the two sides have papers to exchange. A cancelled deal only shows what it already holds. */
const DOCUMENT_STATES = ['pending', 'disputed', 'completed'];
/** States with a conversation. A cancelled deal's can be read, not added to. */
const CHAT_STATES = ['pending', 'disputed', 'completed', 'cancelled'];

export const DEAL_STATE_TONE = {
  offered: 'bg-amber-400/20 text-amber-100 border-amber-300/40',
  pending: 'bg-cyan-500/20 text-cyan-100 border-cyan-400/40',
  disputed: 'bg-red-500/20 text-red-200 border-red-400/40',
  completed: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  cancelled: 'bg-slate-500/20 text-slate-200 border-slate-400/40',
  declined: 'bg-slate-500/20 text-slate-200 border-slate-400/40',
};

/** "Confirmed" or "waiting" for one side of the sale. */
function Confirmation({ label, done }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-800/60 px-3 py-2 text-sm">
      <span className="text-slate-200">{label}</span>
      <span className={done ? 'font-semibold text-emerald-300' : 'text-slate-400'}>
        {done ? t('deals.confirmed') : t('deals.waiting')}
      </span>
    </div>
  );
}

/** How to reach the other side. Shown only once there is a sale to arrange. */
function Contact({ title, person }) {
  if (!person) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-slate-800/60 px-3 py-3 text-sm space-y-1">
      <div className="text-xs text-slate-400">{title}</div>
      <div className="font-semibold text-white">{person.name}</div>
      {person.phone && (
        <a href={`tel:${person.phone}`} dir="ltr" className="block text-cyan-300 hover:underline">{person.phone}</a>
      )}
      {person.email && (
        <a href={`mailto:${person.email}`} dir="ltr" className="block text-cyan-300 hover:underline break-all">{person.email}</a>
      )}
    </div>
  );
}

/**
 * Deal room (route: /deals/:id, protected; new server only). Where the buyer and the
 * seller of a finished auction complete the sale: each sees how to reach the other,
 * says when the car has changed hands, and can back out or report a problem. The
 * price itself is paid from buyer to seller directly, never through the site.
 *
 * The next bidder also lands here when the winner backed out, to take or leave the
 * car at their own bid.
 *
 * Once there is a sale to arrange, the room also holds its papers (the proof that
 * ownership was transferred) and the conversation between the two sides.
 */
export default function DealRoom() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const { user } = useAuth();
  const [deal, setDeal] = useState(null);
  const [error, setError] = useState('');
  const [toBilling, setToBilling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(null); // 'cancel' | 'report' | null
  const [reason, setReason] = useState('');
  const uid = useId();
  // The buttons that open the two panels: focus goes back to them when a panel is closed.
  const cancelButton = useRef(null);
  const reportButton = useRef(null);
  usePageTitle(deal?.auction?.title || t('deals.room'));

  const load = useCallback(async () => {
    try {
      const res = await backend.deal(id);
      setDeal(res.deal);
      setError('');
    } catch (err) {
      setError(moneyErrorMessage(err, t, t('deals.failedToLoad')));
    }
  }, [id, t]);
  useEffect(() => { load(); }, [load]);
  // The other side confirmed, cancelled or reported: the server says so at once.
  useRealtimeEvent('me:deal', load);
  useLiveRefresh(load, POLL_INTERVAL_MS);

  const act = async (action, body) => {
    setBusy(true);
    setError('');
    setToBilling(false);
    try {
      const res = await backend.dealAction(id, action, body);
      setDeal(res.deal);
      setPanel(null);
      setReason('');
    } catch (err) {
      setToBilling(needsBillingPage(err));
      setError(moneyErrorMessage(err, t, t('deals.actionFailed')));
    } finally {
      setBusy(false);
    }
  };

  if (!deal) return <div role={error ? 'alert' : 'status'} className="py-10 text-center text-sm text-slate-300">{error || t('common.loading')}</div>;

  const isBuyer = deal.role === 'buyer';
  const other = isBuyer ? deal.seller : deal.buyer;
  const date = (value) => formatDateTime(value, i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const { costs, can } = deal;
  const showDocuments = DOCUMENT_STATES.includes(deal.state) || (deal.state === 'cancelled' && deal.documents?.length > 0);
  // The two sides only: an administrator (no role) reads the deal, not the conversation.
  const showChat = Boolean(user && deal.role && other?.id && CHAT_STATES.includes(deal.state));

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-3xl mx-auto space-y-6">
      <div className="space-y-2">
        <SectionTag label={t('deals.room')} />
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl sm:text-3xl font-bold text-white break-words">{deal.auction.title}</h1>
          <span className={`px-3 py-1 rounded-full border text-xs font-semibold ${DEAL_STATE_TONE[deal.state]}`}>
            {t(`deals.state.${deal.state}`)}
          </span>
        </div>
        <Link to={`/auctions/${deal.auction.id}`} className="text-sm text-cyan-300 hover:underline">{t('deals.backToAuction')}</Link>
      </div>

      <div className={PANEL}>
        <div className="flex items-start gap-4 min-w-0">
          {deal.auction.image && (
            <img src={deal.auction.image} alt="" className="h-20 w-28 rounded-xl object-cover shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-sm text-slate-400">{t('deals.price')}</div>
            <div className="text-2xl sm:text-3xl font-extrabold text-cyan-200">{formatMoney(deal.price)}</div>
            <div className="text-xs text-slate-400 mt-1">
              {t(isBuyer ? 'deals.youAreBuyer' : 'deals.youAreSeller')}
              {deal.auction.plateNumber ? ` · ${deal.auction.plateNumber}` : ''}
            </div>
          </div>
        </div>

        {deal.state === 'offered' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-amber-300/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-100 space-y-1">
              <div className="font-semibold">{t('deals.offer.title')}</div>
              <div>{t('deals.offer.body', { amount: formatMoney(deal.price), until: date(deal.deadlineAt) })}</div>
              {costs.deposit > 0 && <div className="text-xs">{t('deals.offer.deposit', { amount: formatMoney(costs.deposit) })}</div>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button type="button" disabled={busy} onClick={() => act('accept')} className={`${BTN} bg-gradient-to-r from-emerald-500 to-teal-600 text-white`}>
                {t('deals.offer.accept')}
              </button>
              <button type="button" disabled={busy} onClick={() => act('decline')} className={`${BTN} border border-white/15 text-slate-100 hover:bg-white/10`}>
                {t('deals.offer.decline')}
              </button>
            </div>
          </div>
        )}

        {deal.state === 'pending' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-4 py-3 text-sm text-cyan-50 space-y-1">
              <div className="font-semibold">{t('deals.pending.title')}</div>
              <div>{t(isBuyer ? 'deals.pending.bodyBuyer' : 'deals.pending.bodySeller')}</div>
              <div className="text-xs text-cyan-100/80">{t('deals.pending.deadline', { until: date(deal.deadlineAt) })}</div>
            </div>
            <Contact title={t(isBuyer ? 'deals.theSeller' : 'deals.theBuyer')} person={other} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Confirmation label={t('deals.buyerSide')} done={deal.buyerConfirmed} />
              <Confirmation label={t('deals.sellerSide')} done={deal.sellerConfirmed} />
            </div>
            {deal.youConfirmed && <div role="status" className="text-sm text-emerald-200">{t('deals.pending.youConfirmed')}</div>}
          </div>
        )}

        {deal.state === 'disputed' && (
          <div className="rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-100 space-y-1">
            <div className="font-semibold">{t('deals.disputed.title')}</div>
            <div>{t(deal.reported?.byYou ? 'deals.disputed.byYou' : 'deals.disputed.byOther')}</div>
            {deal.reported?.reason && <div className="text-xs text-red-100/80 break-words">“{deal.reported.reason}”</div>}
          </div>
        )}

        {['completed', 'cancelled', 'declined'].includes(deal.state) && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm space-y-1 ${
              deal.state === 'completed'
                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
                : 'border-white/10 bg-slate-800/70 text-slate-200'
            }`}
          >
            <div className="font-semibold">{t(`deals.outcome.${deal.outcome}`, { defaultValue: t(`deals.state.${deal.state}`) })}</div>
            {deal.closedAt && <div className="text-xs opacity-80">{date(deal.closedAt)}</div>}
            {deal.resolutionNote && <div className="text-xs opacity-80 break-words">{deal.resolutionNote}</div>}
          </div>
        )}

        {error && (
          <div role="alert" className="text-sm text-red-400">
            {error}
            {toBilling && (
              <>
                {' '}
                <Link to="/billing" className="font-semibold text-cyan-300 underline">{t('money.goToBilling')}</Link>
              </>
            )}
          </div>
        )}

        {(can.confirm || can.cancel || can.report) && (
          <div className="space-y-2">
            {can.confirm && (
              <div className="space-y-1">
                <button type="button" disabled={busy} onClick={() => act('confirm')} className={`${BTN} w-full bg-gradient-to-r from-emerald-500 to-teal-600 text-white`}>
                  {t('deals.actions.confirm')}
                </button>
                <p className="text-xs text-slate-400">
                  {costs.commission > 0
                    ? t('deals.actions.confirmHint', { amount: formatMoney(costs.commission) })
                    : t('deals.actions.confirmHintFree')}
                </p>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {can.report && (
                <button ref={reportButton} type="button" disabled={busy} aria-expanded={panel === 'report'} aria-controls={`${uid}-report`} onClick={() => setPanel(panel === 'report' ? null : 'report')} className={`${BTN} border border-amber-300/40 bg-amber-500/10 text-amber-100 hover:bg-amber-500/15`}>
                  {t('deals.actions.report')}
                </button>
              )}
              {can.cancel && (
                <button ref={cancelButton} type="button" disabled={busy} aria-expanded={panel === 'cancel'} aria-controls={`${uid}-cancel`} onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')} className={`${BTN} border border-red-400/40 bg-red-500/10 text-red-100 hover:bg-red-500/15`}>
                  {t('deals.actions.cancel')}
                </button>
              )}
            </div>

            {panel === 'cancel' && (
              <div
                id={`${uid}-cancel`}
                role="group"
                aria-labelledby={`${uid}-cancel-title`}
                aria-describedby={`${uid}-cancel-cost`}
                className="rounded-xl border border-red-400/40 bg-red-500/10 p-4 space-y-3 text-sm text-red-50"
              >
                <div id={`${uid}-cancel-title`} className="font-semibold">{t('deals.cancel.title')}</div>
                <div id={`${uid}-cancel-cost`}>
                  {costs.cancellation > 0
                    ? t(isBuyer ? 'deals.cancel.costBuyer' : 'deals.cancel.costSeller', {
                        amount: formatMoney(isBuyer && deal.deposit ? deal.deposit.amount : costs.cancellation),
                      })
                    : t('deals.cancel.costFree')}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => act('cancel')} className={`${BTN} bg-red-600 text-white`}>
                    {t('deals.cancel.yes')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPanel(null);
                      cancelButton.current?.focus();
                    }}
                    className={`${BTN} border border-white/20 text-white`}
                  >
                    {t('deals.cancel.no')}
                  </button>
                </div>
              </div>
            )}

            {panel === 'report' && (
              <form
                id={`${uid}-report`}
                aria-labelledby={`${uid}-report-title`}
                onSubmit={(e) => { e.preventDefault(); act('report', { reason }); }}
                className="rounded-xl border border-amber-300/40 bg-amber-500/10 p-4 space-y-3 text-sm text-amber-50"
              >
                <div id={`${uid}-report-title`} className="font-semibold">{t('deals.report.title')}</div>
                <div id={`${uid}-report-hint`} className="text-xs">{t('deals.report.hint')}</div>
                <textarea
                  aria-labelledby={`${uid}-report-title`}
                  aria-describedby={`${uid}-report-hint`}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  minLength={10}
                  maxLength={1000}
                  required
                  className="w-full rounded-xl border border-white/10 bg-slate-800/70 px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-amber-300"
                  placeholder={t('deals.report.placeholder')}
                />
                <div className="flex flex-wrap gap-2">
                  <button disabled={busy} className={`${BTN} bg-amber-400 text-slate-900`}>{t('deals.report.send')}</button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPanel(null);
                      reportButton.current?.focus();
                    }}
                    className={`${BTN} border border-white/20 text-white`}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      {showDocuments && <DealDocuments dealId={id} deal={deal} onDeal={setDeal} onReload={load} />}

      {showChat && (
        <div className="min-w-0">
          <ChatPanel
            auctionId={deal.auction.id}
            sellerId={isBuyer ? other.id : user.id}
            defaultPeerId={isBuyer ? undefined : other.id}
            defaultPeerName={isBuyer ? undefined : other.name}
            title={t(isBuyer ? 'deals.chat.withSeller' : 'deals.chat.withBuyer')}
          />
        </div>
      )}

      {(deal.deposit || deal.fees.length > 0) && (
        <div className={PANEL}>
          <h2 className="text-lg font-semibold text-white">{t('deals.moneyTitle')}</h2>
          <ul className="divide-y divide-white/5 text-sm">
            {deal.deposit && (
              <li className="py-2 flex items-center justify-between gap-3">
                <span className="text-slate-200">{t('deals.deposit')}</span>
                <span className="text-end">
                  <b className="text-white">{formatMoney(deal.deposit.amount)}</b>
                  <span className="block text-xs text-slate-400">{t(`deals.depositStatus.${deal.deposit.status}`)}</span>
                </span>
              </li>
            )}
            {deal.fees.map((fee) => (
              <li key={fee.id} className="py-2 flex items-center justify-between gap-3">
                <span className="text-slate-200">{t(`money.feeKind.${fee.kind}`)}</span>
                <span className="text-end">
                  <b className="text-white">{formatMoney(fee.amount)}</b>
                  <span className={`block text-xs ${fee.status === 'failed' ? 'text-red-300' : 'text-slate-400'}`}>
                    {t(`money.feeStatus.${fee.status}`)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <Link to="/billing" className="inline-block text-sm font-semibold text-cyan-300 hover:underline">{t('money.goToBilling')}</Link>
        </div>
      )}
    </section>
  );
}
