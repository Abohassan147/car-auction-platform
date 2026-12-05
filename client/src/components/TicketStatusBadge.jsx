import React from 'react';
import { useTranslation } from 'react-i18next';
import Pill from './Pill';
import { formatTicketStatus } from '../utils/ticketUtils';

const TONES = {
  open: 'blue',
  in_review: 'orange',
  waiting_for_user: 'yellow',
  resolved: 'green',
  rejected: 'red',
  approved: 'green',
};

/**
 * Colour-coded badge for a support-ticket status with a localized label.
 *
 * @param {Object} props
 * @param {string} props.status - Ticket status code (e.g. "open", "in_review", "resolved").
 * @param {string} [props.className] - Additional classes.
 */
export default function TicketStatusBadge({ status, className = '' }) {
  const { t } = useTranslation();
  return (
    <Pill variant="light" tone={TONES[status] || TONES.open} className={className}>
      {formatTicketStatus(status, t)}
    </Pill>
  );
}
