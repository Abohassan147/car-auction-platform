import createError from 'http-errors';
import { config } from '../config/env.js';
import { createBackoffLimiter, formatRetryDelay } from '../utils/backoffLimiter.js';

const SENDGRID_API = 'https://api.sendgrid.com/v3/mail/send';
const SENDGRID_TIMEOUT_MS = 8_000; // Reduced from 15s to 8s for faster response
const EMAIL_PROVIDER = 'sendgrid';

// Per-(requester, recipient) backoff plus a global cap; see utils/backoffLimiter.js.
// Schedule per recipient within a 24h window: immediately, then after 2, 5 and 10
// minutes, then every 60 minutes.
const emailLimiter = createBackoffLimiter({
  schedule: [0, 2 * 60_000, 5 * 60_000, 10 * 60_000],
  fallbackMs: 60 * 60_000,
  windowMs: 24 * 60 * 60_000,
  globalMax: 10,
  globalWindowMs: 60_000,
  normalize: (email) => String(email).trim().toLowerCase(),
  recipientMessage: (retryAfter) =>
    `Too many emails sent to this address. Please wait ${formatRetryDelay(retryAfter)} before requesting again.`,
  globalMessage: (retryAfter) => `Email service rate limit exceeded. Please wait ${retryAfter} seconds.`,
});

/**
 * Checks the (requester, recipient) email backoff and the global cap, recording the
 * attempt when allowed. Exported for tests.
 * @param {string} email - Recipient address.
 * @param {string} [limitScope] - Requester scope (`ip:...` / `user:...`).
 * @returns {{allowed: boolean, email?: string, key?: string, retryAfter?: number, message?: string}}
 */
export function checkEmailRateLimit(email, limitScope) {
  const result = emailLimiter.check(email, limitScope);
  return result.allowed ? { allowed: true, email: result.recipient, key: result.key } : result;
}

const resetEmailRateLimit = (key) => emailLimiter.reset(key);

/**
 * Parses a "Name <email>" from-string into separate name/email parts, falling back to configured
 * defaults when the input is empty or unparseable.
 * @param {string} raw - The raw from-string.
 * @returns {{name: string, email: string}} The parsed sender name and email.
 */
function parseFrom(raw) {
  const s = String(raw || '').trim();
  const match = s.match(/^(.+?)\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim(), email: match[2].trim() };
  }
  // Fallback to config values
  return { 
    name: config.email?.fromName || 'Market Auctions', 
    email: config.email?.fromEmail || 'no-reply@market-auctions.com' 
  };
}

/**
 * Builds the display "From" header string from configuration, composing name/email defaults if needed.
 * @returns {string} The formatted from header (e.g. "Market Auctions <no-reply@...>").
 */
function getEmailFrom() {
  return config.email?.from || `${config.email?.fromName || 'Market Auctions'} <${config.email?.fromEmail || 'no-reply@market-auctions.com'}>`;
}

/**
 * Logs an email send attempt (provider, from, recipients, SendGrid status and a sanitized body).
 * Never logs the API key or other secrets. Side effect: writes to console.
 * @param {string|string[]} to - Recipient(s) of the email.
 * @param {string|number} status - Attempt status or HTTP status code.
 * @param {Object|string} body - Response body or detail to log (sanitized).
 * @returns {void}
 */
function logSendAttempt(to, status, body) {
  const from = getEmailFrom();
  const safeBody = body && typeof body === 'object'
    ? { errors: body.errors, id: body.id, message: body.message }
    : body;
  console.log('[Email]', {
    EMAIL_PROVIDER,
    EMAIL_FROM: from,
    to: Array.isArray(to) ? to : [to],
    SendGrid: { status, body: safeBody },
  });
}

/**
 * Sends an email via the SendGrid v3 REST API over HTTPS (no SMTP/Nodemailer). Enforces per-recipient
 * and global rate limits, applies a request timeout, logs every attempt (no secrets), and resets the
 * rate limit on failure so the caller can retry. Side effects: external SendGrid API call and console logging.
 * @param {Object} message - The email message.
 * @param {string|string[]} message.to - Recipient address(es).
 * @param {string} [message.subject] - Email subject.
 * @param {string} [message.text] - Plain-text body.
 * @param {string} [message.html] - HTML body.
 * @returns {Promise<{id: string|undefined}>} The SendGrid message id when available.
 * @throws {HttpError} 400/429/500/502/504 on validation, rate-limit, configuration, send, or timeout failures.
 */
export async function sendEmail({ to, subject, text, html, limitScope }) {
  if (!to) throw createError(400, 'Recipient email is required');

  const apiKey = config.email?.sendgridApiKey;
  if (!apiKey) throw createError(500, 'Email service is not configured');

  const from = parseFrom(config.email?.from);
  const toList = Array.isArray(to) ? to : [to];
  const toNorm = toList.map((e) => String(e).trim()).filter(Boolean);
  if (!toNorm.length) throw createError(400, 'Recipient email is required');

  // Check the (requester, recipient) backoff for each recipient; remember the bucket
  // keys so a failed send can be retried immediately.
  const checkedEmails = [];
  for (const email of toNorm) {
    const rateLimitCheck = checkEmailRateLimit(email, limitScope);
    if (!rateLimitCheck.allowed) {
      throw createError(429, rateLimitCheck.message || 'Too many emails sent. Please try again later.');
    }
    checkedEmails.push(rateLimitCheck.key);
  }

  const content = [];
  if (text) content.push({ type: 'text/plain', value: text });
  if (html) content.push({ type: 'text/html', value: html });
  if (!content.length) content.push({ type: 'text/plain', value: subject || '(no content)' });

  const replyToEmail = config.email?.replyTo || 'support@market-auctions.com';
  const body = {
    personalizations: [{ to: toNorm.map((e) => ({ email: e })) }],
    from,
    subject: subject || '(no subject)',
    content,
    reply_to: { email: replyToEmail },
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SENDGRID_TIMEOUT_MS);

  logSendAttempt(toNorm, 'attempt', { subject: body.subject });

  try {
    const startTime = Date.now();
    const res = await fetch(SENDGRID_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Connection': 'keep-alive', // Reuse connections for better performance
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const duration = Date.now() - startTime;

    const data = await res.json().catch(() => ({}));
    logSendAttempt(toNorm, res.status, { ...data, duration: `${duration}ms` });

    if (!res.ok) {
      const errMsg = data?.errors?.[0]?.message || data?.message || `Email send failed (${res.status})`;
      throw createError(res.status >= 500 ? 502 : 400, errMsg);
    }

    console.log(`[Email] Email sent in ${duration}ms:`, toNorm.join(', '));
    return { id: data?.id };
  } catch (err) {
    // If sending failed, reset rate limit so user can retry immediately
    for (const email of checkedEmails) {
      resetEmailRateLimit(email);
    }
    
    if (err.name === 'AbortError') {
      logSendAttempt(toNorm, 'timeout', { message: 'Request timed out' });
      console.error('[Email] SendGrid request timed out');
      throw createError(504, 'Email service request timed out. Please try again.');
    }
    if (err.status) throw err;
    logSendAttempt(toNorm, 'error', { message: err.message });
    console.error('[Email] SendGrid request failed', { message: err.message });
    throw createError(502, 'Failed to send verification email');
  } finally {
    clearTimeout(timeout);
  }
}
