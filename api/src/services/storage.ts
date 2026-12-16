/**
 * Where uploaded files are kept. One small interface with three implementations: a
 * folder on disk (one machine, development), an S3-compatible bucket (production), and
 * memory (tests).
 *
 * Keys are made by the server, never taken from a client, and say what a file is by
 * their extension: `public/cars/<uuid>.webp`, `private/<uuid>.pdf`.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Env } from '../config/env.ts';
import { parseEncryptionKey, withPrivateEncryption } from './encryptedStorage.ts';

export interface StoredObject {
  body: Buffer;
  contentType: string;
}

export interface ObjectStorage {
  readonly kind: 'disk' | 's3' | 'memory';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Null when there is no such object. */
  get(key: string): Promise<StoredObject | null>;
  /** Removing an object that is not there is not an error. */
  delete(key: string): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

/** A key this server could have made. Anything else is never looked up. */
const KEY = /^(?:public|private)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:webp|jpg|png|pdf)$/;

export function isStorageKey(key: string): boolean {
  return key.length <= 200 && KEY.test(key);
}

export function contentTypeOf(key: string): string {
  return CONTENT_TYPES[path.extname(key)] ?? 'application/octet-stream';
}

export function createMemoryStorage(): ObjectStorage & { objects: Map<string, StoredObject> } {
  const objects = new Map<string, StoredObject>();
  return {
    kind: 'memory',
    objects,
    async put(key, body, contentType) {
      objects.set(key, { body, contentType });
    },
    async get(key) {
      return objects.get(key) ?? null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

export function createDiskStorage(directory: string): ObjectStorage {
  const root = path.resolve(directory);
  const fileOf = (key: string): string => {
    if (!isStorageKey(key)) throw new Error(`Not a storage key: ${key}`);
    return path.join(root, ...key.split('/'));
  };
  return {
    kind: 'disk',
    async put(key, body) {
      const file = fileOf(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
    },
    async get(key) {
      if (!isStorageKey(key)) return null;
      try {
        return { body: await readFile(fileOf(key)), contentType: contentTypeOf(key) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async delete(key) {
      if (!isStorageKey(key)) return;
      await rm(fileOf(key), { force: true });
    },
  };
}

export interface S3Options {
  bucket: string;
  region: string;
  /** For S3-compatible services other than AWS. */
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function createS3Storage(options: S3Options): ObjectStorage {
  const client = new S3Client({
    region: options.region,
    endpoint: options.endpoint,
    forcePathStyle: Boolean(options.endpoint),
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
  });
  return {
    kind: 's3',
    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({ Bucket: options.bucket, Key: key, Body: body, ContentType: contentType })
      );
    },
    async get(key) {
      if (!isStorageKey(key)) return null;
      try {
        const found = await client.send(new GetObjectCommand({ Bucket: options.bucket, Key: key }));
        if (!found.Body) return null;
        return {
          body: Buffer.from(await found.Body.transformToByteArray()),
          contentType: found.ContentType ?? contentTypeOf(key),
        };
      } catch (error) {
        const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async delete(key) {
      if (!isStorageKey(key)) return;
      await client.send(new DeleteObjectCommand({ Bucket: options.bucket, Key: key }));
    },
  };
}

/** The storage MEDIA_STORAGE names, or null when uploads are switched off. */
export function createObjectStorage(env: Env): ObjectStorage | null {
  const plain = createPlainStorage(env);
  // With a key, the private files are sealed before they are stored.
  return plain && env.MEDIA_ENCRYPTION_KEY
    ? withPrivateEncryption(plain, parseEncryptionKey(env.MEDIA_ENCRYPTION_KEY))
    : plain;
}

function createPlainStorage(env: Env): ObjectStorage | null {
  if (env.MEDIA_STORAGE === 'disk') return createDiskStorage(env.MEDIA_DIR);
  if (env.MEDIA_STORAGE === 's3') {
    return createS3Storage({
      bucket: env.S3_BUCKET!,
      region: env.S3_REGION!,
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    });
  }
  return null;
}
