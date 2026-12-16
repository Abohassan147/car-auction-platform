import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCountdown } from '../utils/formatTime';
import { serverNow } from '../utils/serverClock';
import { isLastMinute } from '../pages/auction-detail/liveSignals';

/**
 * "Xh Ym Zs" to a moment, re-rendered once a second by this component alone. The
 * detail page used to feed a one-second clock through all of its derived facts, so
 * the whole page reconciled every second; now only this span does.
 * Renders nothing without a valid target, and stops ticking once it has passed.
 *
 * It is a timer to assistive technology: read on demand, not announced each second.
 * With `urgentUnderMs` the last stretch reads as urgent: bold and in the danger
 * colour, and said once in words to a screen reader when it begins.
 *
 * @param {Object} props
 * @param {string|Date|number|null} props.target
 * @param {string} [props.className]
 * @param {number} [props.urgentUnderMs] - e.g. 60000 for the last minute; 0 for never.
 */
export default function Countdown({ target, className = '', urgentUnderMs = 0 }) {
  const { t } = useTranslation();
  const targetMs = target ? new Date(target).getTime() : NaN;
  const [now, setNow] = useState(() => serverNow());

  useEffect(() => {
    if (!Number.isFinite(targetMs)) return undefined;
    setNow(serverNow());
    const tick = setInterval(() => {
      const current = serverNow();
      setNow(current);
      if (current >= targetMs) clearInterval(tick);
    }, 1000);
    return () => clearInterval(tick);
  }, [targetMs]);

  if (!Number.isFinite(targetMs)) return null;
  const urgent = urgentUnderMs > 0 && isLastMinute(targetMs - now, urgentUnderMs);
  const closing = urgentUnderMs > 0 && isLastMinute(targetMs - now, 300000);
  const tone = urgent ? 'font-extrabold text-danger closing-fast' : closing ? 'text-amber-200 closing' : '';
  const classes = [className, tone].filter(Boolean).join(' ');
  return (
    <>
      <span role="timer" className={classes || undefined}>{formatCountdown(targetMs, t, now)}</span>
      {urgentUnderMs > 0 && (
        <span role="status" className="sr-only">{urgent ? t('auctionDetail.countdown.lastMinute') : ''}</span>
      )}
    </>
  );
}
