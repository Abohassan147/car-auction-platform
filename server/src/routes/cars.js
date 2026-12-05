/**
 * Cars router.
 * Authenticated creation, updating, and deletion of car listings, guarded by
 * ownership and edit/delete-window checks.
 */
import { Router } from 'express';
import { createCar, deleteCar, updateCar } from '../controllers/carController.js';
import { requireAuth, requireActiveStatus } from '../middlewares/auth.js';
import { enforceCarDeleteWindow, enforceCarEditPermissions, loadCar } from '../middlewares/ownership.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { validate, schemas } from '../middlewares/validation.js';

const router = Router();

const carWriteLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 writes per minute

// Create a car listing; requires auth, an active (non-suspended) account, rate limit, and body validation.
router.post('/', requireAuth, requireActiveStatus, carWriteLimiter, validate(schemas.createCar), createCar);
// Update a car listing (validates the body, loads it and enforces edit permissions); requires auth, rate limited.
router.put('/:id', requireAuth, carWriteLimiter, validate(schemas.updateCar), loadCar, enforceCarEditPermissions, updateCar);
// Delete a car listing (loads it and enforces the delete window); requires auth, rate limited.
router.delete('/:id', requireAuth, carWriteLimiter, loadCar, enforceCarDeleteWindow, deleteCar);

export default router;
