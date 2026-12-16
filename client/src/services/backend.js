import axios from 'axios';
import { clearCache, fetchWithCache, invalidateCache, setCache } from './requestCache';

const envBase = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
// Ensure API base ends with /api
let apiBase = envBase || 'http://localhost:5002/api';
if (apiBase && !apiBase.endsWith('/api')) {
  apiBase = `${apiBase}/api`;
}
if (!envBase) {
  // eslint-disable-next-line no-console
  console.warn('VITE_API_URL is not set. Defaulting to http://localhost:5002/api');
} else {
  // eslint-disable-next-line no-console
  console.log(`API Base URL: ${apiBase}`);
}

// The session lives in an httpOnly cookie: the browser sends it by itself and this
// code never sees it.
let sessionUserId = null;
let unauthorizedHandler = null;

/**
 * Tells this module who is signed in (or null). Used to keep one user's cached
 * responses away from the next user of the same browser, and to know that a 401
 * means the session ended.
 * @param {string|null} userId
 * @returns {void}
 */
export function setSessionUser(userId) {
  sessionUserId = userId || null;
}

/** What tells one signed-in session from another, or null when signed out. */
const sessionKey = () => sessionUserId;

/**
 * A random id kept in this browser and sent with every request that changes
 * something (signing in, bidding). The server records it, so that several accounts
 * used from one device can be noticed.
 * @returns {string|null}
 */
function deviceId() {
  try {
    let id = localStorage.getItem('ma_device_id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('ma_device_id', id);
    }
    return id;
  } catch {
    return null;
  }
}

/**
 * Registers the callback invoked when a request made while signed in comes back
 * 401: the server no longer accepts the session (expired or revoked), so the
 * AuthProvider clears it instead of leaving the UI "logged in" while every call fails.
 * Anonymous 401s (wrong login password) never trigger it.
 * @param {(() => void)|null} handler
 * @returns {void}
 */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

const TTL = {
  policy: 10 * 60 * 1000,
  categories: 10 * 60 * 1000,
  me: 60 * 1000,
  watchlist: 15 * 1000,
  auctions: 5 * 1000,
  auctionDetail: 5 * 1000,
};

const client = axios.create({
  baseURL: apiBase,
  // Send and accept the session cookie on cross-origin calls to the API.
  withCredentials: true,
  // Accept 2xx/3xx so polling endpoints don't surface 304 as errors
  validateStatus: (status) => status >= 200 && status < 400,
});

client.interceptors.request.use((config) => {
  // Not on plain reads: a custom header would make the browser ask permission
  // (a preflight) before each of them when the API is on another origin.
  if ((config.method || 'get').toLowerCase() !== 'get') {
    const device = deviceId();
    if (device) config.headers['X-Device-Id'] = device;
  }
  // Remember which session the request went out under.
  config.sentAs = sessionKey();
  return config;
});

client.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const sentAs = error?.config?.sentAs;
    // Only a 401 on a signed-in request means the session is dead. The session must
    // still be the one the request went out under: a request fired just before a
    // logout or re-login must not clear the session that replaced it.
    if (status === 401 && sentAs && sentAs === sessionKey() && unauthorizedHandler) {
      unauthorizedHandler();
    }
    return Promise.reject(error);
  }
);

/**
 * Performs a GET request and returns the response body.
 * @param {string} path - The API path.
 * @param {object} [params] - Optional query parameters.
 * @returns {Promise<*>} The response data.
 */
async function get(path, params) {
  const res = await client.get(path, { params });
  return res.data;
}
/**
 * Performs a POST request and returns the response body.
 * @param {string} path - The API path.
 * @param {object} [body] - Optional request body.
 * @param {object} [config] - Optional axios config (extra headers).
 * @returns {Promise<*>} The response data.
 */
async function post(path, body, config) {
  const res = await client.post(path, body, config);
  return res.data;
}
/**
 * Performs a PUT request and returns the response body.
 * @param {string} path - The API path.
 * @param {object} [body] - Optional request body.
 * @returns {Promise<*>} The response data.
 */
async function put(path, body) {
  const res = await client.put(path, body);
  return res.data;
}
/**
 * Performs a DELETE request and returns the response body.
 * @param {string} path - The API path.
 * @returns {Promise<*>} The response data.
 */
async function del(path) {
  const res = await client.delete(path);
  return res.data;
}

/**
 * Serializes query parameters into a stable, sorted, URL-encoded string, omitting
 * empty values and joining array values with commas. The deterministic ordering
 * makes the result suitable for use in cache keys.
 * @param {object} params - The parameters to serialize.
 * @returns {string} The encoded query string without a leading "?".
 */
function serializeParams(params) {
  if (!params) return '';
  const entries = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : String(value)]);
  if (!entries.length) return '';
  entries.sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
}

/**
 * Builds a cache key from a scope, path, and params. When userScoped is true the
 * key is namespaced by the current session (or 'anon') so cached data is not
 * shared across users.
 * @param {string} scope - A logical scope label for the cache entry.
 * @param {string} path - The API path.
 * @param {object} params - Query parameters included in the key.
 * @param {{userScoped?: boolean}} [options] - Whether to namespace by user.
 * @returns {string} The composed cache key.
 */
function buildKey(scope, path, params, { userScoped = false } = {}) {
  const qs = serializeParams(params);
  const scopeKey = userScoped ? sessionKey() || 'anon' : 'public';
  return `${scope}:${scopeKey}:${path}${qs ? `?${qs}` : ''}`;
}

/**
 * Performs a cached GET request, deduping concurrent calls and honoring the given
 * ttl and scoping options.
 * @param {string} path - The API path.
 * @param {object} params - Query parameters.
 * @param {{ttlMs?: number, scope?: string, userScoped?: boolean, force?: boolean}} [options] - Cache options.
 * @returns {Promise<*>} The cached or freshly fetched response data.
 */
function getCached(path, params, { ttlMs, scope, userScoped, force = false } = {}) {
  const key = buildKey(scope || 'get', path, params, { userScoped });
  return fetchWithCache(key, ttlMs ?? 0, () => get(path, params), { force });
}

/**
 * Invalidates all cached entries whose keys start with the given prefix.
 * @param {string} prefix - The cache key prefix to invalidate.
 * @returns {void}
 */
function invalidateByPrefix(prefix) {
  invalidateCache(prefix);
}

/**
 * Clears the entire request cache, typically called when the auth session changes.
 * @returns {void}
 */
export function resetApiCache() {
  clearCache();
}

/**
 * Seeds the /auth/me cache with a known user to avoid an immediate refetch after
 * login or refresh. No-op when nobody is signed in.
 * @param {object} user - The authenticated user to cache.
 * @returns {void}
 */
export function primeAuthCache(user) {
  if (!sessionKey()) return;
  const key = buildKey('me', '/auth/me', null, { userScoped: true });
  setCache(key, { user }, TTL.me);
}

/** Which kind of file each upload folder name of the forms stands for. */
const PURPOSE_BY_PREFIX = { 'car-images': 'car_image', 'ticket-attachments': 'ticket_attachment' };

/**
 * Turns a picked file, or the data URL a preview was read into, into the bytes to send.
 * @param {Blob|string} file
 * @returns {Blob}
 */
function toBlob(file) {
  if (typeof file !== 'string') return file;
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(file);
  if (!match) throw new Error('Unreadable file');
  const binary = match[2] ? atob(match[3]) : decodeURIComponent(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: match[1] || 'application/octet-stream' });
}

/**
 * Sends a file as the body of a request. The server decides what the file is from its
 * bytes; the type sent here only has to be one it reads as a file.
 * @param {'post'|'put'} method
 * @param {string} path
 * @param {Blob|string} file
 * @param {object} [params]
 * @returns {Promise<*>}
 */
async function sendFile(method, path, file, params) {
  const blob = toBlob(file);
  const known = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(blob.type);
  const res = await client.request({
    method,
    url: path,
    data: blob,
    params,
    headers: { 'Content-Type': known ? blob.type : 'application/octet-stream' },
  });
  return res.data;
}

/**
 * Headers sent with a bid or a purchase.
 * @param {string} idempotencyKey
 * @returns {object}
 */
function bidHeaders(idempotencyKey) {
  return { 'Idempotency-Key': idempotencyKey };
}

export const backend = {
  // auth
  /** Everything the site holds about the signed-in user (GET /me/export). */
  exportMyData: () => get('/me/export'),
  /** Closes the signed-in user's own account (POST /me/account/close). */
  closeMyAccount: (password) => post('/me/account/close', { password }),
  /** Accepts the terms of use in force (POST /auth/terms/accept). */
  acceptTerms: () => post('/auth/terms/accept', {}),
  /** Registers a new user account (POST /auth/register). */
  register: (body) => post('/auth/register', body),
  /** Authenticates a user with email and password (POST /auth/login). */
  login: (body) => post('/auth/login', body),
  /** Requests a one-time login code to be sent to a phone number (POST /auth/phone/request). */
  requestPhoneLogin: (body) => post('/auth/phone/request', body),
  /** Verifies a phone login code and signs the user in (POST /auth/phone/verify). */
  verifyPhoneLogin: (body) => post('/auth/phone/verify', body),
  /** Confirms an email address using a verification code (POST /auth/verify-email). */
  verifyEmail: (body) => post('/auth/verify-email', body),
  /** Resends the email verification code (POST /auth/resend-verification). */
  resendVerification: (body) => post('/auth/resend-verification', body),
  /** Confirms a phone number using a verification code (POST /auth/verify-phone). */
  verifyPhone: (body) => post('/auth/verify-phone', body),
  /** Resends the phone verification code (POST /auth/resend-phone-verification). */
  resendPhoneVerification: (body) => post('/auth/resend-phone-verification', body),
  /** Starts the password reset flow by emailing a reset link/code (POST /auth/password/forgot). */
  requestPasswordReset: (body) => post('/auth/password/forgot', body),
  /** Completes a password reset using the provided token and new password (POST /auth/password/reset). */
  resetPassword: (body) => post('/auth/password/reset', body),
  /**
   * The second step of a sign-in for an account with two-step sign-in on: the
   * `challenge` the first step answered with, and a code from the authenticator app
   * or a recovery code (POST /auth/2fa/verify). Answers { user } and starts the session.
   */
  verifyTwoFactor: (body) => post('/auth/2fa/verify', body),
  /** Whether two-step sign-in is on, required, and how many recovery codes are left (GET /account/2fa). */
  twoFactorStatus: () => get('/account/2fa'),
  /** Starts the setup: answers { secret, otpauthUrl } for the authenticator app (POST /account/2fa/setup). */
  twoFactorSetup: (currentPassword) => post('/account/2fa/setup', { currentPassword }),
  /** Turns it on with a code from the app; answers { recoveryCodes }, shown once (POST /account/2fa/enable). */
  twoFactorEnable: (code) => post('/account/2fa/enable', { code }),
  /** Turns it off; needs the password and a code (POST /account/2fa/disable). */
  twoFactorDisable: (body) => post('/account/2fa/disable', body),
  /** Ends this session on the server (POST /auth/logout). */
  logout: () => post('/auth/logout', {}),
  /** Ends every session of this account, on every device (POST /auth/logout-all). */
  logoutAll: () => post('/auth/logout-all', {}),
  /** Fetches the currently authenticated user, cached per session (GET /auth/me). */
  me: () => getCached('/auth/me', null, { ttlMs: TTL.me, scope: 'me', userScoped: true }),

    /** The policy numbers the client shows as hints, cached (GET /policy). */
  policy: () => getCached('/policy', null, { ttlMs: TTL.policy, scope: 'policy' }),
  /** Retrieves the list of auction categories, cached (GET /categories). */
  categories: () => getCached('/categories', null, { ttlMs: TTL.categories, scope: 'categories' }),
  /** Creates a new car record (POST /cars). */
  createCar: (payload) => post('/cars', payload),
  /** Updates an existing car (PUT /cars/:id). */
  updateCar: (id, payload) => put(`/cars/${id}`, payload),
  /** Deletes a car by id (DELETE /cars/:id). */
  deleteCar: (id) => client.delete(`/cars/${id}`).then((r) => r.data),

  /** Verifies a license plate number (POST /integration/plate/verify). */
  verifyPlate: (plateNumber) => post('/integration/plate/verify', { plateNumber }),

  /**
   * Lists auctions matching the given filter params, cached briefly (GET /auctions).
   * Pass { force: true } from pollers: the poll interval equals the cache TTL, so an
   * un-forced tick would just read back the previous tick's cached response.
   */
  auctions: (params, { force = false } = {}) =>
    getCached('/auctions', params, { ttlMs: TTL.auctions, scope: 'auctions', force }),
  /**
   * Fetches a single auction's details by id, cached briefly (GET /auctions/:id).
   * User-scoped: the response carries isOwn/winnerDisplayName/bidderName for the
   * requester, so it must never be served to another session from the cache.
   */
  auction: (id, { force = false } = {}) =>
    getCached(`/auctions/${id}`, null, { ttlMs: TTL.auctionDetail, scope: 'auction', userScoped: true, force }),
  /** Creates a new auction and invalidates the cached auctions list (POST /auctions). */
  createAuction: async (payload) => {
    const res = await post('/auctions', payload);
    invalidateByPrefix('auctions:');
    return res;
  },
  /** Deletes an auction and invalidates affected caches (DELETE /auctions/:id). */
  deleteAuction: async (id) => {
    const res = await client.delete(`/auctions/${id}`).then((r) => r.data);
    invalidateByPrefix('auction:');
    invalidateByPrefix('auctions:');
    return res;
  },
  /** Cancels an auction owned by the user and invalidates affected caches (POST /auctions/:id/cancel). */
  cancelAuction: async (id) => {
    const res = await post(`/auctions/${id}/cancel`, {});
    invalidateByPrefix('auction:');
    invalidateByPrefix('auctions:');
    return res;
  },
  /** Cancels an auction as an admin and invalidates affected caches (POST /admin/auctions/:id/cancel). */
  adminCancelAuction: async (id) => {
    const res = await post(`/admin/auctions/${id}/cancel`, {});
    invalidateByPrefix('auction:');
    invalidateByPrefix('auctions:');
    return res;
  },

  /**
   * Places a bid and invalidates affected auction caches (POST /bids).
   * `maxAmount` is the most the bidder will pay: the server keeps bidding for them up
   * to it. Pass it alone to bid the minimum now, or alone as the current leader to
   * change the ceiling without bidding.
   * The key makes a retry of the same click harmless: the server answers with the bid
   * it already placed.
   * The server refuses an amount far above the current price (code
   * LARGE_BID_UNCONFIRMED) until it is sent again with `confirmLarge`, after the bidder
   * has been asked whether they mean it.
   */
  bid: async (auctionId, amount, { maxAmount, confirmLarge = false, idempotencyKey = crypto.randomUUID() } = {}) => {
    const body = { auctionId };
    if (amount !== undefined && amount !== null) body.amount = amount;
    if (maxAmount !== undefined && maxAmount !== null) body.maxAmount = maxAmount;
    if (confirmLarge) body.confirmLarge = true;
    const res = await post('/bids', body, { headers: bidHeaders(idempotencyKey) });
    invalidateByPrefix('auctions:');
    invalidateByPrefix('auction:');
    return res;
  },
  /** Buys the car outright at the auction's buy-now price (POST /auctions/:id/buy-now). */
  buyNow: async (auctionId, { idempotencyKey = crypto.randomUUID() } = {}) => {
    const res = await post(`/auctions/${auctionId}/buy-now`, {}, { headers: bidHeaders(idempotencyKey) });
    invalidateByPrefix('auctions:');
    invalidateByPrefix('auction:');
    return res;
  },
  /** Fetches messages as { items }, user-scoped and uncached for freshness (GET /messages). */
  messages: (params) => getCached('/messages', params, { ttlMs: 0, scope: 'messages', userScoped: true }),
  /** Fetches the user's message threads as { items }, user-scoped and uncached (GET /messages/threads). */
  messageThreads: (params) => getCached('/messages/threads', params, { ttlMs: 0, scope: 'messageThreads', userScoped: true }),
  /** Retrieves contact information for messaging (GET /messages/contact). */
  messageContact: (params) => get('/messages/contact', params),
  /** Sends a message (POST /messages). */
  sendMessage: (body) => post('/messages', body),

  /** Fetches the current user's watchlist, cached and user-scoped (GET /me/watchlist). */
  myWatchlist: () => getCached('/me/watchlist', { limit: 50 }, { ttlMs: TTL.watchlist, scope: 'watchlist', userScoped: true }),
  /** Lists the auctions the current user bid on, with their standing (GET /me/bids). */
  myBids: (params) => get('/me/bids', params),
  /** Lists the auctions the current user won (GET /me/purchases). */
  myPurchases: (params) => get('/me/purchases', params),
  /** Lists the auctions the current user sells (GET /me/sales). */
  mySales: (params) => get('/me/sales', params),
  /** Fetches the notification feed and its unread count (GET /me/notifications). */
  myNotifications: () => get('/me/notifications'),
  /** Marks every notification as read (POST /me/notifications/seen). */
  markNotificationsSeen: () => post('/me/notifications/seen', {}),
  /** Opens a new support ticket (POST /tickets). */
  openTicket: (payload) => post('/tickets', payload),
  /** Reports that a deal was not completed for an auction (POST /auctions/:auctionId/reports/no-completion). */
  reportNoCompletion: (auctionId, payload) => post(`/auctions/${auctionId}/reports/no-completion`, payload),
  /** Lists the current user's support tickets (GET /tickets/me). */
  myTickets: () => get('/tickets/me'),
  /** Fetches a single ticket by id (GET /tickets/:id). */
  ticket: (id) => get(`/tickets/${id}`),
  /** Adds a reply to a ticket (POST /tickets/:id/reply). */
  replyToTicket: (id, payload) => post(`/tickets/${id}/reply`, payload),
  /** Adds an auction to the user's watchlist and invalidates the watchlist cache (POST /me/watchlist/:auctionId). */
  addToWatchlist: async (auctionId) => {
    const res = await post(`/me/watchlist/${auctionId}`);
    invalidateByPrefix('watchlist:');
    return res;
  },
  /** Removes an auction from the user's watchlist and invalidates the watchlist cache (DELETE /me/watchlist/:auctionId). */
  removeFromWatchlist: async (auctionId) => {
    const res = await del(`/me/watchlist/${auctionId}`);
    invalidateByPrefix('watchlist:');
    return res;
  },
  // money and deals (new server only)
  /** Everything the payments page shows: cards, fees, receipts, the fee schedule (GET /payments). */
  payments: () => get('/payments'),
  /**
   * The stand-in provider's card page: turns a TEST card into a one-time token
   * (POST /payments/sandbox/tokenize). With a real provider the card goes to the
   * provider's own page and never to this API.
   */
  tokenizeTestCard: (card) => post('/payments/sandbox/tokenize', card),
  /** Puts the card behind a one-time token on file (POST /payments/methods). */
  addPaymentMethod: (setupToken) => post('/payments/methods', { setupToken }),
  /** Makes a card the one deposits and fees go to (POST /payments/methods/:id/default). */
  setDefaultPaymentMethod: (id) => post(`/payments/methods/${id}/default`, {}),
  /** Takes a card off file (DELETE /payments/methods/:id). */
  removePaymentMethod: (id) => del(`/payments/methods/${id}`),
  /** Tries an unpaid fee again (POST /payments/fees/:id/pay). */
  payFee: (id) => post(`/payments/fees/${id}/pay`, {}),
  /** Blocks the bidding deposit for one auction on the user's card (POST /auctions/:id/deposit). */
  placeDeposit: async (auctionId) => {
    const res = await post(`/auctions/${auctionId}/deposit`, {});
    invalidateByPrefix('auction:');
    return res;
  },
  /** Pays to show a listing ahead of the others (POST /auctions/:id/feature). */
  featureAuction: async (auctionId) => {
    const res = await post(`/auctions/${auctionId}/feature`, {});
    invalidateByPrefix('auctions:');
    invalidateByPrefix('auction:');
    return res;
  },
  /** The user's deals as buyer or seller (GET /deals). */
  myDeals: (params) => get('/deals', params),
  /** One deal as its buyer or seller sees it (GET /deals/:id). */
  deal: (id) => get(`/deals/${id}`),
  /** confirm | cancel | report | accept | decline (POST /deals/:id/:action). */
  dealAction: async (id, action, body) => {
    const res = await post(`/deals/${id}/${action}`, body || {});
    invalidateByPrefix('auction:');
    invalidateByPrefix('auctions:');
    return res;
  },
  /** Deals for administrators, reported ones by default (GET /admin/deals). */
  adminDeals: (params) => get('/admin/deals', params),
  /** Settles a deal as an administrator (POST /admin/deals/:id/resolve). */
  adminResolveDeal: (id, body) => post(`/admin/deals/${id}/resolve`, body),
  // admin: risk review (new server only)
  /** Lists what the risk engine found, most serious first; { items, total, open } (GET /admin/fraud/signals). */
  adminFraudSignals: (params) => get('/admin/fraud/signals', params),
  /** Confirms, dismisses or reopens a signal (POST /admin/fraud/signals/:id/resolve). */
  adminResolveFraudSignal: (id, body) => post(`/admin/fraud/signals/${id}/resolve`, body),
  /** One account as the risk engine sees it: signals, linked accounts, traces (GET /admin/fraud/users/:id). */
  adminFraudUser: (id) => get(`/admin/fraud/users/${id}`),
  /** Marks an account safe, limits, holds, suspends or bans it (POST /admin/fraud/users/:id/status). */
  adminSetFraudUserStatus: (id, body) => post(`/admin/fraud/users/${id}/status`, body),
  // admin
  /** Retrieves dashboard statistics for admins (GET /admin/stats). */
  adminStats: () => get('/admin/stats'),
  /** Retrieves current server status/health for admins (GET /admin/server-status). */
  adminServerStatus: () => get('/admin/server-status'),
  /** Lists the newest accounts for admin management; { items, total } (GET /admin/users). */
  adminUsers: () => get('/admin/users'),
  /** Updates a user as an admin (PUT /admin/users/:id). */
  adminUpdateUser: (id, payload) => put(`/admin/users/${id}`, payload),
  /** Deletes a user as an admin (DELETE /admin/users/:id). */
  adminDeleteUser: (id) => del(`/admin/users/${id}`),
  /** Sets how much of the tools an administrator has (PUT /admin/users/:id/level). Owners only. */
  adminSetLevel: (id, adminLevel) => put(`/admin/users/${id}/level`, { adminLevel }),
  /** Lists the newest auctions for admin management; { items, total } (GET /admin/auctions). */
  adminAuctions: () => get('/admin/auctions'),
  /** Suspends or resumes an auction as an admin (POST /admin/auctions/:id/suspend). */
  adminSuspendAuction: (id, { isSuspended, reason }) => post(`/admin/auctions/${id}/suspend`, { isSuspended, reason }),
  /** Pauses all active auctions (POST /admin/auctions/pause-all). */
  adminPauseAll: () => post('/admin/auctions/pause-all'),
  /** Resumes all paused auctions (POST /admin/auctions/resume-all). */
  adminResumeAll: () => post('/admin/auctions/resume-all'),
  /** Retrieves the newest admin audit entries; { items, total } (GET /admin/logs/audit). */
  adminAuditLogs: () => get('/admin/logs/audit'),
  /** Retrieves the newest outbound API log entries; { items, total } (GET /admin/logs/api). */
  adminApiLogs: () => get('/admin/logs/api'),
  /** Retrieves the platform configuration (GET /admin/config). */
  adminConfig: () => get('/admin/config'),
  /** Updates the platform configuration (PUT /admin/config). */
  adminUpdateConfig: (payload) => put('/admin/config', payload),
  /** Lists the newest support tickets for admins; { items, total } (GET /admin/tickets). */
  adminTickets: () => get('/admin/tickets'),
  /** Fetches a single ticket as an admin (GET /admin/tickets/:id). */
  adminTicket: (id) => get(`/admin/tickets/${id}`),
  /** Adds an admin reply to a ticket (POST /admin/tickets/:id/reply). */
  adminReplyToTicket: (id, payload) => post(`/admin/tickets/${id}/reply`, payload),
  /** Updates a ticket's status as an admin (PATCH /admin/tickets/:id/status). */
  adminUpdateTicketStatus: (id, payload) => client.patch(`/admin/tickets/${id}/status`, payload).then((r) => r.data),

  // account settings
  /** Requests a verification code to change the account email (POST /account/email/request). */
  accountRequestEmailChange: (body) => post('/account/email/request', body),
  /** Verifies and applies an account email change (POST /account/email/verify). */
  accountVerifyEmailChange: (body) => post('/account/email/verify', body),
  /** Requests a verification code to change the account password (POST /account/password/request). */
  accountRequestPasswordChange: (body) => post('/account/password/request', body),
  /** Verifies and applies an account password change (POST /account/password/verify). */
  accountVerifyPasswordChange: (body) => post('/account/password/verify', body),
  /** Requests a verification code to confirm a new account phone number (POST /account/phone/request). */
  accountRequestPhoneVerification: (body) => post('/account/phone/request', body),
  /** Verifies and applies an account phone number change (POST /account/phone/verify). */
  accountVerifyPhone: (body) => post('/account/phone/verify', body),
  /** Retrieves the user's account preferences (GET /account/preferences). */
  accountPreferences: () => get('/account/preferences'),
  /** Updates the user's account preferences (PUT /account/preferences). */
  accountUpdatePreferences: (body) => put('/account/preferences', body),
  /** Replaces the user's profile picture with a picked image (PUT /account/profile-picture). */
  accountUpdateProfilePicture: ({ file }) => sendFile('put', '/account/profile-picture', file),
  /** Takes the profile picture off the account (DELETE /account/profile-picture). */
  accountRemoveProfilePicture: () => del('/account/profile-picture'),
  /**
   * Uploads a file and returns { id, key, url } (POST /media/upload). `purpose` says
   * what it is for: car_image, ticket_attachment, verification_document, deal_document.
   * `keyPrefix` is the older way the forms name it.
   */
  uploadMedia: ({ file, purpose, keyPrefix }) =>
    sendFile('post', '/media/upload', file, { purpose: purpose || PURPOSE_BY_PREFIX[keyPrefix] || 'car_image' }),

  // public pages
  /** A verified dealer's page: { dealer, auctions: { items, total, page, pages } } (GET /dealers/:id). */
  dealer: (id, params) => get(`/dealers/${id}`, params),
  /** The fee schedule anyone can read before registering (GET /fees). */
  fees: () => getCached('/fees', null, { ttlMs: TTL.policy, scope: 'fees' }),
  /**
   * The address to share for an auction. Messaging apps draw its preview from it
   * (picture, car, price); a person who opens it lands on the auction's page.
   */
  shareUrl: (auctionId, lang) =>
    // Always a whole address, also when the API is served from the site's own origin ("/api").
    new URL(`${apiBase.replace(/\/api$/, '')}/share/auctions/${auctionId}${lang ? `?lang=${lang}` : ''}`, window.location.origin).href,

  // who a seller is
  /** The user's verification state and their requests (GET /verification). */
  verification: () => get('/verification'),
  /** Asks to be verified as a person or as a dealer (POST /verification). */
  requestVerification: (body) => post('/verification', body),
  /** The administrators' queue of requests (GET /admin/verification). */
  adminVerification: (params) => get('/admin/verification', params),
  /** Approves or rejects a request (POST /admin/verification/:id/decide). */
  adminDecideVerification: (id, body) => post(`/admin/verification/${id}/decide`, body),
  /** Whether private sellers must be verified before listing (PUT /admin/verification/settings). */
  adminUpdateVerificationSettings: (body) => put('/admin/verification/settings', body),

  // dealer plans and the fee schedule
  /** Starts a dealer plan (POST /payments/subscription). */
  subscribe: (planId) => post('/payments/subscription', { planId }),
  /** Stops or restarts the renewal of the plan (POST /payments/subscription/renewal). */
  setSubscriptionRenewal: (renew) => post('/payments/subscription/renewal', { renew }),
  /** The whole fee schedule (GET /admin/money/settings). */
  adminMoneySettings: () => get('/admin/money/settings'),
  /** Replaces the fee schedule (PUT /admin/money/settings). */
  adminUpdateMoneySettings: (body) => put('/admin/money/settings', body),
  /** What was collected and what is owed (GET /admin/money/summary). */
  adminMoneySummary: () => get('/admin/money/summary'),

  // papers of a deal
  /** Attaches an uploaded file to a deal (POST /deals/:id/documents). */
  addDealDocument: (dealId, body) => post(`/deals/${dealId}/documents`, body),
  /** Takes back a file the user attached (DELETE /deals/:id/documents/:documentId). */
  removeDealDocument: (dealId, documentId) => del(`/deals/${dealId}/documents/${documentId}`),
};
