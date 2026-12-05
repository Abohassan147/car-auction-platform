/**
 * Changes a signed-in user makes to their own account. Anything that changes how the
 * account is signed in to (email, password, phone) asks for the current password and
 * then for a code sent to the address or number being confirmed.
 */
import { eq } from 'drizzle-orm';
import type { Language } from '@shared';
import { users, type User } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { assertResendCooldown, consumeCode, findCode, issueCode, restoreCode } from '../auth/codes.ts';
import { codeEmail, noticeEmail, smsText } from '../auth/messages.ts';
import { hashPassword, verifyPassword } from '../auth/passwords.ts';
import { confirmPhone, isEmailTaken, isPhoneTaken, type AuthContext, type AuthReply } from '../auth/service.ts';
import { createSession, revokeAllSessions, type RequestMeta } from '../auth/sessions.ts';

async function assertCurrentPassword(user: User, currentPassword: string): Promise<void> {
  if (!(await verifyPassword(user.passwordHash, currentPassword))) {
    throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
  }
}

const userScope = (user: User) => `user:${user.id}`;

function notifyLater(ctx: AuthContext, what: string, send: () => Promise<void>): void {
  send().catch(() => ctx.log.warn({ what }, 'security notice was not sent'));
}

/* ---------- email ---------- */

export async function requestEmailChange(
  ctx: AuthContext,
  user: User,
  input: { newEmail: string; currentPassword: string }
): Promise<AuthReply> {
  if (input.newEmail === user.email) {
    throw new AppError(400, 'SAME_EMAIL', 'New email must be different from current email');
  }
  await assertCurrentPassword(user, input.currentPassword);
  if (await isEmailTaken(ctx.db, input.newEmail, user.id)) {
    throw new AppError(409, 'EMAIL_IN_USE', 'Email is already in use');
  }

  const previous = await findCode(ctx.db, user.id, 'email_change');
  const code = await issueCode(ctx.db, {
    userId: user.id,
    purpose: 'email_change',
    target: input.newEmail,
    secret: ctx.env.AUTH_SECRET,
  });
  try {
    await ctx.delivery.email(userScope(user), codeEmail('email_change', user.preferredLanguage, input.newEmail, code));
  } catch (error) {
    await restoreCode(ctx.db, previous, user.id, 'email_change');
    throw error;
  }
  return { body: { message: 'Verification code sent to the new email address' } };
}

export async function verifyEmailChange(
  ctx: AuthContext,
  user: User,
  code: string,
  meta: RequestMeta
): Promise<AuthReply> {
  const used = await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'email_change',
    code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: 'No pending email change request',
  });
  const newEmail = used.target;
  if (!newEmail) throw new AppError(400, 'NO_PENDING_CODE', 'No pending email change request');

  let session;
  try {
    session = await ctx.db.transaction(async (tx) => {
      await tx.update(users).set({ email: newEmail }).where(eq(users.id, user.id));
      // Sessions opened under the old address end; this one continues on a new token.
      const tokenVersion = await revokeAllSessions(tx, user.id);
      return createSession(tx, { id: user.id, tokenVersion }, meta);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'users_email_key')) {
      throw new AppError(409, 'EMAIL_IN_USE', 'Email is already in use. Request a new change with a different email.');
    }
    throw error;
  }

  // The old address is told, so a takeover through this flow does not go unnoticed.
  notifyLater(ctx, 'email-changed notice', () =>
    ctx.delivery.email(userScope(user), noticeEmail('email_changed', user.preferredLanguage, user.email))
  );
  return { body: { message: 'Email updated successfully', email: newEmail }, session };
}

/* ---------- password ---------- */

export async function requestPasswordChange(
  ctx: AuthContext,
  user: User,
  input: { currentPassword: string; newPassword: string }
): Promise<AuthReply> {
  await assertCurrentPassword(user, input.currentPassword);
  if (input.newPassword === input.currentPassword) {
    throw new AppError(400, 'SAME_PASSWORD', 'New password must be different from the current password');
  }

  const previous = await findCode(ctx.db, user.id, 'password_change');
  const code = await issueCode(ctx.db, {
    userId: user.id,
    purpose: 'password_change',
    newPasswordHash: await hashPassword(input.newPassword),
    secret: ctx.env.AUTH_SECRET,
  });
  try {
    await ctx.delivery.email(userScope(user), codeEmail('password_change', user.preferredLanguage, user.email, code));
  } catch (error) {
    await restoreCode(ctx.db, previous, user.id, 'password_change');
    throw error;
  }
  return { body: { message: 'Verification code sent to your email' } };
}

export async function verifyPasswordChange(
  ctx: AuthContext,
  user: User,
  code: string,
  meta: RequestMeta
): Promise<AuthReply> {
  const used = await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'password_change',
    code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: 'No pending password change request',
  });
  const passwordHash = used.newPasswordHash;
  if (!passwordHash) throw new AppError(400, 'NO_PENDING_CODE', 'No pending password change request');

  const session = await ctx.db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    // A stolen session must not outlive the password it came with.
    const tokenVersion = await revokeAllSessions(tx, user.id);
    return createSession(tx, { id: user.id, tokenVersion }, meta);
  });

  notifyLater(ctx, 'password-changed notice', () =>
    ctx.delivery.email(userScope(user), noticeEmail('password_changed', user.preferredLanguage, user.email))
  );
  return { body: { message: 'Password updated successfully' }, session };
}

/* ---------- phone ---------- */

export async function requestPhoneChange(
  ctx: AuthContext,
  user: User,
  input: { phone: string; currentPassword: string }
): Promise<AuthReply> {
  if (user.phone === input.phone && user.isPhoneVerified) {
    throw new AppError(400, 'PHONE_ALREADY_VERIFIED', 'Phone number already verified');
  }
  // The phone is a way to sign in (SMS code), so changing it needs the password too.
  await assertCurrentPassword(user, input.currentPassword);
  if (await isPhoneTaken(ctx.db, input.phone, user.id)) {
    throw new AppError(409, 'PHONE_IN_USE', 'Phone number is already in use');
  }

  const previous = await findCode(ctx.db, user.id, 'phone_verify');
  assertResendCooldown(previous?.lastSentAt);
  // The verified number stays on the account until the new one is confirmed, so a
  // failed SMS never costs the user their phone login.
  const code = await issueCode(ctx.db, {
    userId: user.id,
    purpose: 'phone_verify',
    target: input.phone,
    secret: ctx.env.AUTH_SECRET,
  });
  try {
    await ctx.delivery.sms(userScope(user), input.phone, smsText('phone_verify', user.preferredLanguage, code));
  } catch (error) {
    await restoreCode(ctx.db, previous, user.id, 'phone_verify');
    throw error;
  }
  return { body: { message: 'Verification code sent to your phone.' } };
}

export async function verifyPhoneChange(ctx: AuthContext, user: User, code: string): Promise<AuthReply> {
  const used = await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'phone_verify',
    code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: 'No pending phone verification request',
  });
  const updated = await confirmPhone(ctx.db, user.id, used.target);
  return { body: { message: 'Phone number verified successfully', phone: updated.phone } };
}

/* ---------- preferences ---------- */

export async function getPreferences(ctx: AuthContext, user: User): Promise<AuthReply> {
  const pending = await findCode(ctx.db, user.id, 'phone_verify');
  return {
    body: {
      preferredLanguage: user.preferredLanguage,
      emailNotifications: user.emailNotifications,
      smsNotifications: user.smsNotifications,
      phone: user.phone,
      isPhoneVerified: user.isPhoneVerified,
      pendingPhone: pending?.target ?? null,
    },
  };
}

export async function updatePreferences(
  ctx: AuthContext,
  user: User,
  input: { preferredLanguage?: Language; emailNotifications?: boolean; smsNotifications?: boolean }
): Promise<AuthReply> {
  const next = {
    preferredLanguage: input.preferredLanguage ?? user.preferredLanguage,
    // Whether to hear about auctions and deals. Codes for signing in are sent regardless.
    emailNotifications: input.emailNotifications ?? user.emailNotifications,
    smsNotifications: input.smsNotifications ?? user.smsNotifications,
  };
  if (
    next.preferredLanguage !== user.preferredLanguage ||
    next.emailNotifications !== user.emailNotifications ||
    next.smsNotifications !== user.smsNotifications
  ) {
    await ctx.db.update(users).set(next).where(eq(users.id, user.id));
  }
  return { body: { message: 'Preferences updated', ...next } };
}
