import mongoose from 'mongoose';

/**
 * Category represents a grouping used to organize cars/auctions. Key fields:
 * name, a unique URL-friendly slug, and an optional description.
 */
const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
    description: { type: String, default: '' },
  },
  { timestamps: true }
);

categorySchema.index({ name: 1 });

const Category = mongoose.model('Category', categorySchema);
export default Category;
