/**
 * Derives normalized pagination values from a request query, clamping page to >= 1
 * and limit to the 1-50 range (default 12) and computing the skip offset.
 * @param {{ page?: string|number, limit?: string|number }} query - The request query.
 * @returns {{ page: number, limit: number, skip: number }} Pagination parameters.
 */
export function getPagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 12));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

/**
 * The paginated list envelope every list endpoint answers with.
 * @param {Array} items
 * @param {number} total
 * @param {{ page: number, limit: number }} pagination - From getPagination().
 * @returns {{ items: Array, total: number, page: number, pages: number }}
 */
export function paginate(items, total, { page, limit }) {
  return { items, total, page, pages: Math.ceil(total / limit) };
}
