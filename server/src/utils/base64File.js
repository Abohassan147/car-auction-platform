import createError from 'http-errors';

/**
 * Decodes an uploaded file from a raw base64 string or a `data:<type>;base64,<data>`
 * URL into a buffer, deriving the content type from the data URL when none is given.
 * @param {string} file - The base64-encoded content or data URL.
 * @param {string} [providedType] - Explicit content type that overrides any detected type.
 * @returns {{ buffer: Buffer, contentType: string }}
 * @throws {HttpError} 400 if no file is supplied or the data URL is malformed.
 */
export function parseBase64File(file, providedType) {
  if (!file) throw createError(400, 'file is required');
  if (file.startsWith('data:')) {
    const match = /^data:(?<type>[^;]+);base64,(?<data>.+)$/.exec(file);
    if (!match?.groups?.data) throw createError(400, 'Invalid data URL');
    return {
      buffer: Buffer.from(match.groups.data, 'base64'),
      contentType: providedType || match.groups.type,
    };
  }
  return {
    buffer: Buffer.from(file, 'base64'),
    contentType: providedType || 'application/octet-stream',
  };
}
