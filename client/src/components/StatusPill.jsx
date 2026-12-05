import React from 'react';
import { useTranslation } from 'react-i18next';
import Pill from './Pill';
import { AUCTION_STATE_TONES, getAuctionStatusLabel } from '../utils/auctionStatus';

/**
 * Colour-coded auction state pill (dot + localized label) for dark surfaces.
 *
 * @param {Object} props
 * @param {string} [props.status] - Derived auction state (see utils/auctionStatus.js).
 */
export default function StatusPill({ status = 'live' }) {
  const { t } = useTranslation();
  return (
    <Pill tone={AUCTION_STATE_TONES[status] || 'slate'} dot pulse={status === 'live'}>
      {getAuctionStatusLabel(status, t)}
    </Pill>
  );
}
