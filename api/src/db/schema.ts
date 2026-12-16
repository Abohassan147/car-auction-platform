/**
 * PostgreSQL schema: accounts, cars, auctions and bids, then what was built on them.
 *
 * Money is stored as integer agorot in `*_agorot` columns.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { AUCTION_STATUSES, CAR_STATUSES, DEAL_STATUSES, SUPPORTED_LANGUAGES, USER_ROLES, USER_STATUSES } from '@shared';
import type { AdminLevel, CommissionRule, DepositTier } from '@shared';

export const userRole = pgEnum('user_role', USER_ROLES);
export const userStatus = pgEnum('user_status', USER_STATUSES);
export const languageCode = pgEnum('language_code', SUPPORTED_LANGUAGES);
export const carStatus = pgEnum('car_status', CAR_STATUSES);
export const auctionStatus = pgEnum('auction_status', AUCTION_STATUSES);
export const dealStatus = pgEnum('deal_status', DEAL_STATUSES);
export const bidOutcome = pgEnum('bid_outcome', ['accepted', 'rejected']);
/**
 * manual: typed by the bidder. proxy: placed by the system on a bidder's behalf, up to
 * the ceiling they set. buy_now: the bid that ended an auction at its buy-now price.
 */
export const BID_SOURCES = ['manual', 'proxy', 'buy_now'] as const;
export type BidSource = (typeof BID_SOURCES)[number];
export const bidSource = pgEnum('bid_source', BID_SOURCES);
export const VERIFICATION_PURPOSES = [
  'email_verify',
  'phone_verify',
  'phone_login',
  'password_reset',
  'email_change',
  'password_change',
] as const;
export type VerificationPurpose = (typeof VERIFICATION_PURPOSES)[number];
export const verificationPurpose = pgEnum('verification_purpose', VERIFICATION_PURPOSES);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const agorot = (name: string) => bigint(name, { mode: 'number' });

const createdAt = timestamptz('created_at').notNull().defaultNow();
const updatedAt = timestamptz('updated_at')
  .notNull()
  .defaultNow()
  .$onUpdate(() => new Date());

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** Stored lower-cased; the unique index is on the stored value. */
    email: text('email').notNull(),
    phone: text('phone'),
    isEmailVerified: boolean('is_email_verified').notNull().default(false),
    isPhoneVerified: boolean('is_phone_verified').notNull().default(false),
    preferredLanguage: languageCode('preferred_language').notNull().default('he'),
    role: userRole('role').notNull().default('user'),
    /** Read only for an administrator: see ADMIN_LEVELS. Every existing one is an owner. */
    adminLevel: text('admin_level').$type<AdminLevel>().notNull().default('owner'),
    status: userStatus('status').notNull().default('ACTIVE'),
    statusReason: text('status_reason'),
    passwordHash: text('password_hash'),
    /** Bumped on password or email change; sessions carrying an older value are rejected. */
    tokenVersion: integer('token_version').notNull().default(0),
    /** Set by the risk engine; drives the LIMITED / UNDER_REVIEW statuses. */
    riskScore: integer('risk_score').notNull().default(0),
    /**
     * While an account is not fully verified: the hash of a token held, as a cookie,
     * by the browser that registered it or last proved its password. Only that browser
     * can finish the verification.
     */
    registrationTokenHash: text('registration_token_hash'),
    /** Accounts that never finish verification are deleted after this time. */
    unverifiedExpiresAt: timestamptz('unverified_expires_at'),
    notificationsSeenAt: timestamptz('notifications_seen_at'),
    profilePictureKey: text('profile_picture_key'),
    /** Set when an administrator approved the identity document this user sent in. */
    identityVerifiedAt: timestamptz('identity_verified_at'),
    /** The key of the user's authenticator app, encrypted. Set at setup, in use once totpEnabledAt is. */
    totpSecret: text('totp_secret'),
    totpEnabledAt: timestamptz('totp_enabled_at'),
    /** The last 30-second step a code was accepted for, so a code cannot be used twice. */
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    /** When the user accepted the terms of use, and which version of them. */
    termsAcceptedAt: timestamptz('terms_accepted_at'),
    termsVersion: text('terms_version'),
    /** Whether to email / text this user about their auctions and deals. Codes are sent regardless. */
    emailNotifications: boolean('email_notifications').notNull().default(true),
    smsNotifications: boolean('sms_notifications').notNull().default(true),
    deletedAt: timestamptz('deleted_at'),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    uniqueIndex('users_phone_key').on(t.phone),
    index('users_created_at_idx').on(t.createdAt),
    check('users_email_lowercase', sql`${t.email} = lower(${t.email})`),
  ]
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    createdAt,
    updatedAt,
  },
  (t) => [uniqueIndex('categories_slug_key').on(t.slug)]
);

export const cars = pgTable(
  'cars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    plateNumber: text('plate_number').notNull(),
    vin: text('vin'),
    make: text('make').notNull(),
    model: text('model').notNull(),
    year: smallint('year').notNull(),
    mileage: integer('mileage').notNull().default(0),
    hand: smallint('hand'),
    color: text('color'),
    fuelType: text('fuel_type'),
    kinuyMishari: text('kinuy_mishari'),
    description: text('description').notNull().default(''),
    images: jsonb('images').$type<string[]>().notNull().default([]),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id),
    status: carStatus('status').notNull().default('available'),
    isDamaged: boolean('is_damaged').notNull().default(false),
    govOwnership: text('gov_ownership'),
    govLicenseValidUntil: text('gov_license_valid_until'),
    governmentVerified: boolean('government_verified').notNull().default(false),
    governmentVerifiedAt: timestamptz('government_verified_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    /** Removed listings are kept, because finished auctions still point at them. */
    deletedAt: timestamptz('deleted_at'),
    createdAt,
    updatedAt,
  },
  (t) => [
    // One listed car per plate. A removed car frees its plate for a new listing.
    uniqueIndex('cars_plate_number_key')
      .on(t.plateNumber)
      .where(sql`${t.deletedAt} is null`),
    index('cars_category_id_idx').on(t.categoryId),
    index('cars_created_by_idx').on(t.createdBy),
  ]
);

export interface AuctionMedia {
  type: 'image' | 'video';
  key: string;
  cover?: boolean;
}

export const auctions = pgTable(
  'auctions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    carId: uuid('car_id')
      .notNull()
      .references(() => cars.id),
    /** Always set: an auction with no known seller cannot be protected from self-bidding. */
    sellerUserId: uuid('seller_user_id')
      .notNull()
      .references(() => users.id),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at').notNull(),
    startPriceAgorot: agorot('start_price_agorot').notNull(),
    /** Null until the first bid. */
    currentPriceAgorot: agorot('current_price_agorot'),
    /** Hidden from bidders. Below it the auction ends unsold. */
    reservePriceAgorot: agorot('reserve_price_agorot'),
    buyNowPriceAgorot: agorot('buy_now_price_agorot'),
    status: auctionStatus('status').notNull().default('upcoming'),
    isSuspended: boolean('is_suspended').notNull().default(false),
    suspensionReason: text('suspension_reason'),
    bidsCount: integer('bids_count').notNull().default(0),
    winnerBidId: uuid('winner_bid_id'),
    winnerUserId: uuid('winner_user_id').references(() => users.id),
    antiSnipingExtensions: integer('anti_sniping_extensions').notNull().default(0),
    antiSnipingLastTriggeredAt: timestamptz('anti_sniping_last_triggered_at'),
    dealStatus: dealStatus('deal_status'),
    /** Set when the seller paid to have the listing shown ahead of the others. */
    featuredAt: timestamptz('featured_at'),
    media: jsonb('media').$type<AuctionMedia[]>().notNull().default([]),
    createdAt,
    updatedAt,
  },
  (t) => [
    // One active auction per car. The old server checked this with find-then-create,
    // which two simultaneous requests could both pass.
    uniqueIndex('auctions_one_active_per_car')
      .on(t.carId)
      .where(sql`${t.status} not in ('ended', 'sold', 'cancelled')`),
    index('auctions_status_ends_at_idx').on(t.status, t.endsAt),
    index('auctions_status_starts_at_idx').on(t.status, t.startsAt),
    index('auctions_seller_user_id_idx').on(t.sellerUserId),
    index('auctions_winner_user_id_idx').on(t.winnerUserId),
    check('auctions_ends_after_starts', sql`${t.endsAt} > ${t.startsAt}`),
    check('auctions_start_price_positive', sql`${t.startPriceAgorot} > 0`),
    check('auctions_current_price_positive', sql`${t.currentPriceAgorot} is null or ${t.currentPriceAgorot} > 0`),
    check('auctions_reserve_price_positive', sql`${t.reservePriceAgorot} is null or ${t.reservePriceAgorot} > 0`),
    check('auctions_buy_now_price_positive', sql`${t.buyNowPriceAgorot} is null or ${t.buyNowPriceAgorot} > 0`),
    check('auctions_bids_count_non_negative', sql`${t.bidsCount} >= 0`),
  ]
);

export const bids = pgTable(
  'bids',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    amountAgorot: agorot('amount_agorot').notNull(),
    source: bidSource('source').notNull().default('manual'),
    /** Sent by the client so a retried request cannot place the same bid twice. */
    idempotencyKey: text('idempotency_key'),
    createdAt,
  },
  (t) => [
    // Each accepted bid raises the price, so no two bids on an auction share an amount.
    uniqueIndex('bids_auction_amount_key').on(t.auctionId, t.amountAgorot),
    uniqueIndex('bids_user_idempotency_key').on(t.userId, t.idempotencyKey),
    index('bids_auction_created_at_idx').on(t.auctionId, t.createdAt),
    index('bids_user_created_at_idx').on(t.userId, t.createdAt),
    check('bids_amount_positive', sql`${t.amountAgorot} > 0`),
    check('bids_amount_whole_shekels', sql`${t.amountAgorot} % 100 = 0`),
  ]
);

/**
 * Bids taken out of an auction after the fact, because the account that placed them
 * was banned. They are moved here whole, with why and when, and removed from `bids`,
 * so that the price, the count, the history and the winner are worked out without
 * them everywhere at once. `bid_events` still holds the record of each being placed.
 */
export const voidedBids = pgTable(
  'voided_bids',
  {
    /** The id the bid had. */
    id: uuid('id').primaryKey(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    amountAgorot: agorot('amount_agorot').notNull(),
    source: bidSource('source').notNull(),
    /** When it was placed. */
    placedAt: timestamptz('placed_at').notNull(),
    voidedAt: timestamptz('voided_at').notNull().defaultNow(),
    reason: text('reason').notNull(),
  },
  (t) => [index('voided_bids_auction_id_idx').on(t.auctionId), index('voided_bids_user_id_idx').on(t.userId)]
);

/**
 * The most a bidder is willing to pay on an auction. The system bids for them, one
 * step at a time, whenever someone else bids below this ceiling. Never shown to anyone
 * but the bidder.
 */
export const proxyBids = pgTable(
  'proxy_bids',
  {
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    maxAmountAgorot: agorot('max_amount_agorot').notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [
    primaryKey({ columns: [t.auctionId, t.userId] }),
    check('proxy_bids_max_positive', sql`${t.maxAmountAgorot} > 0`),
    check('proxy_bids_max_whole_shekels', sql`${t.maxAmountAgorot} % 100 = 0`),
  ]
);

/** Auctions a user follows. */
export const watchlistItems = pgTable(
  'watchlist_items',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id, { onDelete: 'cascade' }),
    createdAt,
  },
  (t) => [primaryKey({ columns: [t.userId, t.auctionId] }), index('watchlist_items_auction_id_idx').on(t.auctionId)]
);

/** What an administrator did, to what, and from where. Written with the action itself. */
/**
 * What administrators did, and from where. Append-only: a database trigger (custom
 * migration 0012) refuses UPDATE and DELETE.
 */
export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: uuid('actor_id').references(() => users.id),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ip: text('ip'),
    createdAt,
  },
  (t) => [index('admin_audit_log_created_at_idx').on(t.createdAt), index('admin_audit_log_actor_id_idx').on(t.actorId)]
);

/**
 * Append-only record of every bid attempt, accepted or refused, with where it came
 * from. A database trigger (see the custom migration) refuses UPDATE and DELETE.
 * The fraud engine and dispute handling read from here.
 */
export const bidEvents = pgTable(
  'bid_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    auctionId: uuid('auction_id'),
    userId: uuid('user_id'),
    bidId: uuid('bid_id'),
    amountAgorot: agorot('amount_agorot'),
    outcome: bidOutcome('outcome').notNull(),
    /** Refusal code for a rejected attempt; for an accepted one, null or what it was (MAX_UPDATED, BUY_NOW). */
    reason: text('reason'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    deviceId: text('device_id'),
    createdAt,
  },
  (t) => [
    index('bid_events_auction_id_idx').on(t.auctionId, t.createdAt),
    index('bid_events_user_id_idx').on(t.userId, t.createdAt),
    index('bid_events_ip_idx').on(t.ip),
    index('bid_events_device_id_idx').on(t.deviceId),
  ]
);

/**
 * Transactional outbox. Domain changes write their event here in the same
 * transaction; a publisher forwards rows to Redis / Socket.IO and stamps publishedAt.
 */
export const outbox = pgTable(
  'outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    topic: text('topic').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt,
    publishedAt: timestamptz('published_at'),
    /** When the emails and texts this event calls for were queued. */
    notifiedAt: timestamptz('notified_at'),
  },
  (t) => [
    index('outbox_unpublished_idx')
      .on(t.id)
      .where(sql`${t.publishedAt} is null`),
    index('outbox_unnotified_idx')
      .on(t.id)
      .where(sql`${t.notifiedAt} is null`),
  ]
);

/**
 * Signed-in sessions. The browser holds a random token in an httpOnly cookie; only its
 * SHA-256 is stored, so a copy of this table cannot be replayed as a cookie.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    /** The user's tokenVersion when the session was issued; a mismatch ends the session. */
    tokenVersion: integer('token_version').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt,
    lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
    /** Hard limit, whatever the activity. */
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_key').on(t.tokenHash),
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ]
);

/**
 * One pending emailed or texted code per user and purpose. `target` is what the code
 * proves control of when that is not yet on the account: the phone number being
 * verified or the new email address.
 */
export const verificationCodes = pgTable(
  'verification_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: verificationPurpose('purpose').notNull(),
    target: text('target'),
    /** HMAC of the code under AUTH_SECRET. */
    codeHash: text('code_hash').notNull(),
    /** Password change only: the hash to install once the code is confirmed. */
    newPasswordHash: text('new_password_hash'),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamptz('expires_at').notNull(),
    lastSentAt: timestamptz('last_sent_at').notNull().defaultNow(),
    createdAt,
  },
  (t) => [
    uniqueIndex('verification_codes_user_purpose_key').on(t.userId, t.purpose),
    // Two accounts cannot hold the same unconfirmed phone number at once.
    uniqueIndex('verification_codes_pending_phone_key')
      .on(t.target)
      .where(sql`${t.purpose} = 'phone_verify'`),
    index('verification_codes_expires_at_idx').on(t.expiresAt),
  ]
);

/**
 * Counters for abuse limits that must hold across every API instance and survive a
 * restart: failed logins per account and address, and how often a requester may have
 * a message sent to a recipient. The key is a hash, so no address or phone number is
 * stored here.
 */
export const throttles = pgTable(
  'throttles',
  {
    key: text('key').primaryKey(),
    hits: integer('hits').notNull().default(0),
    windowStartedAt: timestamptz('window_started_at').notNull().defaultNow(),
    blockedUntil: timestamptz('blocked_until'),
    /** After this the row no longer counts and the cleanup job removes it. */
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [index('throttles_expires_at_idx').on(t.expiresAt)]
);

/**
 * One-time codes that stand in for the authenticator app when it is lost. Only their
 * hashes are kept; each works once.
 */
export const totpRecoveryCodes = pgTable(
  'totp_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamptz('used_at'),
    createdAt,
  },
  (t) => [index('totp_recovery_codes_user_id_idx').on(t.userId)]
);

/** Single-row table of marketplace-wide switches and tunable settings. */
export const systemConfig = pgTable(
  'system_config',
  {
    id: smallint('id').primaryKey().default(1),
    auctionsPaused: boolean('auctions_paused').notNull().default(false),
    maintenanceMode: boolean('maintenance_mode').notNull().default(false),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: uuid('updated_by').references(() => users.id),
    updatedAt,
  },
  (t) => [check('system_config_singleton', sql`${t.id} = 1`)]
);

/* ---------- risk engine ---------- */

/**
 * ip, device: where an account was seen from. business: the registration or trade
 * licence number a dealer gave. document: the fingerprint of a file sent in to prove
 * who the account belongs to.
 */
export const TRACE_KINDS = ['ip', 'device', 'business', 'document'] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];
export const traceKind = pgEnum('trace_kind', TRACE_KINDS);

/**
 * Where an account has been seen from: the addresses it connected from and the device
 * ids its browsers sent. Two accounts that share a value may be the same person. One
 * row per account and value, however often it was seen.
 */
export const accountTraces = pgTable(
  'account_traces',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: traceKind('kind').notNull(),
    value: text('value').notNull(),
    firstSeenAt: timestamptz('first_seen_at').notNull().defaultNow(),
    lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind, t.value] }),
    index('account_traces_value_idx').on(t.kind, t.value),
    index('account_traces_last_seen_at_idx').on(t.lastSeenAt),
  ]
);

/**
 * SELLER_BIDDER_LINK: someone bidding on an auction shares a device or address with its
 * seller. LINKED_BIDDERS: two bidders on one auction share a device.
 * SHILL_BIDDING_RISK: a bidder who keeps bidding on one seller's auctions and never wins.
 * SUSPICIOUS_BIDDING_PATTERN: two bidders placed almost all the bids, taking turns.
 * MANY_ACCOUNTS_ONE_DEVICE: several accounts were used from one device.
 * SHARED_IDENTITY: several accounts gave the same business number or sent in the same
 * identity document.
 */
export const FRAUD_SIGNAL_TYPES = [
  'SELLER_BIDDER_LINK',
  'LINKED_BIDDERS',
  'SHILL_BIDDING_RISK',
  'SUSPICIOUS_BIDDING_PATTERN',
  'MANY_ACCOUNTS_ONE_DEVICE',
  'SHARED_IDENTITY',
] as const;
export type FraudSignalType = (typeof FRAUD_SIGNAL_TYPES)[number];
export const fraudSignalType = pgEnum('fraud_signal_type', FRAUD_SIGNAL_TYPES);

export const FRAUD_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type FraudSeverity = (typeof FRAUD_SEVERITIES)[number];
export const fraudSeverity = pgEnum('fraud_severity', FRAUD_SEVERITIES);

/** OPEN: waiting for an administrator. CONFIRMED: it was fraud. DISMISSED: it was not. */
export const FRAUD_SIGNAL_STATUSES = ['OPEN', 'CONFIRMED', 'DISMISSED'] as const;
export type FraudSignalStatus = (typeof FRAUD_SIGNAL_STATUSES)[number];
export const fraudSignalStatus = pgEnum('fraud_signal_status', FRAUD_SIGNAL_STATUSES);

/**
 * Something the risk engine noticed and an administrator should look at. `dedupeKey`
 * identifies the finding (which rule, which auction, which accounts), so looking at the
 * same auction again does not raise it twice, and a dismissed one is not raised again.
 */
export const fraudSignals = pgTable(
  'fraud_signals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: fraudSignalType('type').notNull(),
    severity: fraudSeverity('severity').notNull(),
    status: fraudSignalStatus('status').notNull().default('OPEN'),
    auctionId: uuid('auction_id').references(() => auctions.id, { onDelete: 'set null' }),
    dedupeKey: text('dedupe_key').notNull(),
    /** The numbers behind the finding, for the reviewer. */
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt,
    resolvedAt: timestamptz('resolved_at'),
    resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolutionNote: text('resolution_note'),
  },
  (t) => [
    uniqueIndex('fraud_signals_dedupe_key').on(t.dedupeKey),
    index('fraud_signals_status_created_at_idx').on(t.status, t.createdAt),
    index('fraud_signals_auction_id_idx').on(t.auctionId),
  ]
);

/** The accounts a signal is about. */
export const fraudSignalUsers = pgTable(
  'fraud_signal_users',
  {
    signalId: uuid('signal_id')
      .notNull()
      .references(() => fraudSignals.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.signalId, t.userId] }), index('fraud_signal_users_user_id_idx').on(t.userId)]
);

/**
 * How much of an auction the risk engine has already looked at. An auction with more
 * bids than recorded here, or one that closed since, is due for another look. Kept
 * apart from `auctions` so that the engine never writes to a row bidders are locking.
 */
export const auctionRiskChecks = pgTable('auction_risk_checks', {
  auctionId: uuid('auction_id')
    .primaryKey()
    .references(() => auctions.id, { onDelete: 'cascade' }),
  bidsCount: integer('bids_count').notNull(),
  closed: boolean('closed').notNull().default(false),
  checkedAt: timestamptz('checked_at').notNull().defaultNow(),
});

/* ---------- money: cards, deposits, fees, deals ---------- */

/**
 * A card a user put on file. Only what the payment provider hands back is stored: its
 * token and what the user needs to recognise the card. The number never reaches this
 * server.
 */
export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    token: text('token').notNull(),
    brand: text('brand').notNull(),
    last4: text('last4').notNull(),
    expMonth: smallint('exp_month').notNull(),
    expYear: smallint('exp_year').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    /** A removed card stays as a row: holds and fees still point at it. */
    removedAt: timestamptz('removed_at'),
    createdAt,
  },
  (t) => [
    uniqueIndex('payment_methods_token_key').on(t.provider, t.token),
    uniqueIndex('payment_methods_one_default_per_user')
      .on(t.userId)
      .where(sql`${t.isDefault} and ${t.removedAt} is null`),
    index('payment_methods_user_id_idx').on(t.userId),
  ]
);

/**
 * pending: asked of the provider, answer not recorded yet. held: the amount is blocked
 * on the card. captured: some or all of it was taken as a fee and the rest let go.
 * released: let go in full. failed: the card refused, or the attempt was abandoned.
 */
export const DEPOSIT_HOLD_STATUSES = ['pending', 'held', 'captured', 'released', 'failed'] as const;
export type DepositHoldStatus = (typeof DEPOSIT_HOLD_STATUSES)[number];
export const depositHoldStatus = pgEnum('deposit_hold_status', DEPOSIT_HOLD_STATUSES);

/** The deposit a bidder put down to bid on one auction. */
export const depositHolds = pgTable(
  'deposit_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    paymentMethodId: uuid('payment_method_id')
      .notNull()
      .references(() => paymentMethods.id),
    amountAgorot: agorot('amount_agorot').notNull(),
    status: depositHoldStatus('status').notNull().default('pending'),
    /** The provider's id for the hold, once it answered. */
    providerRef: text('provider_ref'),
    capturedAgorot: agorot('captured_agorot').notNull().default(0),
    failureReason: text('failure_reason'),
    createdAt,
    updatedAt,
  },
  (t) => [
    // One deposit per bidder and auction at a time.
    uniqueIndex('deposit_holds_one_active')
      .on(t.auctionId, t.userId)
      .where(sql`${t.status} in ('pending', 'held')`),
    index('deposit_holds_status_idx').on(t.status),
    index('deposit_holds_user_id_idx').on(t.userId),
    check('deposit_holds_amount_positive', sql`${t.amountAgorot} > 0`),
    check('deposit_holds_captured_within', sql`${t.capturedAgorot} >= 0 and ${t.capturedAgorot} <= ${t.amountAgorot}`),
  ]
);

/**
 * offered: the winner backed out and the next bidder may take the car at their own
 * bid. pending: buyer and seller are completing the sale between themselves.
 * disputed: one side reported the other; an administrator decides. completed: the car
 * changed hands. cancelled: it did not. declined: an offer nobody took.
 */
/** The fee rules a sale was made under. See modules/money/terms.ts. */
export interface DealTerms {
  enabled: boolean;
  buyerCommission: CommissionRule;
  sellerCommission: CommissionRule;
  depositTiers: DepositTier[];
}

export const DEAL_STATES = ['offered', 'pending', 'disputed', 'completed', 'cancelled', 'declined'] as const;
export type DealState = (typeof DEAL_STATES)[number];
export const dealState = pgEnum('deal_state', DEAL_STATES);

/** How a deal ended. The `*_cancelled` and `*_fault` ones name the side that pays for it. */
export const DEAL_OUTCOMES = [
  'confirmed',
  'confirmed_by_deadline',
  'admin_completed',
  'buyer_cancelled',
  'seller_cancelled',
  'buyer_fault',
  'seller_fault',
  'no_fault',
  'expired',
  'offer_declined',
  'offer_expired',
] as const;
export type DealOutcome = (typeof DEAL_OUTCOMES)[number];
export const dealOutcome = pgEnum('deal_outcome', DEAL_OUTCOMES);

/** The sale that follows an auction: who sells to whom, at what price, and how far it got. */
export const deals = pgTable(
  'deals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id),
    sellerUserId: uuid('seller_user_id')
      .notNull()
      .references(() => users.id),
    buyerUserId: uuid('buyer_user_id')
      .notNull()
      .references(() => users.id),
    /** The bid the price comes from. */
    bidId: uuid('bid_id').references(() => bids.id),
    priceAgorot: agorot('price_agorot').notNull(),
    state: dealState('state').notNull().default('pending'),
    /** True when this buyer was not the auction's winner but the next bidder. */
    secondChance: boolean('second_chance').notNull().default(false),
    /** The buyer's deposit, when deposits were required. */
    depositHoldId: uuid('deposit_hold_id').references(() => depositHolds.id),
    buyerConfirmedAt: timestamptz('buyer_confirmed_at'),
    sellerConfirmedAt: timestamptz('seller_confirmed_at'),
    /** pending: when the sale must be completed. offered: when the offer lapses. */
    deadlineAt: timestamptz('deadline_at').notNull(),
    reportedBy: uuid('reported_by').references(() => users.id),
    reportReason: text('report_reason'),
    reportedAt: timestamptz('reported_at'),
    outcome: dealOutcome('outcome'),
    closedAt: timestamptz('closed_at'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolutionNote: text('resolution_note'),
    /**
     * The fee rules in force when the sale was made; a later change of the settings
     * does not reach back into it. Null on deals opened before this was recorded.
     */
    terms: jsonb('terms').$type<DealTerms>(),
    createdAt,
    updatedAt,
  },
  (t) => [
    // An auction has one deal in progress at a time.
    uniqueIndex('deals_one_open_per_auction')
      .on(t.auctionId)
      .where(sql`${t.state} in ('offered', 'pending', 'disputed')`),
    index('deals_state_deadline_idx').on(t.state, t.deadlineAt),
    index('deals_buyer_user_id_idx').on(t.buyerUserId),
    index('deals_seller_user_id_idx').on(t.sellerUserId),
    index('deals_auction_id_idx').on(t.auctionId),
    check('deals_price_positive', sql`${t.priceAgorot} > 0`),
    check('deals_two_parties', sql`${t.buyerUserId} <> ${t.sellerUserId}`),
  ]
);

/**
 * buyer_commission / seller_commission: on a completed sale. buyer_cancellation: the
 * buyer's deposit, kept when they back out. seller_cancellation: charged to a seller
 * who backs out. featured_listing: paid to show a listing ahead of the others.
 * subscription: one period of a dealer's plan.
 */
export const FEE_KINDS = [
  'buyer_commission',
  'seller_commission',
  'buyer_cancellation',
  'seller_cancellation',
  'featured_listing',
  'subscription',
] as const;
export type FeeKind = (typeof FEE_KINDS)[number];
export const feeKind = pgEnum('fee_kind', FEE_KINDS);

/** pending: being collected. paid. failed: the card refused; the user has to pay it. waived: by an administrator. */
export const FEE_STATUSES = ['pending', 'paid', 'failed', 'waived'] as const;
export type FeeStatus = (typeof FEE_STATUSES)[number];
export const feeStatus = pgEnum('fee_status', FEE_STATUSES);

/** Something a user owes the marketplace. Amounts include VAT. */
export const fees = pgTable(
  'fees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: feeKind('kind').notNull(),
    dealId: uuid('deal_id').references(() => deals.id),
    auctionId: uuid('auction_id').references(() => auctions.id),
    /** For a subscription fee: whose plan, and the period it pays for. */
    subscriptionId: uuid('subscription_id'),
    periodStart: timestamptz('period_start'),
    amountAgorot: agorot('amount_agorot').notNull(),
    status: feeStatus('status').notNull().default('pending'),
    /** The deposit to take it from first; the card is charged for what that leaves. */
    holdId: uuid('hold_id').references(() => depositHolds.id),
    collectedAgorot: agorot('collected_agorot').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** Not tried again before this (a provider outage is retried with growing pauses). */
    nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
    createdAt,
    paidAt: timestamptz('paid_at'),
  },
  (t) => [
    // A deal produces each kind of fee once, however often it is closed or retried.
    uniqueIndex('fees_deal_kind_key')
      .on(t.dealId, t.kind)
      .where(sql`${t.dealId} is not null`),
    uniqueIndex('fees_auction_kind_key')
      .on(t.auctionId, t.kind)
      .where(sql`${t.dealId} is null and ${t.auctionId} is not null`),
    // A period of a plan is billed once.
    uniqueIndex('fees_subscription_period_key')
      .on(t.subscriptionId, t.periodStart)
      .where(sql`${t.subscriptionId} is not null`),
    index('fees_status_next_attempt_idx').on(t.status, t.nextAttemptAt),
    index('fees_user_id_idx').on(t.userId),
    check('fees_amount_positive', sql`${t.amountAgorot} > 0`),
    check('fees_collected_within', sql`${t.collectedAgorot} >= 0 and ${t.collectedAgorot} <= ${t.amountAgorot}`),
  ]
);

/**
 * The receipt for a paid fee, numbered in order of issue. A record for the user and
 * the books; the tax invoice itself is issued by the invoicing provider, whose
 * document id goes in `externalRef`.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    number: bigserial('number', { mode: 'number' }).notNull(),
    feeId: uuid('fee_id')
      .notNull()
      .references(() => fees.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    description: text('description').notNull(),
    netAgorot: agorot('net_agorot').notNull(),
    vatAgorot: agorot('vat_agorot').notNull(),
    totalAgorot: agorot('total_agorot').notNull(),
    vatBps: integer('vat_bps').notNull(),
    externalRef: text('external_ref'),
    issuedAt: timestamptz('issued_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('invoices_number_key').on(t.number),
    uniqueIndex('invoices_fee_id_key').on(t.feeId),
    index('invoices_user_id_idx').on(t.userId),
    check('invoices_parts_add_up', sql`${t.netAgorot} + ${t.vatAgorot} = ${t.totalAgorot}`),
  ]
);

/** A sale that fell through because of this user. Enough of them puts the account on hold. */
export const strikes = pgTable(
  'strikes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dealId: uuid('deal_id')
      .notNull()
      .references(() => deals.id),
    reason: dealOutcome('reason').notNull(),
    createdAt,
  },
  (t) => [uniqueIndex('strikes_deal_user_key').on(t.dealId, t.userId), index('strikes_user_id_idx').on(t.userId)]
);

/* ---------- uploads ---------- */

/**
 * car_image and avatar are public: anyone may load them. The others are private and
 * are only ever served to their owner, to the other side of the deal they belong to,
 * and to administrators.
 */
export const UPLOAD_PURPOSES = [
  'car_image',
  'avatar',
  'ticket_attachment',
  'verification_document',
  'deal_document',
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];
export const uploadPurpose = pgEnum('upload_purpose', UPLOAD_PURPOSES);

/** A file a user sent in. The bytes are in object storage under `key`. */
export const uploads = pgTable(
  'uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id),
    purpose: uploadPurpose('purpose').notNull(),
    key: text('key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /**
     * SHA-256 of the stored file before it is sealed, for the papers that prove who
     * someone is: the same file sent in from two accounts links them. Null for the rest.
     */
    contentHash: text('content_hash'),
    /**
     * What was read off the document (its numbers, and whether the identity number checks
     * out), sealed with the data key. Deleted with the file.
     */
    readingSealed: text('reading_sealed'),
    /**
     * A keyed fingerprint of the identity number read from the document. The number
     * itself is only inside `readingSealed`; this lets two accounts with the same number
     * be found without anyone being able to read it back.
     */
    idFingerprint: text('id_fingerprint'),
    /** Null until a listing, ticket, request or deal refers to it. Files nothing refers to are deleted after a day. */
    attachedAt: timestamptz('attached_at'),
    createdAt,
  },
  (t) => [
    uniqueIndex('uploads_key_key').on(t.key),
    index('uploads_owner_user_id_idx').on(t.ownerUserId),
    index('uploads_unattached_idx')
      .on(t.createdAt)
      .where(sql`${t.attachedAt} is null`),
  ]
);

/* ---------- messages between the two sides of a deal ---------- */

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dealId: uuid('deal_id')
      .notNull()
      .references(() => deals.id),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id),
    receiverId: uuid('receiver_id')
      .notNull()
      .references(() => users.id),
    text: text('text').notNull(),
    createdAt,
  },
  (t) => [
    index('messages_deal_created_at_idx').on(t.dealId, t.createdAt),
    index('messages_receiver_created_at_idx').on(t.receiverId, t.createdAt),
  ]
);

/* ---------- support tickets ---------- */

export const TICKET_TYPES = [
  'incorrect_car_details',
  'fraud_or_scam',
  'request_auction_stop',
  'request_car_removal',
  'other',
] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export const ticketType = pgEnum('ticket_type', TICKET_TYPES);

export const TICKET_STATUSES = ['open', 'in_review', 'waiting_for_user', 'resolved', 'rejected'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const ticketStatus = pgEnum('ticket_status', TICKET_STATUSES);

/** Something a user asked the administrators for, with the conversation that follows. */
export const tickets = pgTable(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    auctionId: uuid('auction_id').references(() => auctions.id, { onDelete: 'set null' }),
    carId: uuid('car_id').references(() => cars.id, { onDelete: 'set null' }),
    type: ticketType('type').notNull(),
    status: ticketStatus('status').notNull().default('open'),
    reason: text('reason').notNull(),
    /** Ids of the uploads sent with the ticket. */
    attachments: jsonb('attachments').$type<string[]>().notNull().default([]),
    resolutionNote: text('resolution_note'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    /** Copied from the newest message, so the lists need not read every conversation. */
    lastMessageAt: timestamptz('last_message_at'),
    lastMessageBy: uuid('last_message_by').references(() => users.id),
    lastMessageSnippet: text('last_message_snippet'),
    lastMessageInternal: boolean('last_message_internal').notNull().default(false),
    createdAt,
    updatedAt,
  },
  (t) => [
    // One open request of a kind per user and auction.
    uniqueIndex('tickets_one_active_per_auction')
      .on(t.userId, t.auctionId, t.type)
      .where(sql`${t.auctionId} is not null and ${t.status} in ('open', 'in_review', 'waiting_for_user')`),
    index('tickets_user_id_idx').on(t.userId),
    index('tickets_last_message_at_idx').on(t.lastMessageAt),
  ]
);

export const ticketMessages = pgTable(
  'ticket_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    /** A note between administrators; the ticket's owner never sees it. */
    internal: boolean('internal').notNull().default(false),
    createdAt,
  },
  (t) => [index('ticket_messages_ticket_created_at_idx').on(t.ticketId, t.createdAt)]
);

/* ---------- calls to outside services, for the administrators' log ---------- */

export const apiLogs = pgTable(
  'api_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    service: text('service').notNull(),
    status: text('status').notNull(),
    responseCode: integer('response_code'),
    errorMessage: text('error_message'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt,
  },
  (t) => [index('api_logs_created_at_idx').on(t.createdAt)]
);

/* ---------- who a seller is ---------- */

/** identity: a private seller's identity document. dealer: a dealer's trade licence. */
export const VERIFICATION_KINDS = ['identity', 'dealer'] as const;
export type VerificationKind = (typeof VERIFICATION_KINDS)[number];
export const verificationKind = pgEnum('verification_kind', VERIFICATION_KINDS);

export const VERIFICATION_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const verificationStatus = pgEnum('verification_status', VERIFICATION_STATUSES);

export interface VerificationDetails {
  fullName?: string;
  businessName?: string;
  businessNumber?: string;
  licenceNumber?: string;
}

/** A user's request to be recognised as who they say they are, with the documents for it. */
export const verificationRequests = pgTable(
  'verification_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: verificationKind('kind').notNull(),
    status: verificationStatus('status').notNull().default('pending'),
    details: jsonb('details').$type<VerificationDetails>().notNull().default({}),
    /** Ids of the uploaded documents. Emptied when the files are deleted after the decision. */
    documents: jsonb('documents').$type<string[]>().notNull().default([]),
    reviewNote: text('review_note'),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewedAt: timestamptz('reviewed_at'),
    createdAt,
  },
  (t) => [
    uniqueIndex('verification_requests_one_pending')
      .on(t.userId, t.kind)
      .where(sql`${t.status} = 'pending'`),
    index('verification_requests_status_created_at_idx').on(t.status, t.createdAt),
  ]
);

/** What a verified dealer trades as. Shown on their listings. */
export const dealerProfiles = pgTable('dealer_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  businessName: text('business_name').notNull(),
  businessNumber: text('business_number').notNull(),
  licenceNumber: text('licence_number').notNull(),
  verifiedAt: timestamptz('verified_at').notNull().defaultNow(),
});

/* ---------- papers of a deal ---------- */

export const DEAL_DOCUMENT_KINDS = ['transfer_proof', 'other'] as const;
export type DealDocumentKind = (typeof DEAL_DOCUMENT_KINDS)[number];
export const dealDocumentKind = pgEnum('deal_document_kind', DEAL_DOCUMENT_KINDS);

/** A file one side of a deal put in its room, such as the proof that ownership was transferred. */
export const dealDocuments = pgTable(
  'deal_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dealId: uuid('deal_id')
      .notNull()
      .references(() => deals.id),
    uploadId: uuid('upload_id')
      .notNull()
      .references(() => uploads.id),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    kind: dealDocumentKind('kind').notNull(),
    createdAt,
  },
  (t) => [uniqueIndex('deal_documents_upload_id_key').on(t.uploadId), index('deal_documents_deal_id_idx').on(t.dealId)]
);

/* ---------- emails and texts about auctions and deals ---------- */

export const NOTIFICATION_CHANNELS = ['email', 'sms'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export const notificationChannel = pgEnum('notification_channel', NOTIFICATION_CHANNELS);

/** skipped: the user turned that channel off, or has no confirmed address for it. */
export const NOTIFICATION_STATUSES = ['pending', 'sent', 'failed', 'skipped'] as const;
export const notificationStatus = pgEnum('notification_status', NOTIFICATION_STATUSES);

/** A message waiting to be sent, or the record that it was. */
export const notifications = pgTable(
  'notifications',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** What it says: 'outbid', 'won', 'deal_offer', ... */
    kind: text('kind').notNull(),
    channel: notificationChannel('channel').notNull(),
    auctionId: uuid('auction_id'),
    dealId: uuid('deal_id'),
    ticketId: uuid('ticket_id'),
    /** The same thing is never said twice: a second row with this key is not written. */
    dedupeKey: text('dedupe_key').notNull(),
    status: notificationStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt,
    sentAt: timestamptz('sent_at'),
  },
  (t) => [
    uniqueIndex('notifications_dedupe_key').on(t.dedupeKey),
    index('notifications_status_next_attempt_idx').on(t.status, t.nextAttemptAt),
  ]
);

/* ---------- dealer plans ---------- */

/** active: benefits apply. cancelled: ended by the dealer. lapsed: a period was not paid for. */
export const SUBSCRIPTION_STATUSES = ['active', 'cancelled', 'lapsed'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export const subscriptionStatus = pgEnum('subscription_status', SUBSCRIPTION_STATUSES);

/** A dealer's monthly plan. The plans themselves are in the money settings. */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planId: text('plan_id').notNull(),
    status: subscriptionStatus('status').notNull().default('active'),
    periodStart: timestamptz('period_start').notNull(),
    periodEnd: timestamptz('period_end').notNull(),
    /** The dealer asked to stop: the plan runs to the end of the period and is not renewed. */
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    /** Featured listings taken from the plan's allowance in this period. */
    featuredUsed: integer('featured_used').notNull().default(0),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex('subscriptions_one_active_per_user')
      .on(t.userId)
      .where(sql`${t.status} = 'active'`),
    index('subscriptions_status_period_end_idx').on(t.status, t.periodEnd),
  ]
);

export type User = typeof users.$inferSelect;
export type FraudSignal = typeof fraudSignals.$inferSelect;
export type Car = typeof cars.$inferSelect;
export type Auction = typeof auctions.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Bid = typeof bids.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type PaymentMethod = typeof paymentMethods.$inferSelect;
export type DepositHold = typeof depositHolds.$inferSelect;
export type Deal = typeof deals.$inferSelect;
export type Fee = typeof fees.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type VerificationCode = typeof verificationCodes.$inferSelect;
export type Upload = typeof uploads.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Ticket = typeof tickets.$inferSelect;
export type TicketMessage = typeof ticketMessages.$inferSelect;
export type VerificationRequest = typeof verificationRequests.$inferSelect;
export type DealerProfile = typeof dealerProfiles.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
