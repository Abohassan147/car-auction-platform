/**
 * Current-user ("me") router.
 * Aggregates the authenticated user's personal data: their bids and watchlist
 * management. All routes require authentication.
 */
import { Router } from 'express';
import { addToWatchlist, listMyWatchlist, removeFromWatchlist } from '../controllers/watchlistController.js';
import { requireAuth } from '../middlewares/auth.js';

const router = Router();

// List the current user's watchlist; requires auth.
router.get('/watchlist', requireAuth, listMyWatchlist);
// Add an auction to the current user's watchlist; requires auth.
router.post('/watchlist/:auctionId', requireAuth, addToWatchlist);
// Remove an auction from the current user's watchlist; requires auth.
router.delete('/watchlist/:auctionId', requireAuth, removeFromWatchlist);

export default router;
