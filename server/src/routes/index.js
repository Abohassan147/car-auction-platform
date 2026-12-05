/**
 * Root API router.
 * Applies the maintenance gate, then mounts all feature routers under their URL
 * prefixes (auth, cars, categories, auctions, bids, admin, integration, me,
 * messages, media, account, tickets) and exports the combined router for the
 * Express app.
 */
import { Router } from 'express';
import adminRoutes from './admin.js';
import auctionRoutes from './auctions.js';
import authRoutes from './auth.js';
import bidRoutes from './bids.js';
import carRoutes from './cars.js';
import categoryRoutes from './categories.js';
import integrationRoutes from './integration.js';
import meRoutes from './me.js';
import messageRoutes from './messages.js';
import mediaRoutes from './media.js';
import accountRoutes from './account.js';
import ticketRoutes from './tickets.js';
import { getPublicPolicy } from '../controllers/policyController.js';
import { maintenanceGate } from '../middlewares/maintenance.js';

const router = Router();

// While SystemConfig.maintenanceMode is on, everything but auth and admin answers 503
// to non-admins (see middlewares/maintenance.js).
router.use(maintenanceGate);

// The policy numbers the client mirrors (bid increment, image limits...).
router.get('/policy', getPublicPolicy);
// Authentication and session endpoints.
router.use('/auth', authRoutes);
// Car listing endpoints.
router.use('/cars', carRoutes);
// Category endpoints.
router.use('/categories', categoryRoutes);
// Auction endpoints.
router.use('/auctions', auctionRoutes);
// Bidding endpoints.
router.use('/bids', bidRoutes);
// Admin/staff management endpoints.
router.use('/admin', adminRoutes);
// Third-party integration endpoints.
router.use('/integration', integrationRoutes);
// Current-user ("me") endpoints.
router.use('/me', meRoutes);
// Messaging endpoints.
router.use('/messages', messageRoutes);
// Media upload/serving endpoints.
router.use('/media', mediaRoutes);
// Account settings endpoints.
router.use('/account', accountRoutes);
// Support ticket endpoints.
router.use('/tickets', ticketRoutes);

export default router;
