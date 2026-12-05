/**
 * Categories router.
 * Public listing of categories plus admin-only creation, updating, and deletion.
 */
import { Router } from 'express';
import { createCategory, deleteCategory, listCategories, updateCategory } from '../controllers/categoryController.js';
import { adminOnly, requireAuth } from '../middlewares/auth.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

// List all categories; public.
router.get('/', listCategories);
// Create a category; admin only.
router.post('/', requireAuth, adminOnly, validate(schemas.category), createCategory);
// Update a category; admin only.
router.put('/:id', requireAuth, adminOnly, validate(schemas.categoryUpdate), updateCategory);
// Delete a category; admin only.
router.delete('/:id', requireAuth, adminOnly, deleteCategory);

export default router;
