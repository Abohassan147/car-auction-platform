import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.ts';
import { limit, requestMeta, requireUser, setSessionCookie } from '../../http/security.ts';
import { code, email, existingPassword, language, newPassword, parse, phone } from '../../http/validation.ts';
import type { AuthContext, AuthReply } from '../auth/service.ts';
import * as twoFactor from '../auth/twoFactor.ts';
import * as account from './service.ts';

const schemas = {
  emailChange: z.object({ newEmail: email, currentPassword: existingPassword }),
  passwordChange: z.object({ currentPassword: existingPassword, newPassword }),
  phoneChange: z.object({ phone, currentPassword: existingPassword }),
  code: z.object({ code }),
  preferences: z.object({
    preferredLanguage: language.optional(),
    emailNotifications: z.boolean().optional(),
    smsNotifications: z.boolean().optional(),
  }),
};

/** Routes under /api/account. All of them need a signed-in user. */
export function accountRoutes(ctx: AuthContext) {
  function send(reply: FastifyReply, result: AuthReply) {
    if (result.session) setSessionCookie(reply, ctx.env, result.session);
    return reply.send(result.body);
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    // Each "request" route sends a message and checks the current password, so it is
    // limited tightly per user: three tries in fifteen minutes.
    app.post('/email/request', limit(3, 15), async (request, reply) => {
      const user = requireUser(request);
      return send(reply, await account.requestEmailChange(ctx, user, parse(schemas.emailChange, request.body)));
    });

    app.post('/email/verify', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const body = parse(schemas.code, request.body);
      return send(reply, await account.verifyEmailChange(ctx, user, body.code, requestMeta(request)));
    });

    app.post('/password/request', limit(3, 15), async (request, reply) => {
      const user = requireUser(request);
      return send(reply, await account.requestPasswordChange(ctx, user, parse(schemas.passwordChange, request.body)));
    });

    app.post('/password/verify', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const body = parse(schemas.code, request.body);
      return send(reply, await account.verifyPasswordChange(ctx, user, body.code, requestMeta(request)));
    });

    app.post('/phone/request', limit(3, 15), async (request, reply) => {
      const user = requireUser(request);
      return send(reply, await account.requestPhoneChange(ctx, user, parse(schemas.phoneChange, request.body)));
    });

    app.post('/phone/verify', limit(10), async (request, reply) => {
      const user = requireUser(request);
      const body = parse(schemas.code, request.body);
      return send(reply, await account.verifyPhoneChange(ctx, user, body.code));
    });

    /* ---------- two-step sign-in ---------- */

    app.get('/2fa', async (request) => {
      const user = requireUser(request);
      return {
        enabled: user.totpEnabledAt !== null,
        // Administrators have to; everyone else may.
        required: request.adminPending,
        // An administrator cannot take it off where administrators must have it.
        mustStayOn: user.role === 'admin' && request.server.adminTwoFactorRequired,
        recoveryCodesLeft: user.totpEnabledAt ? await twoFactor.recoveryCodesLeft(ctx, user.id) : 0,
      };
    });

    app.post('/2fa/setup', limit(5, 15), async (request) => {
      const user = requireUser(request);
      const body = parse(z.object({ currentPassword: existingPassword }), request.body);
      return twoFactor.beginSetup(ctx, user, body.currentPassword);
    });

    app.post('/2fa/enable', limit(10, 15), async (request) => {
      const user = requireUser(request);
      const body = parse(schemas.code, request.body);
      return twoFactor.enable(ctx, user, body.code, request.auth!.sessionId);
    });

    app.post('/2fa/disable', limit(5, 15), async (request) => {
      const user = requireUser(request);
      const body = parse(
        z.object({ currentPassword: existingPassword, code: z.string().trim().min(6).max(20) }),
        request.body
      );
      // Where administrators must have it, an administrator cannot take it off: the
      // account would be open to whoever knows the password until it is set up again.
      if (user.role === 'admin' && request.server.adminTwoFactorRequired) {
        throw new AppError(409, 'TWO_FACTOR_REQUIRED', 'Administrators must keep two-step sign-in on.');
      }
      await twoFactor.disable(ctx, user, body.currentPassword, body.code);
      return { ok: true };
    });

    app.get('/preferences', async (request, reply) =>
      send(reply, await account.getPreferences(ctx, requireUser(request)))
    );

    app.put('/preferences', async (request, reply) => {
      const user = requireUser(request);
      return send(reply, await account.updatePreferences(ctx, user, parse(schemas.preferences, request.body)));
    });
  };
}
