/**
 * Private files, encrypted before they leave this process.
 *
 * The papers people send in (identity documents, trade licences, deal and support
 * attachments) are the most sensitive thing the marketplace holds. Whoever can read
 * the bucket or the disk must not be able to read them, so everything under
 * `private/` is sealed with AES-256-GCM here and only opened again when the API
 * serves it to someone allowed to see it. Public files (car photos, profile
 * pictures) pass through untouched: a CDN serves those straight from storage.
 *
 * A sealed object is: MAGIC, a 12-byte nonce, the 16-byte authentication tag, then
 * the ciphertext. The object's key is bound in as additional data, so a sealed file
 * copied over another one does not open. Files stored before encryption was switched
 * on have no MAGIC and are returned as they are, so nothing already uploaded breaks.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { ObjectStorage, StoredObject } from './storage.ts';

const MAGIC = Buffer.from('MAENC1\n', 'latin1');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + NONCE_BYTES + TAG_BYTES;
/** Everything under this prefix is sealed. */
export const PRIVATE_PREFIX = 'private/';

/** The 32 bytes behind MEDIA_ENCRYPTION_KEY, which is written as 64 hex characters. */
export function parseEncryptionKey(hex: string): Buffer {
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error(
      'MEDIA_ENCRYPTION_KEY must be 64 hex characters (32 bytes); generate one with `openssl rand -hex 32`'
    );
  }
  return Buffer.from(hex, 'hex');
}

export const isSealed = (body: Buffer): boolean =>
  body.length >= HEADER_BYTES && body.subarray(0, MAGIC.length).equals(MAGIC);

/** Seals `body` for the object stored at `objectKey`. */
export function seal(key: Buffer, objectKey: string, body: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(objectKey, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, cipher.getAuthTag(), ciphertext]);
}

/**
 * Opens what `seal` made.
 * @throws when the key is wrong, the bytes were changed, or the file was sealed for a
 * different object key.
 */
export function open(key: Buffer, objectKey: string, sealed: Buffer): Buffer {
  const nonce = sealed.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES);
  const tag = sealed.subarray(MAGIC.length + NONCE_BYTES, HEADER_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(objectKey, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES)), decipher.final()]);
}

/**
 * The key for sealing what is read off documents: the media key when there is one,
 * otherwise one derived from the server's secret, so the readings are never stored in
 * the clear even on a development machine.
 */
export function dataKeyFrom(env: { MEDIA_ENCRYPTION_KEY?: string | undefined; AUTH_SECRET: string }): Buffer {
  return env.MEDIA_ENCRYPTION_KEY
    ? parseEncryptionKey(env.MEDIA_ENCRYPTION_KEY)
    : createHash('sha256').update(`data-key:${env.AUTH_SECRET}`).digest();
}

/** Seals a small record as text for a database column. `label` binds it to its row. */
export function sealJson(key: Buffer, label: string, value: unknown): string {
  return seal(key, label, Buffer.from(JSON.stringify(value), 'utf8')).toString('base64');
}

/** Opens what `sealJson` made; null when it does not open (another key, changed bytes). */
export function openJson<T>(key: Buffer, label: string, sealed: string): T | null {
  try {
    return JSON.parse(open(key, label, Buffer.from(sealed, 'base64')).toString('utf8')) as T;
  } catch {
    return null;
  }
}

/** The same value always gives the same fingerprint, and the value cannot be read back from it. */
export function fingerprint(key: Buffer, kind: string, value: string): string {
  return createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
}

/** Wraps a storage so that private files are sealed on the way in and opened on the way out. */
export function withPrivateEncryption(inner: ObjectStorage, key: Buffer): ObjectStorage {
  if (key.length !== 32) throw new Error('The encryption key must be 32 bytes');
  return {
    kind: inner.kind,
    async put(objectKey, body, contentType) {
      const stored = objectKey.startsWith(PRIVATE_PREFIX) ? seal(key, objectKey, body) : body;
      await inner.put(objectKey, stored, contentType);
    },
    async get(objectKey): Promise<StoredObject | null> {
      const found = await inner.get(objectKey);
      if (!found || !objectKey.startsWith(PRIVATE_PREFIX) || !isSealed(found.body)) return found;
      return { ...found, body: open(key, objectKey, found.body) };
    },
    delete: (objectKey) => inner.delete(objectKey),
  };
}
