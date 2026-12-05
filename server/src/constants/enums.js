/**
 * The enumerations the models, validators and controllers share. Each list used to be
 * written out again wherever it was needed (schema enum, controller whitelist, Joi
 * `valid(...)`), so adding a value meant finding every copy.
 */

/** Lifecycle states an auction document can be in. */
export const AUCTION_STATUSES = ['upcoming', 'live', 'paused', 'ended', 'sold', 'draft', 'cancelled'];

/** Account roles. */
export const USER_ROLES = ['user', 'admin'];

/**
 * Account moderation states set by admins. ACTIVE: full access. SUSPENDED: can log
 * in but is blocked from bidding and listing. BANNED: fully blocked.
 */
export const USER_STATUSES = ['ACTIVE', 'SUSPENDED', 'BANNED'];

/** Where an account's credentials come from. */
export const AUTH_PROVIDERS = ['auth0', 'firebase', 'local', 'dev-spoof'];

/** Reasons a service ticket can be opened for. */
export const TICKET_TYPES = [
  'incorrect_car_details',
  'fraud_or_scam',
  'request_auction_stop',
  'request_car_removal',
  'no_completion_of_deal',
  'other',
];

/** Ticket workflow states. 'approved' is accepted on input and stored as 'resolved'. */
export const TICKET_STATUSES = ['open', 'in_review', 'waiting_for_user', 'resolved', 'rejected', 'approved'];

/** Ticket states that still allow replies and count against the one-active-ticket rule. */
export const TICKET_ACTIVE_STATUSES = ['open', 'in_review', 'waiting_for_user'];

/** Ticket states that end the conversation. */
export const TICKET_CLOSED_STATUSES = ['resolved', 'rejected', 'approved'];

/** Ticket types whose owner-only rules apply (the car's seller must file them). */
export const OWNER_ONLY_TICKET_TYPES = ['request_auction_stop', 'request_car_removal'];

/** Ticket types whose resolution cancels the linked auction. */
export const AUCTION_CANCELLING_TICKET_TYPES = ['request_auction_stop', 'request_car_removal', 'no_completion_of_deal'];

/** Post-sale deal outcomes recorded on the auction. */
export const DEAL_STATUSES = ['pending', 'completed', 'failed'];

/** Car availability. */
export const CAR_STATUSES = ['available', 'sold'];
