/**
 * Enumerations shared by the API and the client. Ported from
 * server/src/constants/enums.js; `dealer` is new (showrooms and fleet sellers).
 */

export const AUCTION_STATUSES = ['upcoming', 'live', 'paused', 'ended', 'sold', 'draft', 'cancelled'] as const;
export type AuctionStatus = (typeof AUCTION_STATUSES)[number];

export const USER_ROLES = ['user', 'dealer', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * How much of the administrator tools an administrator has. An owner has all of them.
 * Staff do the daily work (requests, verification, listings, disputes) and cannot
 * change who is an administrator, remove accounts, or change the site's settings.
 */
export const ADMIN_LEVELS = ['owner', 'staff'] as const;
export type AdminLevel = (typeof ADMIN_LEVELS)[number];

/**
 * ACTIVE: full access. LIMITED: flagged by the risk engine, may browse but not bid or
 * list. UNDER_REVIEW: waiting for an admin decision, same restrictions. SUSPENDED: set
 * by an admin, can log in but not bid or list. BANNED: fully blocked.
 */
export const USER_STATUSES = ['ACTIVE', 'LIMITED', 'UNDER_REVIEW', 'SUSPENDED', 'BANNED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const DEAL_STATUSES = ['pending', 'completed', 'failed'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const CAR_STATUSES = ['available', 'sold'] as const;
export type CarStatus = (typeof CAR_STATUSES)[number];

export const SUPPORTED_LANGUAGES = ['en', 'he', 'ar'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
