import {
  ANTI_SNIPING_EXTENSION_MS,
  ANTI_SNIPING_WINDOW_MS,
  DEFAULT_AUCTION_DURATION_MS,
  MAX_AUCTION_DURATION_MS,
  MAX_LISTING_IMAGES,
  MAX_TICKET_ATTACHMENTS,
  MIN_BID_INCREMENT_RATIO,
  OWNER_AUCTION_SELF_CANCEL_WINDOW_MS,
} from '../constants/auctionPolicy.js';
import { MAX_PROFILE_PICTURE_BYTES, MAX_UPLOAD_BYTES } from '../constants/security.js';

/** The policy numbers the client may show as hints; the server enforces every one. */
export const PUBLIC_POLICY = Object.freeze({
  minBidIncrementRatio: MIN_BID_INCREMENT_RATIO,
  ownerSelfCancelWindowMs: OWNER_AUCTION_SELF_CANCEL_WINDOW_MS,
  antiSnipingWindowMs: ANTI_SNIPING_WINDOW_MS,
  antiSnipingExtensionMs: ANTI_SNIPING_EXTENSION_MS,
  defaultAuctionDurationMs: DEFAULT_AUCTION_DURATION_MS,
  maxAuctionDurationMs: MAX_AUCTION_DURATION_MS,
  maxListingImages: MAX_LISTING_IMAGES,
  maxTicketAttachments: MAX_TICKET_ATTACHMENTS,
  maxProfilePictureBytes: MAX_PROFILE_PICTURE_BYTES,
  maxUploadBytes: MAX_UPLOAD_BYTES,
});

/**
 * Express handler (GET /api/policy). Answers the constants the client used to keep
 * as a hand-maintained copy of this file's sources, so a change here reaches the
 * hints and button logic without a client release. Public and cacheable.
 */
export function getPublicPolicy(_req, res) {
  res.set('Cache-Control', 'public, max-age=600');
  res.json(PUBLIC_POLICY);
}
