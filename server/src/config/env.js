import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '../../.env');
dotenv.config({ path: envPath });
const NODE_ENV = process.env.NODE_ENV || 'development';
const clientUrls = (process.env.CLIENT_URL || '')
  .split(',')
  .map(u => u.trim())
  .filter(Boolean);
/**
 * Asserts that a required environment value is present, throwing a descriptive error if not.
 * @param {string} name - The name of the environment variable (used in the error message).
 * @param {*} value - The value to validate.
 * @returns {*} The provided value when it is truthy.
 */
function required(name, value) {
  if (!value) {
    throw new Error(`Missing required env variable: ${name}`);
  }
  return value;
}

const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY || '';
const EMAIL_FROM_EMAIL = process.env.EMAIL_FROM_EMAIL || '';
const EMAIL_FROM_NAME = process.env.EMAIL_FROM_NAME || '';
const EMAIL_REPLY_TO = process.env.EMAIL_REPLY_TO || '';
const EMAIL_FROM = EMAIL_FROM_NAME && EMAIL_FROM_EMAIL ? `${EMAIL_FROM_NAME} <${EMAIL_FROM_EMAIL}>` : '';

const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const TWILIO_FROM_NUMBER = process.env.TWILIO_FROM_NUMBER || '';

if (NODE_ENV !== 'test') {
  if (SENDGRID_API_KEY) {
    required('EMAIL_FROM_EMAIL', EMAIL_FROM_EMAIL);
    required('EMAIL_FROM_NAME', EMAIL_FROM_NAME);
    required('EMAIL_REPLY_TO', EMAIL_REPLY_TO);
  }

  required('TWILIO_ACCOUNT_SID', TWILIO_ACCOUNT_SID);
  required('TWILIO_AUTH_TOKEN', TWILIO_AUTH_TOKEN);
  required('TWILIO_FROM_NUMBER', TWILIO_FROM_NUMBER);
}

/**
 * Normalizes a MongoDB connection string so it targets the configured database name
 * (MONGO_DB_NAME, default "car_auction"), replacing or appending the database path
 * while preserving any query-string options.
 *
 * The function also validates that the URI is genuinely a MongoDB connection string
 * and rejects non-Mongo schemes such as http/https at startup time, rather than
 * allowing a bad URL to flow into Mongoose and fail later in a less clear place.
 *
 * @param {string} uri - The raw MongoDB connection URI.
 * @returns {string} The URI pointing at the target database, or '' if no URI was given.
 */
export function normalizeMongoUri(uri) {
  if (!uri) return '';

  const targetDb = process.env.MONGO_DB_NAME || 'car_auction';
  const uriStr = String(uri).trim();

  if (!uriStr) return '';

  if (!/^mongodb(?:\+srv)?:\/\//i.test(uriStr)) {
    throw new Error(
      `Invalid MongoDB URI: expected a mongodb:// or mongodb+srv:// connection string, received "${uriStr.slice(0, 72)}${uriStr.length > 72 ? '...' : ''}"`
    );
  }

  let url;
  try {
    url = new URL(uriStr);
  } catch (error) {
    throw new Error(`Invalid MongoDB URI: ${error.message}`);
  }

  if (!url.hostname) {
    throw new Error('Invalid MongoDB URI: missing hostname');
  }

  const pathSegs = url.pathname.split('/').filter(Boolean);
  const existingDb = pathSegs.length > 0 ? pathSegs[0] : '';

  if (existingDb === targetDb) {
    return url.toString();
  }

  url.pathname = `/${targetDb}`;
  return url.toString();
}

const rawMongoUri = required(
  'MONGO_URI',
  process.env.MONGO_URI || process.env.MONGODB_URI || ''
);
const normalizedMongoUri = normalizeMongoUri(rawMongoUri);

/**
 * Parses TRUST_PROXY into the value Express expects for app.set('trust proxy', ...).
 * Unset/false → false (direct connections; X-Forwarded-For is ignored, so a client
 * cannot spoof req.ip). "true" → trust every hop. A number → trust that many hops
 * (use "1" behind a single nginx/Heroku/Render proxy). Anything else is passed
 * through as an Express trust string such as "loopback" or a CIDR list.
 * @param {string|undefined} raw - The raw environment value.
 * @returns {boolean|number|string}
 */
export function parseTrustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value.toLowerCase() === 'false' || value === '0') return false;
  if (value.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

/**
 * Centralized, validated application configuration assembled from environment variables.
 * Groups runtime settings (port, mongoUri, allowed client URLs, JWT secret)
 * along with credentials and options for Auth0, email (SendGrid), SMS (Twilio), and CDN.
 */
export const config = {
  nodeEnv: NODE_ENV,
  isProduction: NODE_ENV === 'production',
  port: process.env.PORT || 5001,
  mongoUri: normalizedMongoUri,
  clientUrls,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  jwtSecret: required('JWT_SECRET', process.env.JWT_SECRET),

  email: {
    enabled: Boolean(SENDGRID_API_KEY),
    sendgridApiKey: SENDGRID_API_KEY.trim(),
    from: EMAIL_FROM,
    fromEmail: EMAIL_FROM_EMAIL,
    fromName: EMAIL_FROM_NAME,
    replyTo: EMAIL_REPLY_TO,
  },
  sms: {
    provider: 'twilio',
    accountSid: TWILIO_ACCOUNT_SID,
    authToken: TWILIO_AUTH_TOKEN,
    fromNumber: TWILIO_FROM_NUMBER,
  },
  cdn: {
    enabled: !!process.env.CDN_PROVIDER,
    provider: process.env.CDN_PROVIDER || '',
    bucket: process.env.CDN_BUCKET || '',
    region: process.env.CDN_REGION || '',
    accessKey: process.env.CDN_ACCESS_KEY || '',
    secretKey: process.env.CDN_SECRET_KEY || '',
    endpoint: process.env.CDN_ENDPOINT || '',
  },
};

export default config;
