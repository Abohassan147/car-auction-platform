/**
 * Media router.
 * Handles authenticated media (image) uploads.
 */
import { Router } from 'express';
import { uploadMedia } from '../controllers/mediaController.js';
import { requireAuth } from '../middlewares/auth.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

// Upload a media file; requires auth, body validated.
router.post('/upload', requireAuth, validate(schemas.mediaUpload), uploadMedia);

export default router;
