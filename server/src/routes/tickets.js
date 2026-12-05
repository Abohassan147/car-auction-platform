/**
 * Support tickets router.
 * Lets authenticated users open support tickets, list their own tickets, view a
 * ticket and reply to it. All routes require authentication.
 */
import { Router } from 'express';
import { createTicket, getTicket, listMyTickets, replyToTicket } from '../controllers/ticketController.js';
import { requireAuth } from '../middlewares/auth.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

const ticketWriteLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 writes per minute

// Create a support ticket; requires auth, rate limited.
router.post('/', requireAuth, ticketWriteLimiter, validate(schemas.createTicket), createTicket);
// List the current user's tickets; requires auth.
router.get('/me', requireAuth, listMyTickets);
// View a single ticket; requires auth.
router.get('/:id', requireAuth, getTicket);
// Reply to a ticket; requires auth, rate limited.
router.post('/:id/reply', requireAuth, ticketWriteLimiter, validate(schemas.ticketReply), replyToTicket);

export default router;
