/**
 * Files users send in: photos of cars, profile pictures, and the private papers that
 * go with tickets, verification requests and deals.
 *
 * A file is checked by its bytes, cleaned, stored under a key the server makes, and
 * recorded in `uploads` with who sent it and what for. Nothing else in the system
 * refers to a file except through that record, so a request can only ever attach
 * files its own sender uploaded for that purpose.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.ts';
import { uploads, type Upload, type UploadPurpose, type User } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { IMAGE_PRESETS, reencodeImage, sniffType, type ImagePreset } from '../../services/images.ts';
import type { MediaResolver } from '../../services/media.ts';
import type { DocumentReader, DocumentReading } from '../../services/documentReader.ts';
import { fingerprint, openJson, sealJson } from '../../services/encryptedStorage.ts';
import { isStorageKey, type ObjectStorage } from '../../services/storage.ts';

export interface UploadsContext {
  db: Db;
  /** Null when uploads are switched off. */
  storage: ObjectStorage | null;
  /** Where the public files are served from, without a trailing slash. */
  baseUrl: string;
  /** Keys the links to private files. */
  secret: string;
  /** Reads the numbers off identity documents as they arrive; absent when reading is off. */
  reader?: DocumentReader | null;
  /** Seals what the reader found. Needed whenever there is a reader. */
  dataKey?: Buffer;
}

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** A file nothing refers to is deleted after this long. */
export const UNATTACHED_TTL_MS = 24 * 60 * 60 * 1000;
/** How many such files one user may have waiting. */
export const MAX_UNATTACHED_UPLOADS = 40;
/** How long a link to a private file works. */
export const PRIVATE_LINK_TTL_MS = 15 * 60 * 1000;

interface PurposeRule {
  /** Anyone may load the file by its address. */
  public: boolean;
  folder: string;
  preset: ImagePreset;
  /** Whether a PDF is accepted as well as a picture. */
  pdf: boolean;
}

const RULES: Record<UploadPurpose, PurposeRule> = {
  car_image: { public: true, folder: 'public/cars', preset: IMAGE_PRESETS.car, pdf: false },
  avatar: { public: true, folder: 'public/avatars', preset: IMAGE_PRESETS.avatar, pdf: false },
  ticket_attachment: { public: false, folder: 'private/tickets', preset: IMAGE_PRESETS.document, pdf: false },
  verification_document: { public: false, folder: 'private/verification', preset: IMAGE_PRESETS.document, pdf: true },
  deal_document: { public: false, folder: 'private/deals', preset: IMAGE_PRESETS.document, pdf: true },
};

export const isPublicPurpose = (purpose: UploadPurpose): boolean => RULES[purpose].public;

/** A path served by the client app itself: "/demo-cars/1.jpg". */
const APP_PATH = /^\/(?!\/)[A-Za-z0-9/_.-]{1,300}$/;

/**
 * Turns a stored reference into an address a browser can load: the app's own paths as
 * they are, public files under the media address, and nothing else.
 */
export function createMediaResolver(baseUrl: string): MediaResolver {
  return (reference) => {
    if (APP_PATH.test(reference) && !reference.includes('..')) return reference;
    if (reference.startsWith('public/') && isStorageKey(reference)) return `${baseUrl}/${reference}`;
    return null;
  };
}

/**
 * The reverse of the resolver: a form that was filled from our own addresses sends
 * them back, and they are stored as the keys they stand for.
 */
export function toStoredRef(baseUrl: string, value: string): string {
  const prefix = `${baseUrl}/`;
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

export function requireStorage(ctx: UploadsContext): ObjectStorage {
  if (!ctx.storage) {
    throw new AppError(503, 'MEDIA_UNAVAILABLE', 'File uploads are not available right now.');
  }
  return ctx.storage;
}

/**
 * Checks, cleans and stores a file, and records it.
 * @throws AppError 400 for a file of the wrong kind, 413 for one too large, 429 for
 * too many files waiting, 503 when uploads are switched off.
 */
export async function saveUpload(
  ctx: UploadsContext,
  user: User,
  purpose: UploadPurpose,
  bytes: Buffer
): Promise<Upload> {
  const storage = requireStorage(ctx);
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The file is empty.');
  }
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new AppError(413, 'FILE_TOO_LARGE', 'File too large. Maximum size is 8 MB.');
  }
  const rule = RULES[purpose];
  const type = sniffType(bytes);
  if (type === null || (type === 'application/pdf' && !rule.pdf)) {
    throw new AppError(
      400,
      'UNSUPPORTED_FILE_TYPE',
      rule.pdf ? 'Only JPEG, PNG, WebP or PDF files are accepted.' : 'Only JPEG, PNG or WebP images are accepted.'
    );
  }

  const [waiting] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(uploads)
    .where(and(eq(uploads.ownerUserId, user.id), isNull(uploads.attachedAt)));
  if ((waiting?.count ?? 0) >= MAX_UNATTACHED_UPLOADS) {
    throw new AppError(429, 'TOO_MANY_UPLOADS', 'Too many files are waiting to be used. Try again later.');
  }

  const isPdf = type === 'application/pdf';
  const body = isPdf ? bytes : await reencodeImage(bytes, rule.preset);
  const key = `${rule.folder}/${randomUUID()}.${isPdf ? 'pdf' : 'webp'}`;
  const contentType = isPdf ? 'application/pdf' : 'image/webp';

  // The fingerprint is taken before the storage seals the file, so the same paper sent
  // in from two accounts gives the same value.
  const contentHash = purpose === 'verification_document' ? createHash('sha256').update(body).digest('hex') : null;

  // The numbers are read here, on this server, from the picture as it will be kept.
  // Reading never stops an upload: a document that cannot be read is still looked at
  // by an administrator.
  let read: { readingSealed?: string; idFingerprint?: string } = {};
  if (purpose === 'verification_document' && ctx.reader && ctx.dataKey) {
    const reading = await ctx.reader(body, contentType);
    read = {
      readingSealed: sealJson(ctx.dataKey, `reading:${key}`, reading),
      ...(reading.idNumber ? { idFingerprint: fingerprint(ctx.dataKey, 'israeli-id', reading.idNumber) } : {}),
    };
  }

  await storage.put(key, body, contentType);
  try {
    const [row] = await ctx.db
      .insert(uploads)
      .values({ ownerUserId: user.id, purpose, key, contentType, sizeBytes: body.length, contentHash, ...read })
      .returning();
    return row!;
  } catch (error) {
    await storage.delete(key).catch(() => {});
    throw error;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Attaches files to whatever the caller is saving, inside its transaction. Each
 * reference (an upload's id or its key) must be a file this user uploaded for this
 * purpose; anything else is refused, so nobody can attach a file that is not theirs.
 * @returns the uploads, in the order given, without repeats.
 */
export async function claimUploads(
  tx: DbOrTx,
  user: User,
  purpose: UploadPurpose,
  references: readonly string[],
  now: Date = new Date()
): Promise<Upload[]> {
  const wanted = [...new Set(references)];
  if (wanted.length === 0) return [];
  const ids = wanted.filter((reference) => UUID.test(reference));
  const keys = wanted.filter((reference) => !UUID.test(reference));
  const rows = await tx
    .select()
    .from(uploads)
    .where(
      and(
        eq(uploads.purpose, purpose),
        eq(uploads.ownerUserId, user.id),
        sql`(${ids.length ? inArray(uploads.id, ids) : sql`false`} or ${keys.length ? inArray(uploads.key, keys) : sql`false`})`
      )
    );
  const found = wanted.map((reference) => rows.find((row) => row.id === reference || row.key === reference));
  if (found.some((row) => row === undefined)) {
    throw new AppError(400, 'INVALID_UPLOAD', 'One of the files was not found. Upload it again.');
  }
  const claimed = found as Upload[];
  await tx
    .update(uploads)
    .set({ attachedAt: now })
    .where(
      and(
        inArray(
          uploads.id,
          claimed.map((row) => row.id)
        ),
        isNull(uploads.attachedAt)
      )
    );
  return claimed;
}

/** Removes files and their records. Used when what referred to them is gone. */
export async function deleteUploads(ctx: UploadsContext, rows: readonly Pick<Upload, 'id' | 'key'>[]): Promise<void> {
  if (rows.length === 0) return;
  await ctx.db.delete(uploads).where(
    inArray(
      uploads.id,
      rows.map((row) => row.id)
    )
  );
  if (!ctx.storage) return;
  // The record is gone, so nothing can reach the file any more; a failed removal
  // only leaves bytes behind.
  await Promise.all(rows.map((row) => ctx.storage!.delete(row.key).catch(() => {})));
}

/** Deletes files that were uploaded and then never used. */
export async function deleteUnattachedUploads(ctx: UploadsContext, now: Date = new Date()): Promise<number> {
  const stale = await ctx.db
    .select({ id: uploads.id, key: uploads.key })
    .from(uploads)
    .where(and(isNull(uploads.attachedAt), lt(uploads.createdAt, new Date(now.getTime() - UNATTACHED_TTL_MS))))
    .limit(500);
  await deleteUploads(ctx, stale);
  return stale.length;
}

/* ---------- links to private files ---------- */

function sign(secret: string, uploadId: string, expires: number): string {
  return createHmac('sha256', `private-file:${secret}`).update(`${uploadId}.${expires}`).digest('base64url');
}

/**
 * An address at which a private file can be loaded for a short while. It is handed
 * out only inside a response the reader was already allowed to see, and works without
 * a session, the way an `<img>` needs it to.
 */
export function privateFileLink(
  ctx: UploadsContext,
  upload: Pick<Upload, 'id'>,
  now: Date = new Date()
): { url: string; expiresAt: Date } {
  const expires = now.getTime() + PRIVATE_LINK_TTL_MS;
  return {
    url: `${ctx.baseUrl}/file/${upload.id}?exp=${expires}&sig=${sign(ctx.secret, upload.id, expires)}`,
    expiresAt: new Date(expires),
  };
}

export function isValidFileLink(
  ctx: UploadsContext,
  uploadId: string,
  expires: number,
  signature: string,
  now: Date = new Date()
): boolean {
  if (!Number.isSafeInteger(expires) || expires <= now.getTime()) return false;
  const expected = Buffer.from(sign(ctx.secret, uploadId, expires));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** What a response carries for each attached file: `{ id, key, url, expiresAt, contentType }`. */
export async function presentAttachments(ctx: UploadsContext, uploadIds: readonly string[], now: Date = new Date()) {
  if (uploadIds.length === 0) return [];
  const rows = await ctx.db
    .select()
    .from(uploads)
    .where(inArray(uploads.id, [...uploadIds]));
  return uploadIds.flatMap((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return [];
    const link = ctx.storage ? privateFileLink(ctx, row, now) : { url: null, expiresAt: null };
    return [{ id: row.id, key: row.id, url: link.url, expiresAt: link.expiresAt, contentType: row.contentType }];
  });
}

/**
 * What was read off each of these documents, for an administrator deciding a request.
 * Null for a file that was not read (reading off, or stored before it existed).
 */
export async function readingsOf(
  ctx: UploadsContext,
  uploadIds: readonly string[]
): Promise<Map<string, DocumentReading | null>> {
  const found = new Map<string, DocumentReading | null>();
  if (uploadIds.length === 0) return found;
  const rows = await ctx.db
    .select({ id: uploads.id, key: uploads.key, readingSealed: uploads.readingSealed })
    .from(uploads)
    .where(inArray(uploads.id, [...uploadIds]));
  for (const row of rows) {
    found.set(
      row.id,
      row.readingSealed && ctx.dataKey
        ? openJson<DocumentReading>(ctx.dataKey, `reading:${row.key}`, row.readingSealed)
        : null
    );
  }
  return found;
}
