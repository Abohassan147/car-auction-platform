import createError from 'http-errors';
import { nanoid } from 'nanoid';
import { generateSignedUrl, isCdnConfigured, uploadToCdn } from '../services/cdn.js';
import { parseBase64File } from '../utils/base64File.js';
import { ALLOWED_IMAGE_TYPES, MAX_UPLOAD_BYTES } from '../constants/security.js';

/**
 * POST /media/upload — uploads a base64-encoded image to the configured CDN.
 * Reads { file, contentType, keyPrefix } from the validated body, checks type and
 * size, stores the file under a server-generated key, and produces a signed access
 * URL. The object key is always generated server-side so a client can never
 * overwrite an existing object.
 * Responds with JSON { key, url, expiresAt } and HTTP 201; 413 when the file is too
 * large, 503 if the CDN is not configured.
 */
export async function uploadMedia(req, res) {
  if (!isCdnConfigured()) {
    throw createError(503, 'Media storage is not configured. Please contact support.');
  }
  const { file, contentType, keyPrefix } = req.body;
  const { buffer, contentType: detectedType } = parseBase64File(file, contentType);
  if (!ALLOWED_IMAGE_TYPES.includes(detectedType)) {
    throw createError(400, `Unsupported file type. Allowed: ${ALLOWED_IMAGE_TYPES.join(', ')}`);
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw createError(413, 'File too large. Maximum size is 8 MB.');
  }
  const key = `${keyPrefix}/${Date.now()}-${nanoid(10)}`;
  await uploadToCdn({ key, buffer, contentType: detectedType });
  const signed = await generateSignedUrl(key);
  res.status(201).json({ key, url: signed.url, expiresAt: signed.expiresAt });
}
