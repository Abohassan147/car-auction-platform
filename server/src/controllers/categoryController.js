import createError from 'http-errors';
import Category from '../models/Category.js';
import { invalidateCache, withCache } from '../utils/responseCache.js';
import { withDbTiming } from '../utils/observability.js';

const defaultCategories = [
  'Sedan',
  'SUV',
  'Truck',
  'Coupe',
  'Convertible',
  'Sport',
  'Hatchback',
  'Wagon',
  'Van',
  'Motorcycle',
  'Electric',
  'Hybrid',
  'Luxury',
  'Off-road',
  'Other',
];

/**
 * Converts a category name into a URL-friendly slug by lowercasing,
 * trimming, and replacing non-alphanumeric runs with single hyphens.
 *
 * @param {string} name The category name to slugify.
 * @returns {string} The normalized slug.
 */
const toSlug = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

let defaultsReady = false;
let defaultsPromise = null;

/**
 * Lazily seeds the default category list into the database exactly once
 * per process, using an upsert bulk write so existing categories are left
 * untouched. Caches the in-flight promise to avoid duplicate seeding.
 *
 * @param {import('express').Request} req Express request, used for DB timing.
 * @returns {Promise<void>}
 */
async function ensureDefaults(req) {
  if (defaultsReady) return;
  if (!defaultsPromise) {
    defaultsPromise = withDbTiming(req, 'category.defaults', async () => {
      const ops = defaultCategories.map((name) => {
        const slug = toSlug(name);
        return {
          updateOne: {
            filter: { slug },
            update: { $setOnInsert: { name, slug, description: '' } },
            upsert: true,
          },
        };
      });
      await Category.bulkWrite(ops, { ordered: false });
    }).catch((err) => {
      defaultsPromise = null;
      throw err;
    });
  }
  await defaultsPromise;
  defaultsReady = true;
}

/**
 * Handles GET /api/categories — returns all categories sorted by name, with the
 * catch-all "Other" category always last so it never sits in the middle of the list.
 * Ensures default categories exist, serves the result from a 10-minute
 * response cache, and responds with the category list JSON.
 */
export async function listCategories(req, res) {
  const categories = await withCache('categories:list', 10 * 60 * 1000, async () => {
    await ensureDefaults(req);
    const list = await withDbTiming(req, 'category.list', () => Category.find({}).sort({ name: 1 }).select('name slug description').lean());
    const isOther = (c) => c.slug === 'other';
    return [...list.filter((c) => !isOther(c)), ...list.filter(isOther)];
  });
  res.json(categories);
}

/**
 * Handles POST /api/categories — creates a new category.
 * Reads name, slug, and description from req.body, rejects duplicate
 * slugs with a 409, invalidates the category list cache, and responds
 * with the created category and a 201 status.
 */
export async function createCategory(req, res) {
  const { name, slug, description } = req.body;
  const existing = await Category.findOne({ slug });
  if (existing) throw createError(409, 'Slug already exists');
  const category = await Category.create({ name, slug, description });
  invalidateCache('categories:list');
  res.status(201).json(category);
}

/**
 * Handles PUT/PATCH /api/categories/:id — updates an existing category.
 * Reads the category id from req.params and applies the fields from
 * req.body, returns 404 if not found, invalidates the list cache, and
 * responds with the updated category.
 */
export async function updateCategory(req, res) {
  const category = await Category.findById(req.params.id);
  if (!category) throw createError(404, 'Category not found');
  // Whitelist updatable fields (never copy req.body wholesale onto the document)
  const { name, slug, description } = req.body || {};
  if (slug !== undefined && slug !== category.slug) {
    const existing = await Category.findOne({ slug, _id: { $ne: category._id } });
    if (existing) throw createError(409, 'Slug already exists');
    category.slug = slug;
  }
  if (name !== undefined) category.name = name;
  if (description !== undefined) category.description = description;
  await category.save();
  invalidateCache('categories:list');
  res.json(category);
}

/**
 * Handles DELETE /api/categories/:id — deletes a category.
 * Reads the category id from req.params, returns 404 if not found,
 * invalidates the list cache, and responds with { ok: true }.
 */
export async function deleteCategory(req, res) {
  const category = await Category.findById(req.params.id);
  if (!category) throw createError(404, 'Category not found');
  await category.deleteOne();
  invalidateCache('categories:list');
  res.json({ ok: true });
}
