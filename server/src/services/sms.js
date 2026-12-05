import createError from 'http-errors';
import twilio from 'twilio';
import { config } from '../config/env.js';
import { renderSmsTemplate, SMS_MESSAGE_TYPES } from './smsTemplates.js';
import { createBackoffLimiter, formatRetryDelay } from '../utils/backoffLimiter.js';
import { isE164, PHONE_FORMAT_MESSAGE } from '../utils/phone.js';

// Per-(requester, recipient) backoff plus a global cap; see utils/backoffLimiter.js.
// Schedule per number within a 24h window: immediately, then after 2, 5 and 10
// minutes, then every 60 minutes.
const smsLimiter = createBackoffLimiter({
  schedule: [0, 2 * 60_000, 5 * 60_000, 10 * 60_000],
  fallbackMs: 60 * 60_000,
  windowMs: 24 * 60 * 60_000,
  globalMax: 10,
  globalWindowMs: 60_000,
  recipientMessage: (retryAfter) =>
    `Too many SMS sent to this number. Please wait ${formatRetryDelay(retryAfter)} before requesting again.`,
  globalMessage: (retryAfter) => `SMS service rate limit exceeded. Please wait ${retryAfter} seconds.`,
});

/**
 * Checks the (requester, recipient) SMS backoff and the global cap, recording the
 * attempt when allowed. Exported for tests.
 * @param {string} phone - Recipient number.
 * @param {string} [limitScope] - Requester scope (`ip:...` / `user:...`).
 * @returns {{allowed: boolean, phone?: string, key?: string, retryAfter?: number, message?: string}}
 */
export function checkSmsRateLimit(phone, limitScope) {
  const result = smsLimiter.check(phone, limitScope);
  return result.allowed ? { allowed: true, phone: result.recipient, key: result.key } : result;
}

const resetSmsRateLimit = (key) => smsLimiter.reset(key);

let client;

/**
 * Lazily creates and caches the singleton Twilio client from configured credentials.
 * @returns {import('twilio').Twilio} The shared Twilio client instance.
 * @throws {HttpError} 500 when SMS credentials are not configured.
 */
function getClient() {
  if (client) return client;
  const { accountSid, authToken } = config.sms || {};
  if (!accountSid || !authToken) {
    throw createError(500, 'SMS service is not configured');
  }
  client = twilio(accountSid, authToken);
  return client;
}

/**
 * Normalizes the recipient input into a clean array, dropping falsy entries.
 * @param {string|string[]} to - A single recipient or array of recipients.
 * @returns {string[]} The normalized recipient list.
 */
function normalizeRecipients(to) {
  if (!to) return [];
  return Array.isArray(to) ? to.filter(Boolean) : [to];
}

/**
 * Asserts that a phone number is in valid E.164 format.
 * @param {string} number - The phone number to validate.
 * @returns {void}
 * @throws {HttpError} 400 when the number is not valid E.164.
 */
function ensureE164(number) {
  if (!isE164(number)) throw createError(400, PHONE_FORMAT_MESSAGE);
}

/**
 * Sends a templated SMS to one or more recipients via Twilio. Skips non-verification messages for
 * unverified phones, validates E.164 format, applies the strict OTP/verification rate limit,
 * renders the localized template, and resets the rate limit on failure.
 * Side effects: external Twilio API call and console logging.
 * @param {Object} input - Send parameters.
 * @param {string|string[]} input.to - Recipient phone number(s).
 * @param {string} input.type - Message type (see SMS_MESSAGE_TYPES).
 * @param {string} input.language - Preferred language for the template.
 * @param {Object} input.params - Template interpolation parameters.
 * @param {boolean} input.isVerified - Whether the recipient's phone is verified.
 * @returns {Promise<{ok: true}|{skipped: true}>} Result indicating sent or skipped.
 * @throws {HttpError} 400/429/500/502 on validation, rate-limit, configuration, or send failures.
 */
export async function sendSms({ to, type, language, params, isVerified, limitScope }) {
  if (type !== SMS_MESSAGE_TYPES.PHONE_VERIFY && !isVerified) {
    return { skipped: true };
  }

  const recipients = normalizeRecipients(to);
  if (!recipients.length) throw createError(400, 'Recipient phone number is required');
  recipients.forEach(ensureE164);

  // Strict (requester, recipient) backoff for verification/OTP messages (the only SMS
  // types in the system); the bucket keys are kept so a failed send can retry at once.
  const checkedPhones = [];
  for (const phone of recipients) {
    const rateLimitCheck = checkSmsRateLimit(phone, limitScope);
    if (!rateLimitCheck.allowed) {
      throw createError(429, rateLimitCheck.message || 'Too many SMS sent. Please try again later.');
    }
    checkedPhones.push(rateLimitCheck.key);
  }

  const from = config.sms?.fromNumber;
  if (!from) throw createError(500, 'SMS sender number is not configured');

  const body = renderSmsTemplate({ type, language, params });
  const tx = getClient();
  try {
    await Promise.all(
      recipients.map((recipient) =>
        tx.messages.create({
          from,
          to: recipient,
          body,
        })
      )
    );
    return { ok: true };
  } catch (err) {
    // If sending failed, reset rate limit so user can retry immediately
    for (const phone of checkedPhones) {
      resetSmsRateLimit(phone);
    }

    console.error('Failed to send SMS', { message: err.message, code: err.code, type });
    throw createError(502, 'Failed to send SMS');
  }
}
