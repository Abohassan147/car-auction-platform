/**
 * What an uploaded file really is, and a clean copy of it.
 *
 * The type a browser claims is never trusted: the first bytes decide. A photo is then
 * decoded and written again, which drops everything that is not the picture (where it
 * was taken, the camera, anything hidden after the image data) and brings it down to
 * a size worth serving.
 */
import sharp from 'sharp';
import { AppError } from '../http/errors.ts';

export type SniffedType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

const startsWith = (bytes: Buffer, signature: number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length && signature.every((byte, i) => bytes[offset + i] === byte);

/** The file type its first bytes say it is, or null for anything not accepted. */
export function sniffType(bytes: Buffer): SniffedType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

export interface ImagePreset {
  /** The picture is scaled down to fit this box; never up. */
  maxWidth: number;
  maxHeight: number;
  /** Cut to exactly the box instead of fitting inside it. */
  crop?: boolean;
  quality: number;
}

export const IMAGE_PRESETS = {
  car: { maxWidth: 1920, maxHeight: 1920, quality: 82 },
  avatar: { maxWidth: 400, maxHeight: 400, crop: true, quality: 82 },
  /** Documents have to stay readable. */
  document: { maxWidth: 2400, maxHeight: 2400, quality: 88 },
} satisfies Record<string, ImagePreset>;

/** A picture claiming more pixels than this is refused before it is decoded. */
const MAX_INPUT_PIXELS = 50_000_000;

/**
 * Decodes a photo and writes it again as WebP, turned the right way up and without
 * its metadata.
 * @throws AppError 400 when the bytes are not a picture that can be decoded.
 */
export async function reencodeImage(bytes: Buffer, preset: ImagePreset): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize({
        width: preset.maxWidth,
        height: preset.maxHeight,
        fit: preset.crop ? 'cover' : 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: preset.quality })
      .toBuffer();
  } catch {
    throw new AppError(400, 'INVALID_IMAGE', 'This file is not an image that can be read.');
  }
}
