import Joi from 'joi';
import createError from 'http-errors';
import { MAX_LISTING_IMAGES, MAX_TICKET_ATTACHMENTS } from '../constants/auctionPolicy.js';
import { PASSWORD_POLICY_MESSAGE, PASSWORD_POLICY_REGEX } from '../constants/security.js';
import { AUCTION_STATUSES, TICKET_STATUSES, TICKET_TYPES, USER_ROLES, USER_STATUSES } from '../constants/enums.js';
import { SUPPORTED_LANGUAGES } from '../constants/languages.js';
import { AUCTION_SORT_VALUES } from '../services/auctionQuery.js';
import { PHONE_FORMAT_MESSAGE, PHONE_REGEX } from '../utils/phone.js';

/**
 * Converts a Joi validation error into a user-facing message plus a stable code.
 * Media errors (missing or malformed upload entries on createAuction) collapse into
 * one message and one of two codes the client translates; everything else is the Joi
 * messages joined, with the quotes Joi puts around field names removed.
 * @param {import('joi').ValidationError} error - The Joi validation error.
 * @returns {{ message: string, code: string }} A friendly message and error code.
 */
export function formatValidationError(error) {
  const details = error.details || [];
  const mediaDetails = details.filter((d) => d.path[0] === 'media');

  if (mediaDetails.length && mediaDetails.length === details.length) {
    const missingKey = mediaDetails.some((d) => d.path.includes('key') && d.type === 'any.required');
    return missingKey
      ? { message: 'Image upload failed. Please try uploading images again.', code: 'VALIDATION_MEDIA_KEY_REQUIRED' }
      : { message: 'Failed to upload images. Please try uploading them again using the upload button.', code: 'VALIDATION_MEDIA_REQUIRED' };
  }

  const message = details.map((detail) => detail.message.replace(/"/g, '')).join(', ');
  return { message: message || 'Invalid request', code: 'VALIDATION_ERROR' };
}

/**
 * Builds a middleware that validates req.body against a Joi schema (unknown keys
 * stripped). On failure forwards a 400 error with a friendly message/code; on
 * success replaces req.body with the sanitized value.
 * @param {import('joi').Schema} schema - The Joi schema for the request body.
 * @returns {import('express').RequestHandler} The body-validation middleware.
 */
export function validate(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body || {}, { abortEarly: false, stripUnknown: true });
    if (error) {
      const formattedError = formatValidationError(error);
      const validationError = createError(400, formattedError.message);
      validationError.code = formattedError.code;
      return next(validationError);
    }
    req.body = value;
    next();
  };
}

/**
 * Builds a middleware that validates req.query against a Joi schema (unknown keys
 * stripped). On failure forwards a 400 error; on success replaces req.query with the
 * sanitized value.
 * @param {import('joi').Schema} schema - The Joi schema for the query string.
 * @returns {import('express').RequestHandler} The query-validation middleware.
 */
export function validateQuery(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.query, { abortEarly: false, stripUnknown: true });
    if (error) {
      const messages = error.details.map((detail) => detail.message).join(', ');
      return next(createError(400, `Invalid query parameters: ${messages}`));
    }
    req.query = value;
    next();
  };
}

/* ---------- Reusable field schemas ---------- */

const objectId = Joi.string().hex().length(24);
const email = Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(254);
const phone = Joi.string().trim().max(32);
const password = Joi.string().max(128).pattern(PASSWORD_POLICY_REGEX).messages({ 'string.pattern.base': PASSWORD_POLICY_MESSAGE });
const code = Joi.string().trim().max(16);
const shortText = (max) => Joi.string().trim().max(max);
/** A data URL or raw base64 payload; the controller decodes and measures it. */
const base64File = Joi.string().max(15 * 1024 * 1024);
const contentType = Joi.string().trim().max(100);
const imageList = Joi.array().items(Joi.string().max(512)).max(MAX_LISTING_IMAGES);

/**
 * Joi schemas for request validation, keyed by use case. Every write endpoint runs
 * one of these before its controller, so the controllers no longer re-check that
 * required fields are present.
 */
export const schemas = {
  /* ----- auth ----- */
  register: Joi.object({
    name: shortText(120).required(),
    email: email.required(),
    password: password.required(),
    phone: phone.required(),
  }),
  login: Joi.object({
    email: email.required(),
    password: Joi.string().max(128).required(),
  }),
  phoneLoginRequest: Joi.object({ phone: phone.required() }),
  phoneLoginVerify: Joi.object({ phone: phone.required(), code: code.required() }),
  emailWithCode: Joi.object({ email: email.required(), code: code.required() }),
  emailOnly: Joi.object({ email: email.required() }),
  passwordReset: Joi.object({
    email: email.required(),
    code: code.required(),
    newPassword: password.required(),
  }),

  /* ----- account settings ----- */
  emailChangeRequest: Joi.object({
    newEmail: email.required(),
    currentPassword: Joi.string().max(128).required(),
  }),
  verificationCode: Joi.object({ code: code.required() }),
    passwordChangeRequest: Joi.object({
    currentPassword: Joi.string().max(128).required(),
    newPassword: password.required(),
  }),
  phoneVerificationRequest: Joi.object({ phone: phone.required() }),
  preferences: Joi.object({
    preferredLanguage: Joi.string().trim().lowercase().valid(...SUPPORTED_LANGUAGES).optional(),
  }),
  profilePicture: Joi.object({
    file: base64File.required(),
    contentType: contentType.optional(),
  }),

  /* ----- media ----- */
  mediaUpload: Joi.object({
    file: base64File.required(),
    contentType: contentType.optional(),
    keyPrefix: Joi.string().pattern(/^[a-zA-Z0-9_-]{1,40}$/).default('uploads'),
  }),

  /* ----- listings ----- */
  createAuction: Joi.object({
    carId: objectId.required(),
    startsAt: Joi.date().iso().optional(),
    // The min(startsAt) rule only applies when startsAt was sent; with a bare
    // Joi.ref the schema rejected every body that omitted startsAt (the controller
    // defaults it to "now"), so sending endsAt alone always failed with 400.
    endsAt: Joi.date()
      .iso()
      .when('startsAt', {
        is: Joi.exist(),
        then: Joi.date().iso().min(Joi.ref('startsAt')),
      })
      .optional(),
    startPrice: Joi.number().positive().required(),
    media: Joi.array().items(
      Joi.object({
        type: Joi.string().valid('image', 'video').default('image'),
        key: Joi.string().required(),
        url: Joi.string().uri().optional(),
        expiresAt: Joi.date().optional(),
        cover: Joi.boolean().default(false),
      })
    ).max(MAX_LISTING_IMAGES).optional(),
  }),

  placeBid: Joi.object({
    auctionId: objectId.required(),
    amount: Joi.number().positive().required(),
  }),

  createCar: Joi.object({
    plateNumber: Joi.string().required(),
    vin: Joi.string().optional().allow(''),
    make: Joi.string().required(),
    model: Joi.string().required(),
    year: Joi.number().integer().min(1900).max(new Date().getFullYear() + 1).required(),
    mileage: Joi.number().min(0).default(0),
    color: Joi.string().optional().allow(''),
    fuelType: Joi.string().optional().allow(''),
    hand: Joi.number().integer().min(0).empty('').optional(),
    kinuyMishari: Joi.string().optional().allow(''),
    description: Joi.string().max(5000).allow('').default(''),
    categoryId: objectId.required(),
    isDamaged: Joi.boolean().default(false),
    governmentalMeta: Joi.object({
      ownership: Joi.string().optional().allow(''),
      licenseValidUntil: Joi.string().optional().allow(''),
    }).optional(),
    // Allow either full URLs or CDN object keys for images
    images: imageList.optional(),
  }),

  // Owners may only touch these two; admins get the wider set in updateCar.
  updateCar: Joi.object({
    description: Joi.string().max(5000).allow('').optional(),
    images: imageList.optional(),
    plateNumber: Joi.string().optional(),
    vin: Joi.string().allow('').optional(),
    make: Joi.string().optional(),
    model: Joi.string().optional(),
    year: Joi.number().integer().min(1900).max(new Date().getFullYear() + 1).optional(),
    mileage: Joi.number().min(0).optional(),
    color: Joi.string().allow('').optional(),
    fuelType: Joi.string().allow('').optional(),
    hand: Joi.number().integer().min(0).empty('').optional(),
    kinuyMishari: Joi.string().allow('').optional(),
    categoryId: objectId.optional(),
    isDamaged: Joi.boolean().optional(),
    status: Joi.string().valid('available', 'sold').optional(),
  }),

  // Query parameters validation for auctions list
  auctionQuery: Joi.object({
    status: Joi.string().valid(...AUCTION_STATUSES).optional(),
    q: Joi.string().max(100).optional(),
    sort: Joi.string().valid(...AUCTION_SORT_VALUES).optional(),
    category: objectId.optional(),
    minPrice: Joi.number().min(0).optional(),
    maxPrice: Joi.number().min(0).optional(),
    page: Joi.number().integer().min(1).optional(),
    limit: Joi.number().integer().min(1).max(100).optional(),
  }),

  /* ----- tickets ----- */
  createTicket: Joi.object({
    auctionId: objectId.optional().allow(null, ''),
    carId: objectId.optional().allow(null, ''),
    reason: Joi.string().trim().min(1).max(5000).required(),
    type: Joi.string().valid(...TICKET_TYPES).required(),
    attachments: Joi.array().items(Joi.alternatives().try(Joi.string().max(200), Joi.object({ key: Joi.string().max(200) }))).max(MAX_TICKET_ATTACHMENTS).optional(),
  }),
  ticketReply: Joi.object({ message: Joi.string().trim().min(1).max(5000).required() }),

  /* ----- messages ----- */
  createMessage: Joi.object({
    text: Joi.string().trim().min(1).max(5000).required(),
    carId: objectId.optional().allow(null, ''),
    auctionId: objectId.optional().allow(null, ''),
    context: objectId.optional().allow(null, ''),
  }),

  /* ----- admin ----- */
  adminUpdateUser: Joi.object({
    role: Joi.string().valid(...USER_ROLES).optional(),
    status: Joi.string().valid(...USER_STATUSES).optional(),
    statusReason: Joi.string().allow('').max(500).optional(),
    name: shortText(120).optional(),
    // Same E.164 rule the account flows enforce; '' or null clears the number.
    phone: Joi.string().trim().pattern(PHONE_REGEX).allow('', null).optional()
      .messages({ 'string.pattern.base': PHONE_FORMAT_MESSAGE }),
  }),
  adminSuspendAuction: Joi.object({
    isSuspended: Joi.boolean().required(),
    reason: Joi.string().allow('').max(500).optional(),
  }),
  adminSystemConfig: Joi.object({
    auctionsPaused: Joi.boolean().optional(),
    maintenanceMode: Joi.boolean().optional(),
    settings: Joi.object().unknown(true).optional(),
  }),
  adminTicketReply: Joi.object({
    message: Joi.string().allow('').max(5000).optional(),
    internalNote: Joi.string().allow('').max(5000).optional(),
  }),
  adminTicketStatus: Joi.object({
    status: Joi.string().valid(...TICKET_STATUSES).required(),
    resolutionNote: Joi.string().allow('').max(5000).optional(),
  }),
  category: Joi.object({
    name: shortText(120).required(),
    slug: shortText(120).required(),
    description: Joi.string().allow('').max(1000).optional(),
  }),
  categoryUpdate: Joi.object({
    name: shortText(120).optional(),
    slug: shortText(120).optional(),
    description: Joi.string().allow('').max(1000).optional(),
  }),
};
