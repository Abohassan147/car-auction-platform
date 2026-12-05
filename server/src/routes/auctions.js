/**
 * Auctions router.
 * Public listing/detail plus authenticated creation, cancellation, admin deletion,
 * and "no completion" reporting of auctions.
 */
import { Router } from 'express';
import { cancelAuction, createAuction, deleteAuction, getAuction, listAuctions } from '../controllers/auctionController.js';
import { createTicket } from '../controllers/ticketController.js';
import { adminOnly, optionalAuth, requireAuth, requireActiveStatus } from '../middlewares/auth.js';
import { loadAuction, enforceAuctionCancellationWindow } from '../middlewares/ownership.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { validate, validateQuery, schemas } from '../middlewares/validation.js';

const router = Router();

const auctionWriteLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 writes per minute

/** Turns the route into a no-completion ticket body before the shared validator runs. */
function asNoCompletionReport(req, _res, next) {
  req.body = { ...(req.body || {}), auctionId: req.params.id, type: 'no_completion_of_deal' };
  next();
}

// List auctions with validated query filters; public.
router.get('/', validateQuery(schemas.auctionQuery), listAuctions);
// Get a single auction by id; public. Optional auth lets admins see real bidder
// data and marks the requester's own bids; anonymous visitors get anonymized bids.
router.get('/:id', optionalAuth, getAuction);
// Create an auction; requires auth, an active (non-suspended) account, rate limit, and body validation.
router.post('/', requireAuth, requireActiveStatus, auctionWriteLimiter, validate(schemas.createAuction), createAuction);
// Report that a deal was not completed by opening a support ticket; requires auth.
router.post('/:id/reports/no-completion', requireAuth, asNoCompletionReport, validate(schemas.createTicket), createTicket);
// Cancel an auction (loads it and enforces the cancellation window); requires auth, rate limited.
router.post('/:id/cancel', requireAuth, auctionWriteLimiter, loadAuction, enforceAuctionCancellationWindow, cancelAuction);
// Delete an auction; admin only, rate limited.
router.delete('/:id', requireAuth, adminOnly, auctionWriteLimiter, deleteAuction);

export default router;
