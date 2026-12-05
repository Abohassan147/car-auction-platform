import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRealtimeConnected } from '../../hooks/useRealtime';
import { realtimeEnabled } from '../../services/realtime';
import { RECONNECT_GRACE_MS, connectionStatus } from './liveSignals';

const LOOK = {
  live: { badge: 'ui-badge-success', dot: 'bg-success animate-pulse', key: 'auctionDetail.connection.live' },
  reconnecting: { badge: 'ui-badge-warning', dot: 'bg-warning', key: 'auctionDetail.connection.reconnecting' },
  polling: { badge: 'ui-badge-neutral', dot: 'bg-ink-faint', key: 'auctionDetail.connection.polling' },
};

/**
 * Says in words how the page is kept current: pushed by the server the moment
 * something happens, or asked for again every few seconds while the connection is
 * down. Nothing once the auction is over.
 *
 * It is a polite status: a screen reader hears the change, and the words carry the
 * meaning, not the colour of the dot. A connection that drops and comes straight
 * back (as it does while the page opens) is not reported.
 *
 * @param {Object} props
 * @param {string} props.state - The derived state of the auction.
 */
export default function ConnectionChip({ state }) {
  const { t } = useTranslation();
  const connected = useRealtimeConnected();
  const status = connectionStatus({ state, connected, realtimeEnabled });
  const [shown, setShown] = useState(status === 'reconnecting' ? null : status);

  useEffect(() => {
    if (status !== 'reconnecting') {
      setShown(status);
      return undefined;
    }
    const timer = setTimeout(() => setShown(status), RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [status]);

  // Over is over at once, whatever was on screen.
  const look = status === null ? null : LOOK[shown];
  return (
    <span role="status" aria-live="polite" className={look ? look.badge : 'sr-only'}>
      {look && (
        <>
          <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${look.dot}`} />
          <span className="truncate">{t(look.key)}</span>
        </>
      )}
    </span>
  );
}
