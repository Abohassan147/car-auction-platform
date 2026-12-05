import React from 'react';
import { useTranslation } from 'react-i18next';
import Pill from './Pill';
import { AUCTION_STATE_TONES, getAuctionStatusLabel } from '../utils/auctionStatus';

/** Service/health values the dashboard shows besides auction states. */
const SERVICE_TONES = {
  healthy: 'emerald',
  online: 'emerald',
  running: 'emerald',
  offline: 'rose',
  error: 'rose',
  degraded: 'orange',
  warning: 'orange',
  warn: 'orange',
};

/**
 * Small light-surface pill for the admin dashboard: auction states and service
 * health values, matched case-insensitively.
 *
 * @param {Object} props
 * @param {string} props.value - Raw status value (e.g. "healthy", "live", "error").
 */
export default function AdminStatusPill({ value }) {
  const { t } = useTranslation();
  const key = String(value || 'unknown').toLowerCase().replace('canceled', 'cancelled');
  const serviceLabels = {
    healthy: t('admin.status.healthy'),
    online: t('admin.status.online'),
    running: t('admin.status.running'),
    offline: t('admin.status.offline'),
    error: t('admin.status.error'),
    degraded: t('admin.status.degraded'),
    warning: t('admin.status.warning'),
    warn: t('admin.status.warning'),
    unknown: t('tickets.unknown'),
  };
  const label = serviceLabels[key] || getAuctionStatusLabel(key, t);
  const tone = SERVICE_TONES[key] || AUCTION_STATE_TONES[key] || 'slate';
  return <Pill variant="light" tone={tone}>{label}</Pill>;
}
