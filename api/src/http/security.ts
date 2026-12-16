/**
 * Request-level security that applies to every route: who is asking (session
 * cookie), cross-site request forgery protection, and the maintenance switch.
 */
import cookie from '@fastify/cookie';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { UserRole } from '@shared';
import { adminTwoFactorRequired, allowedOrigins, type Env } from '../config/env.ts';
import type { Db } from '../db/client.ts';
import { systemConfig, type User } from '../db/schema.ts';
import {
  resolveSession,
  sessionCookieName,
  sessionCookieOptions,
  type IssuedSession,
  type RequestMeta,
  type ResolvedSession,
} from '../modules/auth/sessions.ts';
import { limitKeyOf } from './address.ts';
import { AppError } from './errors.ts';

declare module 'fastify' {
  interface FastifyInstance {
    /** True when administrators must have two-step sign-in on. */
    adminTwoFactorRequired: boolean;
    /** The version of the terms of use in force. */
    termsVersion: string;
  }
  interface FastifyRequest {
    /** The signed-in session, or null for an anonymous request. */
    auth: ResolvedSession | null;
    /**
     * True for an administrator who must turn on two-step sign-in first. Until then
     * the request runs as an ordinary user everywhere: `auth.user.role` says 'user'.
     */
    adminPending: boolean;
  }
}

export interface SecurityOptions {
  env: Env;
  db: Db;
  /** How long the maintenance flag is cached per process. */
  systemConfigTtlMs?: number;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Paths that stay reachable in maintenance mode, so an admin can sign in and switch it off. */
const ALWAYS_OPEN_PREFIXES = ['/health', '/api/auth/', '/api/admin/', '/api/policy'];

export async function installSecurity(app: FastifyInstance, { env, db, systemConfigTtlMs = 5_000 }: SecurityOptions) {
  const cookieName = sessionCookieName(env);
  const origins = allowedOrigins(env);

  await app.register(cookie);
  app.decorateRequest('auth', null);
  app.decorateRequest('adminPending', false);
  app.decorate('adminTwoFactorRequired', adminTwoFactorRequired(env));
  app.decorate('termsVersion', env.TERMS_VERSION);

  // Cross-site request forgery. The session cookie is sent by the browser on its own,
  // so a state-changing request must also prove which page made it. Browsers attach
  // Origin to every such request and page scripts cannot forge it.
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (!origins.includes(origin)) throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed');
      return;
    }
    // No Origin means this is not a browser page. That is fine for a client holding
    // no session, but a cookie must never be accepted that way.
    if (request.cookies[cookieName]) {
      throw new AppError(403, 'ORIGIN_REQUIRED', 'Request origin is required');
    }
  });

  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[cookieName];
    if (!token) return;
    request.auth = await resolveSession(db, token);
    // Drop a cookie that no longer maps to a session, so the browser stops sending it.
    if (!request.auth) void reply.clearCookie(cookieName, sessionCookieOptions(env));
    // An administrator's password alone is not enough to run the marketplace. Without
    // the second step the session has none of the administrator's powers, on any route.
    const signedIn = request.auth?.user;
    if (signedIn?.role === 'admin' && app.adminTwoFactorRequired && !signedIn.totpEnabledAt) {
      request.adminPending = true;
      request.auth = { ...request.auth!, user: { ...signedIn, role: 'user' } };
    }
  });

  let cached: { maintenance: boolean; at: number } | undefined;
  async function maintenanceMode(): Promise<boolean> {
    if (cached && Date.now() - cached.at < systemConfigTtlMs) return cached.maintenance;
    const [row] = await db
      .select({ maintenance: systemConfig.maintenanceMode })
      .from(systemConfig)
      .where(sql`${systemConfig.id} = 1`);
    cached = { maintenance: row?.maintenance ?? false, at: Date.now() };
    return cached.maintenance;
  }

  app.addHook('onRequest', async (request, reply) => {
    if (ALWAYS_OPEN_PREFIXES.some((prefix) => request.url.startsWith(prefix))) return;
    if (!(await maintenanceMode())) return;
    if (request.auth?.user.role === 'admin') return;
    void reply.header('retry-after', '600');
    throw new AppError(
      503,
      'MAINTENANCE_MODE',
      'The platform is temporarily down for maintenance. Please try again shortly.'
    );
  });
}

/**
 * An administrator with all of the tools. The ones that change who can do what, or
 * how the whole site behaves, ask for this instead of `requireRole(request, 'admin')`.
 * @throws AppError 403 OWNER_ONLY for a staff administrator.
 */
export function requireOwner(request: FastifyRequest): User {
  const user = requireRole(request, 'admin');
  if (user.adminLevel !== 'owner') {
    throw new AppError(403, 'OWNER_ONLY', 'This needs an administrator with full access.');
  }
  return user;
}

/**
 * Refuses a user who has not accepted the terms in force. An account accepts the terms
 * when it registers; after the terms change, it is asked again before it bids or
 * lists. Administrators act for the site and are not asked.
 * @throws AppError 403 TERMS_NOT_ACCEPTED
 */
export function requireCurrentTerms(request: FastifyRequest, user: User): void {
  if (user.role === 'admin' || user.termsVersion === request.server.termsVersion) return;
  throw new AppError(403, 'TERMS_NOT_ACCEPTED', 'The terms of use have changed. Accept the new version to continue.');
}

/** The signed-in user. @throws AppError 401 when anonymous, 403 when banned. */
export function requireUser(request: FastifyRequest): User {
  const user = request.auth?.user;
  if (!user) throw new AppError(401, 'UNAUTHORIZED', 'Unauthorized');
  if (user.status === 'BANNED') {
    throw new AppError(403, 'ACCOUNT_BANNED', 'Your account is banned and cannot access the system.');
  }
  return user;
}

/** The signed-in user, who must hold one of the roles. */
export function requireRole(request: FastifyRequest, ...roles: UserRole[]): User {
  const user = requireUser(request);
  if (!roles.includes(user.role)) {
    // An administrator who has not set up two-step sign-in is told what is missing.
    if (request.adminPending && roles.includes('admin')) {
      throw new AppError(403, 'TWO_FACTOR_REQUIRED', 'Turn on two-step sign-in to use the administrator tools.');
    }
    throw new AppError(403, 'FORBIDDEN', 'Insufficient role');
  }
  return user;
}

/**
 * The signed-in user, who must be allowed to trade. Suspended accounts and accounts
 * held by the risk engine can sign in and browse, but not bid or list.
 */
export function requireActiveUser(request: FastifyRequest): User {
  const user = requireUser(request);
  if (user.status !== 'ACTIVE') {
    throw new AppError(
      403,
      'ACCOUNT_RESTRICTED',
      'Your account is restricted. You cannot use this feature until an administrator reactivates it.'
    );
  }
  return user;
}

/**
 * The signed-in user, who must be allowed to trade and have confirmed both their email
 * and their phone. Required to list a car or open an auction.
 */
export function requireVerifiedTrader(request: FastifyRequest): User {
  const user = requireActiveUser(request);
  if (!user.isEmailVerified || !user.isPhoneVerified) {
    throw new AppError(403, 'ACCOUNT_NOT_VERIFIED', 'Verify your email and phone number first.');
  }
  return user;
}

/** The id a browser made up for itself and sends as X-Device-Id. Anything else is ignored. */
export function deviceIdOf(request: FastifyRequest): string | undefined {
  const raw = request.headers['x-device-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value !== undefined && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : undefined;
}

export function requestMeta(request: FastifyRequest): RequestMeta {
  return { ip: request.ip, userAgent: request.headers['user-agent'], deviceId: deviceIdOf(request) };
}

export function setSessionCookie(reply: FastifyReply, env: Env, session: IssuedSession): void {
  void reply.setCookie(sessionCookieName(env), session.token, {
    ...sessionCookieOptions(env),
    expires: session.expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply, env: Env): void {
  void reply.clearCookie(sessionCookieName(env), sessionCookieOptions(env));
}

/**
 * Per-route request limit, counted per signed-in user when there is one and per
 * address otherwise. Has no effect when the rate-limit plugin is not registered.
 */
export function limit(max: number, minutes = 1) {
  return {
    config: {
      rateLimit: {
        max,
        timeWindow: minutes * 60_000,
        keyGenerator: (request: FastifyRequest) =>
          request.auth ? `user:${request.auth.user.id}` : limitKeyOf(request.ip),
      },
    },
  };
}
