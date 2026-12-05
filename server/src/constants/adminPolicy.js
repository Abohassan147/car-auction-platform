/**
 * Limits for the admin dashboard and the retention of its logs.
 */

/** Rows an admin list endpoint returns (users, auctions, tickets, logs). */
export const ADMIN_LIST_LIMIT = 200;

/** Days an admin audit entry is kept before the TTL index removes it. */
export const AUDIT_LOG_RETENTION_DAYS = 365;

/** Days an outbound API log entry is kept before the TTL index removes it. */
export const API_LOG_RETENTION_DAYS = 30;

const DAY_SECONDS = 24 * 60 * 60;

export const AUDIT_LOG_RETENTION_SECONDS = AUDIT_LOG_RETENTION_DAYS * DAY_SECONDS;
export const API_LOG_RETENTION_SECONDS = API_LOG_RETENTION_DAYS * DAY_SECONDS;
