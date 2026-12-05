/**
 * Seed/refresh script for one user account per role (user, admin) plus a pool of
 * demo bidder accounts. Values come from SEED_* environment variables (falling
 * back to safe non-production defaults) and accounts are upserted as verified and
 * active. Refuses to run in production.
 *
 * Usage:
 *   node server/src/scripts/seedUsers.js
 *
 * Optional:
 *   SEED_DEMO_COUNT=13          how many demo bidder accounts to create (0 disables)
 *   SEED_DEMO_PASSWORD=...      shared password for every demo account
 */
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { connectDb } from '../config/db.js';
import User from '../models/User.js';
import { PHONE_REGEX } from '../utils/phone.js';
import { BCRYPT_ROUNDS } from '../constants/security.js';

const ROLE_SEEDS = [
  {
    role: 'user',
    nameKey: 'SEED_USER_NAME',
    emailKey: 'SEED_USER_EMAIL',
    passwordKey: 'SEED_USER_PASSWORD',
    phoneKey: 'SEED_USER_PHONE',
  },
  {
    role: 'admin',
    nameKey: 'SEED_ADMIN_NAME',
    emailKey: 'SEED_ADMIN_EMAIL',
    passwordKey: 'SEED_ADMIN_PASSWORD',
    phoneKey: 'SEED_ADMIN_PHONE',
  },
];

const DEFAULT_SEEDS = {
  user: { name: 'Seed User', email: 'seed.user@example.com', password: 'SeedUser123!' },
  admin: { name: 'Seed Admin', email: 'seed.admin@example.com', password: 'SeedAdmin123!' },
};

const DEFAULT_PHONE_BASE = 15555550000;

/**
 * Demo bidder accounts. The two role seeds above are the fixed login accounts;
 * these are the crowd that makes seeded auctions look like real competition
 * (resetData.js needs more than two distinct users, otherwise the same person
 * ends up both selling and bidding on an auction).
 *
 * All demo accounts share one known password on purpose: they exist so the
 * project can be demonstrated live from several browsers at once.
 */
const DEFAULT_DEMO_COUNT = 13;
const DEFAULT_DEMO_PASSWORD = 'Demo1234!';
// Kept clear of DEFAULT_PHONE_BASE so demo numbers never collide with role seeds.
const DEMO_PHONE_BASE = 15555551000;

const DEMO_NAMES = [
  'Lina Haddad',
  'Omar Nasser',
  'Rana Khoury',
  'Sami Barakat',
  'Dana Mansour',
  'Tarek Odeh',
  'Maya Sabbagh',
  'Karim Halabi',
  'Nour Darwish',
  'Fadi Zayed',
  'Hala Rashid',
  'Ziad Antoun',
  'Salma Fares',
];

/**
 * Reads a required, non-empty environment variable (trimmed).
 * @param {string} key - The environment variable name.
 * @returns {string} The trimmed value.
 * @throws {Error} When the variable is missing or empty.
 */
function readRequiredEnv(key) {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required env variable: ${key}`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Missing required env variable: ${key}`);
  }
  return trimmed;
}

/**
 * Reads a seed environment variable, falling back to a default when unset (with a
 * warning) and throwing only when neither is available.
 * @param {string} key - The environment variable name.
 * @param {string} [fallback] - Default value used when the variable is unset.
 * @returns {string} The resolved seed value.
 * @throws {Error} When the variable is missing and no fallback is provided.
 */
function readSeedValue(key, fallback) {
  const value = process.env[key];
  if (value && value.trim()) return value.trim();
  if (fallback) {
    console.warn(`Seed value missing for ${key}; using default.`);
    return fallback;
  }
  throw new Error(`Missing required env variable: ${key}`);
}

/**
 * Reads an optional environment variable, returning a trimmed string or '' if unset.
 * @param {string} key - The environment variable name.
 * @returns {string} The trimmed value or an empty string.
 */
function readOptionalEnv(key) {
  const value = process.env[key];
  if (!value) return '';
  return String(value).trim();
}

/**
 * Normalizes an email to a trimmed, lowercased string.
 * @param {string} value - The raw email.
 * @returns {string} The normalized email.
 */
function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

/**
 * Validates and normalizes a phone number to E.164 format.
 * @param {string} value - The raw phone number.
 * @returns {string} The validated phone number.
 * @throws {Error} When the value is not valid E.164.
 */
function normalizePhone(value) {
  const phone = String(value || '').trim();
  if (!PHONE_REGEX.test(phone)) {
    throw new Error(`Invalid phone number format: ${phone}. Use E.164 format (e.g. +15551234567).`);
  }
  return phone;
}

/**
 * Generates a deterministic fallback E.164 phone number for a seed index.
 * @param {number} index - The seed account index.
 * @returns {string} A generated phone number.
 */
function fallbackPhone(index) {
  return `+${DEFAULT_PHONE_BASE + index + 1}`;
}

/**
 * Reads a positive-integer environment variable, falling back when unset or unparsable.
 * @param {string} key - The environment variable name.
 * @param {number} fallback - Value used when the variable is unset or invalid.
 * @returns {number} The resolved count (never negative).
 */
function readCountEnv(key, fallback) {
  const raw = readOptionalEnv(key);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.warn(`Invalid ${key}="${raw}"; using ${fallback}.`);
    return fallback;
  }
  return parsed;
}

/**
 * Builds the demo bidder account definitions: numbered emails, rotating display
 * names, and deterministic phone numbers, all sharing one password.
 * @param {number} count - How many demo accounts to define.
 * @param {string} password - The shared plaintext password.
 * @returns {Array<{ role: string, name: string, email: string, password: string, phone: string }>}
 */
function buildDemoSeeds(count, password) {
  return Array.from({ length: count }, (_, index) => ({
    role: 'user',
    name: DEMO_NAMES[index % DEMO_NAMES.length],
    email: `demo${String(index + 1).padStart(2, '0')}@example.com`,
    password,
    phone: `+${DEMO_PHONE_BASE + index + 1}`,
  }));
}

/**
 * Guards against destructive runs by throwing if the MongoDB URI is missing or points
 * at a non-local database without an explicit opt-in.
 * @returns {Promise<void>}
 * @throws {Error} When MONGO_URI is missing or the database is remote.
 */
async function ensureSafeEnv() {
  if (!config.mongoUri) {
    throw new Error('MONGO_URI is not configured.');
  }
  // This script wipes users: a dev shell can still point MONGO_URI at a remote
  // cluster, so destructive runs against a non-local database need an opt-in.
  const isLocal = /localhost|127\.0\.0\.1/i.test(config.mongoUri);
  if (!isLocal && process.env.ALLOW_REMOTE_RESET !== 'true') {
    throw new Error(
      'Refusing to seed users on a non-local MongoDB. Set ALLOW_REMOTE_RESET=true only if you are certain this is not a production database.'
    );
  }
}

/**
 * Creates or updates a user by email, hashing the password and marking the account as
 * active and fully verified while clearing any pending verification/change state.
 * @param {{ name: string, email: string, password: string, role: string, phone: string, passwordHash?: string }} seed
 *   Pass passwordHash to reuse an already-computed hash (the demo accounts all share
 *   one password, so hashing once instead of per account keeps the script fast).
 * @returns {Promise<object>} The upserted user (selected _id, email, role).
 */
async function upsertUser({ name, email, password, role, phone, passwordHash: precomputedHash }) {
  const normalizedEmail = normalizeEmail(email);
  const passwordHash = precomputedHash || (await bcrypt.hash(password, BCRYPT_ROUNDS));
  const update = {
    name,
    email: normalizedEmail,
    phone,
    role,
    status: 'ACTIVE',
    provider: 'local',
    passwordHash,
    isEmailVerified: true,
    isPhoneVerified: true,
    statusReason: undefined,
  };

  return User.findOneAndUpdate(
    { email: normalizedEmail },
    { $set: update, $unset: { emailChange: '', passwordChange: '', emailVerification: '', phoneVerification: '', phoneLogin: '' } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).select('_id email role');
}

/**
 * Entry point: validates the environment, connects to the database, resolves the seed
 * definitions, enforces unique emails/phones, upserts each user, then disconnects.
 * @returns {Promise<void>}
 */
async function main() {
  await ensureSafeEnv();
  await connectDb();

  const seeds = ROLE_SEEDS.map(({ role, nameKey, emailKey, passwordKey, phoneKey }, index) => {
    const defaults = DEFAULT_SEEDS[role] || {};
    const explicitPhone = readOptionalEnv(phoneKey);
    const phone = explicitPhone ? normalizePhone(explicitPhone) : fallbackPhone(index);
    return {
      role,
      name: readSeedValue(nameKey, defaults.name),
      email: readSeedValue(emailKey, defaults.email),
      password: readSeedValue(passwordKey, defaults.password),
      phone,
    };
  });

  const demoCount = readCountEnv('SEED_DEMO_COUNT', DEFAULT_DEMO_COUNT);
  const demoPassword = readOptionalEnv('SEED_DEMO_PASSWORD') || DEFAULT_DEMO_PASSWORD;
  const demoSeeds = buildDemoSeeds(demoCount, demoPassword);

  // Uniqueness is checked across role and demo accounts together, so overriding a
  // SEED_* email/phone onto a demo slot fails loudly instead of silently merging.
  const allSeeds = [...seeds, ...demoSeeds];

  const emails = allSeeds.map((seed) => normalizeEmail(seed.email));
  const uniqueEmails = new Set(emails);
  if (uniqueEmails.size !== emails.length) {
    throw new Error('Seed account emails must be unique.');
  }
  const phones = allSeeds.map((seed) => seed.phone);
  const uniquePhones = new Set(phones);
  if (uniquePhones.size !== phones.length) {
    throw new Error('Seed account phone numbers must be unique.');
  }

  const results = [];
  for (const seed of seeds) {
    results.push(await upsertUser(seed));
  }

  console.log('Users ensured:', results.map((u) => ({ email: u.email, role: u.role })));

  if (demoSeeds.length) {
    const demoHash = await bcrypt.hash(demoPassword, BCRYPT_ROUNDS);
    for (const seed of demoSeeds) {
      await upsertUser({ ...seed, passwordHash: demoHash });
    }
    console.log(
      `Demo accounts ensured: ${demoSeeds.length} (${demoSeeds[0].email} … ${demoSeeds[demoSeeds.length - 1].email}), password "${demoPassword}"`
    );
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('User reset failed:', err);
  mongoose.disconnect();
  process.exit(1);
});
