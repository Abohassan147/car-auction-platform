import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { UNVERIFIED_ACCOUNT_TTL_HOURS } from '@shared';
import { AppError } from '../../http/errors.ts';
import { users } from '../../db/schema.ts';
import { clearSessionCookie, limit, requestMeta, requireUser, setSessionCookie } from '../../http/security.ts';
import {
  code,
  email,
  existingPassword,
  language,
  newPassword,
  parse,
  personName,
  phone,
} from '../../http/validation.ts';
import * as auth from './service.ts';
import type { AuthContext, AuthReply } from './service.ts';
import { revokeAllSessions, revokeSession, sessionCookieName, sessionCookieOptions } from './sessions.ts';
import * as twoFactor from './twoFactor.ts';

const schemas = {
  register: z.object({
    name: personName,
    email,
    password: newPassword,
    phone,
    language: language.optional(),
    // Nobody gets an account without agreeing to the terms it comes with.
    acceptTerms: z.literal(true, { error: 'You must accept the terms of use to register.' }),
  }),
  login: z.object({ email, password: existingPassword }),
  phoneOnly: z.object({ phone }),
  phoneWithCode: z.object({ phone, code }),
  emailOnly: z.object({ email }),
  emailWithCode: z.object({ email, code }),
  passwordReset: z.object({ email, code, newPassword }),
  // A six-digit code from the app, or a recovery code.
  twoFactor: z.object({ challenge: z.string().min(20).max(600), code: z.string().trim().min(6).max(20) }),
};

/** Routes under /api/auth. */
export function authRoutes(ctx: AuthContext) {
  /** Sends the body; a session issued by the handler goes into the cookie, never the body. */
  function send(reply: FastifyReply, result: AuthReply, status = 200) {
    if (result.session) {
      setSessionCookie(reply, ctx.env, result.session);
      // Signed in: the registration is finished and its cookie has no further use.
      void reply.clearCookie(registrationCookie, sessionCookieOptions(ctx.env));
    }
    if (result.registrationToken) setRegistration(reply, result.registrationToken);
    return reply.status(status).send(result.body);
  }

  /**
   * Kept by the browser that registered an account (or proved its password) until the
   * account is verified; the verification routes ask for it. Page scripts cannot read it.
   */
  const registrationCookie = `${sessionCookieName(ctx.env)}_reg`;
  const setRegistration = (reply: FastifyReply, token: string) =>
    void reply.setCookie(registrationCookie, token, {
      ...sessionCookieOptions(ctx.env),
      maxAge: UNVERIFIED_ACCOUNT_TTL_HOURS * 60 * 60,
    });
  const registrationOf = (request: FastifyRequest): string | undefined => request.cookies[registrationCookie];

  /**
   * Where a check is configured, the request must carry a token from the widget on
   * the page (`captchaToken`), and the token must be good.
   */
  async function requireHuman(request: FastifyRequest): Promise<void> {
    if (!ctx.captcha) return;
    const token = (request.body as { captchaToken?: unknown } | null)?.captchaToken;
    if (!(await ctx.captcha(typeof token === 'string' ? token : undefined, request.ip))) {
      throw new AppError(400, 'CAPTCHA_FAILED', 'Please confirm you are not a robot and try again.');
    }
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.post('/register', limit(10), async (request, reply) => {
      const body = parse(schemas.register, request.body);
      await requireHuman(request);
      return send(reply, await auth.register(ctx, body, requestMeta(request)), 201);
    });

    app.post('/login', limit(30), async (request, reply) => {
      const body = parse(schemas.login, request.body);
      await requireHuman(request);
      try {
        return send(reply, await auth.login(ctx, body, requestMeta(request)));
      } catch (error) {
        // The right password for an account still being verified: this browser may
        // now enter the codes.
        const token = (error as { registrationToken?: unknown }).registrationToken;
        if (typeof token === 'string') setRegistration(reply, token);
        throw error;
      }
    });

    // The second step of a sign-in, for an account with two-step sign-in on.
    app.post('/2fa/verify', limit(20), async (request, reply) =>
      send(reply, await twoFactor.completeSignIn(ctx, parse(schemas.twoFactor, request.body), requestMeta(request)))
    );

    app.post('/logout', async (request, reply) => {
      if (request.auth) await revokeSession(ctx.db, request.auth.sessionId);
      clearSessionCookie(reply, ctx.env);
      return { ok: true };
    });

    // Signs every device out, this one included.
    app.post('/logout-all', async (request, reply) => {
      const user = requireUser(request);
      await revokeAllSessions(ctx.db, user.id);
      clearSessionCookie(reply, ctx.env);
      return { ok: true };
    });

    // Records that the signed-in user accepts the terms in force. Asked for after the
    // terms change; the version and the time are kept with the account.
    app.post('/terms/accept', limit(10), async (request) => {
      const user = requireUser(request);
      const [updated] = await ctx.db
        .update(users)
        .set({ termsAcceptedAt: new Date(), termsVersion: ctx.env.TERMS_VERSION })
        .where(eq(users.id, user.id))
        .returning();
      return { user: auth.toPublicUser(updated ?? user, ctx.media) };
    });

    // The cookie is not readable by page scripts, so this is how the client learns
    // whether it is signed in. Anonymous is an ordinary answer, not an error.
    app.get('/me', async (request) => {
      if (!request.auth) return { user: null };
      const user = auth.toPublicUser(requireUser(request), ctx.media);
      // An administrator who still has to set up two-step sign-in is told so; the
      // page sends them to do it.
      return request.adminPending ? { user: { ...user, role: 'admin', twoFactorRequired: true } } : { user };
    });

    app.post('/phone/request', limit(5), async (request, reply) => {
      const body = parse(schemas.phoneOnly, request.body);
      await requireHuman(request);
      return send(reply, await auth.requestPhoneLogin(ctx, body.phone, requestMeta(request)));
    });

    app.post('/phone/verify', limit(10), async (request, reply) =>
      send(reply, await auth.verifyPhoneLogin(ctx, parse(schemas.phoneWithCode, request.body), requestMeta(request)))
    );

    app.post('/verify-email', limit(5), async (request, reply) =>
      send(
        reply,
        await auth.verifyEmail(
          ctx,
          parse(schemas.emailWithCode, request.body),
          requestMeta(request),
          registrationOf(request)
        )
      )
    );

    app.post('/resend-verification', limit(5), async (request, reply) => {
      const body = parse(schemas.emailOnly, request.body);
      return send(reply, await auth.resendVerification(ctx, body.email, requestMeta(request), registrationOf(request)));
    });

    app.post('/verify-phone', limit(5), async (request, reply) =>
      send(
        reply,
        await auth.verifyPhone(
          ctx,
          parse(schemas.emailWithCode, request.body),
          requestMeta(request),
          registrationOf(request)
        )
      )
    );

    app.post('/resend-phone-verification', limit(5), async (request, reply) => {
      const body = parse(schemas.emailOnly, request.body);
      return send(
        reply,
        await auth.resendPhoneVerification(ctx, body.email, requestMeta(request), registrationOf(request))
      );
    });

    app.post('/password/forgot', limit(10), async (request, reply) => {
      const body = parse(schemas.emailOnly, request.body);
      await requireHuman(request);
      return send(reply, await auth.requestPasswordReset(ctx, body.email, requestMeta(request)));
    });

    app.post('/password/reset', limit(10), async (request, reply) =>
      send(reply, await auth.resetPassword(ctx, parse(schemas.passwordReset, request.body)))
    );
  };
}
