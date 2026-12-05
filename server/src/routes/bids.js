/**
 * Bids router.
 * Allows authenticated users to place bids (with account-status checks, rate
 * limiting, and validation) and to list their own bids.
 */
import { Router } from 'express';
import { placeBid } from '../controllers/bidController.js';
import { requireAuth, requireActiveStatus } from '../middlewares/auth.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { validate, schemas } from '../middlewares/validation.js';

const router = Router();

const bidLimiter = rateLimit({ windowMs: 60_000, max: 20 }); // 20 bids per minute

// Place a bid; requires auth, an active (non-suspended) account, rate limit, and body validation.
router.post('/', requireAuth, requireActiveStatus, bidLimiter, validate(schemas.placeBid), placeBid);

export default router;
