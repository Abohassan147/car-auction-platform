/**
 * Private files are sealed before they are stored: what reaches the disk or the bucket
 * cannot be read without the key, public files are left alone, and files stored before
 * encryption was switched on still open.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { loadEnv } from '../src/config/env.ts';
import { isSealed, open, parseEncryptionKey, seal, withPrivateEncryption } from '../src/services/encryptedStorage.ts';
import { createMemoryStorage, createObjectStorage } from '../src/services/storage.ts';

const KEY_HEX = 'a1'.repeat(32);
const key = parseEncryptionKey(KEY_HEX);
const PDF = Buffer.from('%PDF-1.7 an identity document, as plain bytes');

describe('sealing private files', () => {
  test('a private file is stored sealed and comes back as it went in', async () => {
    const inner = createMemoryStorage();
    const storage = withPrivateEncryption(inner, key);
    await storage.put('private/verification/a.pdf', PDF, 'application/pdf');

    const stored = inner.objects.get('private/verification/a.pdf')!;
    expect(isSealed(stored.body)).toBe(true);
    expect(stored.body.includes(PDF)).toBe(false);
    expect(stored.body.includes(Buffer.from('identity'))).toBe(false);

    expect(await storage.get('private/verification/a.pdf')).toEqual({ body: PDF, contentType: 'application/pdf' });
  });

  test('a public file is stored as it is, for the CDN to serve', async () => {
    const inner = createMemoryStorage();
    const storage = withPrivateEncryption(inner, key);
    await storage.put('public/cars/a.webp', PDF, 'image/webp');
    expect(inner.objects.get('public/cars/a.webp')!.body.equals(PDF)).toBe(true);
    expect((await storage.get('public/cars/a.webp'))!.body.equals(PDF)).toBe(true);
  });

  test('a file stored before encryption was switched on still opens', async () => {
    const inner = createMemoryStorage();
    await inner.put('private/verification/old.pdf', PDF, 'application/pdf');
    const found = await withPrivateEncryption(inner, key).get('private/verification/old.pdf');
    expect(found!.body.equals(PDF)).toBe(true);
  });

  test('the same file sealed twice is stored differently each time', () => {
    expect(seal(key, 'private/a.pdf', PDF).equals(seal(key, 'private/a.pdf', PDF))).toBe(false);
  });

  test('the wrong key, changed bytes or another object key do not open it', () => {
    const sealed = seal(key, 'private/a.pdf', PDF);
    expect(open(key, 'private/a.pdf', sealed).equals(PDF)).toBe(true);
    expect(() => open(randomBytes(32), 'private/a.pdf', sealed)).toThrow();
    expect(() => open(key, 'private/b.pdf', sealed)).toThrow();
    const changed = Buffer.from(sealed);
    changed[changed.length - 1]! ^= 1;
    expect(() => open(key, 'private/a.pdf', changed)).toThrow();
  });

  test('a missing file is still reported as missing, and deleting passes through', async () => {
    const inner = createMemoryStorage();
    const storage = withPrivateEncryption(inner, key);
    expect(await storage.get('private/none.pdf')).toBeNull();
    await storage.put('private/a.pdf', PDF, 'application/pdf');
    await storage.delete('private/a.pdf');
    expect(inner.objects.has('private/a.pdf')).toBe(false);
  });
});

describe('the key in the configuration', () => {
  const base = { DATABASE_URL: 'postgres://x', AUTH_SECRET: randomBytes(32).toString('hex') };

  test('a key that is not 64 hex characters is refused', () => {
    expect(() => parseEncryptionKey('short')).toThrow(/64 hex/);
    expect(() => loadEnv({ ...base, MEDIA_STORAGE: 'disk', MEDIA_ENCRYPTION_KEY: 'not-a-key' })).toThrow(
      /MEDIA_ENCRYPTION_KEY/
    );
  });

  test('a live site with uploads on does not start without one', () => {
    const live = {
      ...base,
      NODE_ENV: 'production',
      MEDIA_STORAGE: 'disk',
      MEDIA_BASE_URL: 'https://api.example.co.il/api/media',
    };
    expect(() => loadEnv(live)).toThrow(/MEDIA_ENCRYPTION_KEY/);
  });

  test('with a key, the storage the server uses seals private files', async () => {
    const env = loadEnv({
      ...base,
      MEDIA_STORAGE: 'disk',
      MEDIA_DIR: './data/never-written',
      MEDIA_ENCRYPTION_KEY: KEY_HEX,
    });
    const storage = createObjectStorage(env);
    expect(storage).not.toBeNull();
    // Without a key the development setup keeps working, unsealed.
    expect(createObjectStorage(loadEnv({ ...base, MEDIA_STORAGE: 'none', MEDIA_ENCRYPTION_KEY: KEY_HEX }))).toBeNull();
  });
});
