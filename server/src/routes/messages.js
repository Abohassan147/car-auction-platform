/**
 * Messages router.
 * Provides authenticated user-to-user messaging: listing threads, resolving a chat
 * contact, listing messages in a thread, and sending new messages.
 */
import { Router } from 'express';
import { createMessage, getChatContact, listMessages, listThreads } from '../controllers/messageController.js';
import { requireAuth } from '../middlewares/auth.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

const messageWriteLimiter = rateLimit({ windowMs: 60_000, max: 30 }); // 30 messages per minute

// List the current user's conversation threads; requires auth.
router.get('/threads', requireAuth, listThreads);
// Resolve the chat contact (other party) for a conversation; requires auth.
router.get('/contact', requireAuth, getChatContact);
// List messages within a thread; requires auth.
router.get('/', requireAuth, listMessages);
// Send a new message; requires auth, rate limited, body validated.
router.post('/', requireAuth, messageWriteLimiter, validate(schemas.createMessage), createMessage);

export default router;
