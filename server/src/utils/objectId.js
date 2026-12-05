import createError from 'http-errors';
import mongoose from 'mongoose';

/**
 * Converts a value into a Mongoose ObjectId, validating it first.
 * @param {*} value - The candidate id value; falsy values yield null.
 * @param {string} [message='Invalid id'] - Error message used when validation fails.
 * @returns {mongoose.Types.ObjectId|null} The ObjectId, or null when value is falsy.
 * @throws {HttpError} 400 when the value is not a valid ObjectId.
 */
export function toObjectId(value, message = 'Invalid id') {
  if (!value) return null;
  if (!mongoose.Types.ObjectId.isValid(value)) throw createError(400, message);
  return new mongoose.Types.ObjectId(value);
}
