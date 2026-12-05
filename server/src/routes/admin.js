/**
 * Admin router.
 * Provides admin-only operations for managing users, auctions, support tickets,
 * audit/API logs, and system config. Every route requires authentication and the
 * admin role (applied once below), and every write body is validated with Joi.
 * Auction deletion is handled by DELETE /auctions/:id (admin only).
 */
import { Router } from 'express';
import {
  deleteUser,
  getApiLogs,
  getAuditLogs,
  getServerStatus,
  getStats,
  getSystemConfig,
  listAuctionsAdmin,
  listUsers,
  pauseAllAuctions,
  resumeAllAuctions,
  toggleAuctionSuspension,
  updateSystemConfig,
  updateUser,
} from '../controllers/adminController.js';
import { cancelAuction } from '../controllers/auctionController.js';
import { adminGetTicket, adminListTickets, adminReplyToTicket, updateTicketStatus } from '../controllers/ticketController.js';
import { loadAuction } from '../middlewares/ownership.js';
import { requireAuth, requireRole } from '../middlewares/auth.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

router.use(requireAuth, requireRole('admin'));

// Dashboard statistics overview.
router.get('/stats', getStats);
// Live server/runtime status.
router.get('/server-status', getServerStatus);

// List user accounts.
router.get('/users', listUsers);
// Update a user account.
router.put('/users/:id', validate(schemas.adminUpdateUser), updateUser);
// Delete a user account.
router.delete('/users/:id', deleteUser);

// List auctions with admin-level detail.
router.get('/auctions', listAuctionsAdmin);
// Suspend or unsuspend an auction.
router.post('/auctions/:id/suspend', validate(schemas.adminSuspendAuction), toggleAuctionSuspension);
// Cancel an auction (loads it first via loadAuction).
router.post('/auctions/:id/cancel', loadAuction, cancelAuction);
// Pause all active auctions at once.
router.post('/auctions/pause-all', pauseAllAuctions);
// Resume all paused auctions at once.
router.post('/auctions/resume-all', resumeAllAuctions);

// List support tickets.
router.get('/tickets', adminListTickets);
// View a single support ticket.
router.get('/tickets/:id', adminGetTicket);
// Post an admin reply to a ticket.
router.post('/tickets/:id/reply', validate(schemas.adminTicketReply), adminReplyToTicket);
// Update a ticket's status.
router.patch('/tickets/:id/status', validate(schemas.adminTicketStatus), updateTicketStatus);

// Read the audit log.
router.get('/logs/audit', getAuditLogs);
// Read the API request log.
router.get('/logs/api', getApiLogs);

// Read system configuration.
router.get('/config', getSystemConfig);
// Update system configuration.
router.put('/config', validate(schemas.adminSystemConfig), updateSystemConfig);

export default router;
