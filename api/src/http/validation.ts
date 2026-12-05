import { z } from 'zod';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_POLICY_REGEX,
  SUPPORTED_LANGUAGES,
  isAllowedPhone,
  normalizePhone,
} from '@shared';
import { AppError } from './errors.ts';

/** Validates input against a schema. Unknown keys are dropped. @throws AppError 400. */
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join(', ');
  throw new AppError(400, 'VALIDATION_ERROR', message || 'Invalid request');
}

/* ---------- fields shared by several routes ---------- */

export const PASSWORD_POLICY_MESSAGE = 'Password must be at least 8 characters with upper, lower, number, and symbol.';
export const PHONE_COUNTRY_MESSAGE = 'Only Israeli phone numbers (+972) are accepted.';
export const PHONE_FORMAT_MESSAGE = 'Invalid phone number. Use the international format, e.g. +972501234567.';

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Invalid email address'));

/** Accepts local Israeli and international forms; yields E.164. */
export const phone = z
  .string()
  .max(32)
  .transform((value, ctx) => {
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: PHONE_FORMAT_MESSAGE });
      return z.NEVER;
    }
    if (!isAllowedPhone(normalized)) {
      ctx.addIssue({ code: 'custom', message: PHONE_COUNTRY_MESSAGE });
      return z.NEVER;
    }
    return normalized;
  });

export const newPassword = z.string().max(PASSWORD_MAX_LENGTH).regex(PASSWORD_POLICY_REGEX, PASSWORD_POLICY_MESSAGE);
/** A password being checked, not chosen: only bounded, so old passwords still sign in. */
export const existingPassword = z.string().min(1).max(PASSWORD_MAX_LENGTH);

export const code = z.coerce
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Code must be 6 digits');

/** Angle brackets are removed so a name can never carry markup into an email or page. */
export const personName = z
  .string()
  .max(200)
  .transform((value) => value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1, 'Name is required').max(120));

export const language = z.enum(SUPPORTED_LANGUAGES);

export const uuid = z.uuid();
