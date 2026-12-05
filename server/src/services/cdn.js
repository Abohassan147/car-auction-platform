import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config/env.js';

const DEFAULT_EXPIRY_SECONDS = 900; // 15 minutes
let s3Client;

const REQUIRED_CDN_KEYS = ['bucket', 'region', 'accessKey', 'secretKey', 'provider'];

/**
 * Reports whether the CDN is fully configured (bucket, region, credentials, and provider all set).
 * @returns {boolean} True if the CDN is configured and usable.
 */
export function isCdnConfigured() {
  return REQUIRED_CDN_KEYS.every((key) => Boolean(config.cdn[key]));
}

/**
 * Throws when the CDN is not fully configured, naming the missing keys. Same rule as
 * isCdnConfigured (the two used to check different key sets and could disagree).
 * @throws {Error} When any required CDN configuration key is missing.
 */
function ensureCdnConfig() {
  const missing = REQUIRED_CDN_KEYS.filter((key) => !config.cdn[key]);
  if (missing.length) {
    throw new Error(`Missing CDN configuration: ${missing.join(', ')}`);
  }
}

/**
 * Lazily creates and caches the singleton S3 client using the configured credentials/endpoint.
 * @returns {S3Client} The shared S3 client instance.
 * @throws {Error} When required CDN configuration is missing.
 */
function getClient() {
  if (s3Client) return s3Client;
  ensureCdnConfig();
  const endpoint = config.cdn.endpoint || undefined;
  s3Client = new S3Client({
    region: config.cdn.region,
    endpoint,
    forcePathStyle: Boolean(endpoint),
    credentials: {
      accessKeyId: config.cdn.accessKey,
      secretAccessKey: config.cdn.secretKey,
    },
  });
  return s3Client;
}

/**
 * Uploads a buffer to the configured CDN bucket under the given key. Calls the external S3 API.
 * @param {Object} input - Upload parameters.
 * @param {string} input.key - Object key to store the file under.
 * @param {Buffer} input.buffer - File contents to upload.
 * @param {string} [input.contentType] - MIME type; defaults to application/octet-stream.
 * @returns {Promise<string>} The object key that was uploaded.
 * @throws {Error} When key or buffer is missing.
 */
export async function uploadToCdn({ key, buffer, contentType }) {
  if (!key || !buffer) throw new Error('uploadToCdn requires key and buffer');
  const client = getClient();
  await client.send(
    new PutObjectCommand({
      Bucket: config.cdn.bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType || 'application/octet-stream',
    })
  );
  return key;
}

/**
 * Generates a time-limited pre-signed GET URL for a CDN object. Calls the external S3 presigner.
 * @param {string} key - Object key to sign.
 * @param {number} [expiresInSeconds=DEFAULT_EXPIRY_SECONDS] - Lifetime of the signed URL in seconds.
 * @returns {Promise<{url: string, expiresAt: Date}>} The signed URL and its expiry timestamp.
 * @throws {Error} When key is missing.
 */
export async function generateSignedUrl(key, expiresInSeconds = DEFAULT_EXPIRY_SECONDS) {
  if (!key) throw new Error('generateSignedUrl requires key');
  const client = getClient();
  const url = await getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: config.cdn.bucket,
      Key: key,
    }),
    { expiresIn: expiresInSeconds }
  );
  return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) };
}
