/**
 * Integration router.
 * Wraps third-party vehicle data lookups: license-plate lookup and plate verification.
 */
import { Router } from 'express';
import { postVerifyPlate } from '../controllers/integrationController.js';
import { rateLimit } from '../middlewares/rateLimit.js';

const router = Router();
const verifyLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10/min per IP

// Verify a license plate against the external service; rate limited per IP.
router.post('/plate/verify', verifyLimiter, postVerifyPlate);

export default router;
