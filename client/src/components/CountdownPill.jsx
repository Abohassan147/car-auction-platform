import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '../utils/formatTime';
import { serverNow } from '../utils/serverClock';
import { isLastMinute } from '../pages/auction-detail/liveSignals';

/**
 * Live-updating pill showing the time until an auction starts, the time remaining
 * until it ends, a paused indicator, or an "ended" label. Re-renders every second.
 * In the last minute before the end it reads as urgent: the danger colour, and the
 * words for a screen reader.
 *
 * @param {Object} props
 * @param {string|Date} [props.endsAt]
 * @param {string|Date} [props.startsAt]
 * @param {string} [props.status] - Derived state, used to detect the paused state.
 */
export default function CountdownPill({ endsAt, startsAt, status }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => serverNow());

  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(id);
  }, []);

  const startMs = startsAt ? new Date(startsAt).getTime() : null;
  const endMs = endsAt ? new Date(endsAt).getTime() : null;
  const hasStarted = startMs && now >= startMs;
  const hasEnded = endMs && now >= endMs;
  const timeLeft = endMs ? endMs - now : null;
  const timeUntilStart = startMs ? startMs - now : null;

  let label = t('home.ended');
  let tone = 'bg-slate-900/85 text-slate-100 border border-white/15 shadow-sm backdrop-blur';
  let counting = false;
  let urgent = false;

  if (!hasStarted && timeUntilStart !== null && timeUntilStart > 0) {
    label = `${t('auctionDetail.startsIn')} ${formatDuration(timeUntilStart)}`;
    tone = 'bg-cyan-600/20 text-cyan-50 border border-cyan-300/50 shadow-sm backdrop-blur';
    counting = true;
  } else if (hasStarted && !hasEnded && timeLeft !== null && timeLeft > 0) {
    label = `${formatDuration(timeLeft)} ${t('home.left')}`;
    counting = true;
    urgent = status !== 'paused' && isLastMinute(timeLeft);
    tone = urgent
      ? 'bg-rose-950/95 text-danger-soft border border-danger/60 closing-fast'
      : status !== 'paused' && isLastMinute(timeLeft, 300000)
        ? 'bg-amber-950/95 text-amber-100 border border-amber-300/60 closing'
      : 'bg-emerald-600/20 text-emerald-50 border border-emerald-300/50 shadow-sm backdrop-blur';
  } else if (status === 'paused' && hasStarted) {
    label = t('admin.status.paused');
    tone = 'bg-amber-600/20 text-amber-50 border border-amber-300/50 shadow-sm backdrop-blur';
  }

  return (
    <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] min-w-0 max-w-full ${urgent ? 'font-extrabold' : 'font-semibold'} ${tone}`}>
      <span aria-hidden="true" className="w-2 h-2 rounded-full bg-current opacity-70 shrink-0" />
      {urgent && <span className="sr-only">{t('auctionDetail.countdown.lastMinute')}</span>}
      <span role={counting ? 'timer' : undefined} className="truncate">{label}</span>
    </span>
  );
}
