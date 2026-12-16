import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { allowedOrigins, mediaBaseUrl, type Env } from './config/env.ts';
import type { Db } from './db/client.ts';
import { AppError } from './http/errors.ts';
import { installSecurity } from './http/security.ts';
import { accountRoutes } from './modules/account/routes.ts';
import { adminRoutes } from './modules/admin/routes.ts';
import { adminAuctionRoutes, auctionRoutes } from './modules/auctions/routes.ts';
import { createDelivery, createMailDomainCheck, type MailDomainCheck } from './modules/auth/delivery.ts';
import { authRoutes } from './modules/auth/routes.ts';
import type { AuthContext } from './modules/auth/service.ts';
import { bidRoutes } from './modules/bids/routes.ts';
import { carRoutes } from './modules/cars/routes.ts';
import { catalogRoutes } from './modules/catalog/routes.ts';
import type { MarketContext } from './modules/context.ts';
import { meRoutes } from './modules/me/routes.ts';
import { messageRoutes } from './modules/messages/routes.ts';
import type { NotifierDeps } from './modules/notifications/queue.ts';
import { mediaRoutes } from './modules/media/routes.ts';
import { createMediaResolver, type UploadsContext } from './modules/media/uploads.ts';
import type { DocumentReader } from './services/documentReader.ts';
import { dataKeyFrom } from './services/encryptedStorage.ts';
import { adminMoneyRoutes, auctionMoneyRoutes, dealRoutes, paymentRoutes } from './modules/money/routes.ts';
import { publicRoutes } from './modules/public/routes.ts';
import { riskRoutes } from './modules/risk/routes.ts';
import { ticketRoutes } from './modules/tickets/routes.ts';
import { verificationRoutes } from './modules/verification/routes.ts';
import { startRealtime, type RealtimeOptions } from './realtime/index.ts';
import { withApiLog } from './services/apiLog.ts';
import { createCaptchaCheck, type CaptchaCheck } from './services/captcha.ts';
import { createMailer, type Mailer } from './services/mailer.ts';
import type { MediaResolver } from './services/media.ts';
import { createObjectStorage, type ObjectStorage } from './services/storage.ts';
import { createPaymentProvider, type PaymentProvider } from './services/payments.ts';
import { createPlateRegistry, type PlateRegistry } from './services/plateRegistry.ts';
import { createSmsSender, type SmsSender } from './services/sms.ts';

declare module 'fastify' {
  interface FastifyInstance {
    /** The payment provider the routes use, for the timed jobs to share. */
    payments: PaymentProvider | null;
    /** Uploaded files, for the timed jobs to share. */
    uploads: UploadsContext;
    /** What the job that sends emails and texts needs. */
    notifier: NotifierDeps;
  }
}

export interface AppDeps {
  env: Env;
  db: Db;
  /** Replaceable so tests can capture messages instead of sending them. */
  mailer?: Mailer;
  sms?: SmsSender;
  canReceiveMail?: MailDomainCheck;
  /** The vehicle registry. Replaceable so tests do not call data.gov.il. */
  plates?: PlateRegistry;
  /** Turns a stored image reference into a URL. Defaults to the uploads' own addresses. */
  media?: MediaResolver;
  /** Where uploaded files are kept; null switches uploads off. Defaults to what MEDIA_STORAGE names. */
  storage?: ObjectStorage | null;
  /** Reads the numbers off identity documents; null or absent for no reading. The server passes the real one. */
  reader?: DocumentReader | null;
  /** Who holds deposits and charges fees; null for nobody. Defaults to what PAYMENT_PROVIDER names. */
  payments?: PaymentProvider | null;
  /** Confirms a visitor is a person; null for no check. Defaults to what TURNSTILE_SECRET_KEY turns on. */
  captcha?: CaptchaCheck | null;
  /** Per-route request limits. On unless a test turns them off. */
  rateLimit?: boolean;
  /** How long the maintenance flag is cached. */
  systemConfigTtlMs?: number;
  /**
   * Turns live updates on: a websocket server on the same port, fed by the recorded
   * events. Needs the database driver, so it is off where only `db` is given.
   */
  realtime?: Omit<RealtimeOptions, 'db' | 'env'>;
}

/** A request's address as it may be written to a log: signatures and tokens in the query are blanked. */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:sig|token|code|challenge)=)[^&#]*/gi, '$1[redacted]');
}

/**
 * An error as it may be written to a log. A failed query's message quotes the values
 * that were sent with it (emails, phone numbers, password hashes), and the database's
 * own detail line quotes the row: neither is logged. What stays is enough to find the
 * fault: which statement, which constraint, which error code, and where in the code.
 */
export interface LoggedError {
  type: string;
  message: string;
  stack: string;
  [key: string]: unknown;
}

export function describeError(error: unknown): LoggedError {
  if (!(error instanceof Error)) return { type: typeof error, message: String(error).slice(0, 500), stack: '' };
  const scrub = (text: string): string => text.replace(/(\n?params:)[^\n]*/g, '$1 [redacted]');
  const cause = (error as { cause?: unknown }).cause as
    { name?: string; code?: unknown; constraint_name?: unknown; table_name?: unknown } | undefined;
  return {
    type: error.name,
    message: scrub(error.message).slice(0, 2000),
    stack: scrub(error.stack ?? '').slice(0, 4000),
    ...((error as { code?: unknown }).code === undefined ? {} : { code: (error as { code?: unknown }).code }),
    ...(cause && typeof cause === 'object'
      ? { cause: { type: cause.name, code: cause.code, constraint: cause.constraint_name, table: cause.table_name } }
      : {}),
  };
}

/**
 * Builds the HTTP application. Takes its dependencies as arguments so tests can run
 * it against a test database without touching the process environment.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env, db } = deps;
  const app = Fastify({
    // One id per request, in every log line it produces and in its answer, so a user
    // who reports a failure can quote the id and the logs can be searched for it.
    genReqId: () => randomUUID(),
    logger:
      env.NODE_ENV === 'test'
        ? false
        : {
            level: env.LOG_LEVEL,
            serializers: {
              // What is logged of a request. The address goes in without anything
              // that works as a key: the signature of a link to a private file.
              req: (request) => ({
                method: request.method,
                url: redactUrl(request.url),
                host: request.host,
                remoteAddress: request.ip,
              }),
              err: (error: FastifyError) => describeError(error),
            },
          },
    // Trust exactly TRUST_PROXY hops of X-Forwarded-For. Trusting more would let a
    // client forge the address that rate limits and the bid audit trail record.
    trustProxy: env.TRUST_PROXY > 0 ? (_address: string, hop: number) => hop < env.TRUST_PROXY : false,
    // No JSON route needs a large body; the upload routes raise the limit for themselves.
    bodyLimit: 100 * 1024,
    // A request that dribbles in is cut off, so stalled uploads cannot pile up.
    requestTimeout: 60_000,
  });

  await app.register(helmet, {
    // This service returns JSON only; the client app sets its own page policy.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });

  const origins = allowedOrigins(env);
  await app.register(cors, {
    // Requests without an Origin header (health checks, server-to-server) pass;
    // a browser origin outside the list gets no CORS headers and is blocked there.
    origin: (origin, done) => done(null, !origin || origins.includes(origin)),
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'idempotency-key', 'x-device-id'],
  });

  app.addHook('onRequest', async (request, reply) => {
    void reply.header('x-request-id', request.id);
  });

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    // Never send internals (stack, SQL, driver messages) to the client. An AppError
    // carries a message written for the caller, whatever its status.
    const safe = error instanceof AppError || status < 500;
    void reply.status(status).send({
      message: safe ? error.message : 'Internal server error',
      // What went wrong stays in the log; this is how to find it there.
      ...(status >= 500 ? { requestId: request.id } : {}),
      ...(safe && error.code ? { code: error.code } : {}),
      ...(error instanceof AppError ? error.details : {}),
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    void reply.status(404).send({ message: 'Not found' });
  });

  await installSecurity(app, { env, db, systemConfigTtlMs: deps.systemConfigTtlMs });

  if (deps.rateLimit ?? true) {
    // In memory, so each instance counts on its own. Limits that must hold across
    // instances (failed logins, message sends) are kept in PostgreSQL instead.
    await app.register(rateLimit, {
      global: false,
      errorResponseBuilder: (_request, context) =>
        new AppError(429, 'RATE_LIMITED', `Too many requests. Please try again in ${context.after}.`, {
          retryAfter: Math.ceil(context.ttl / 1000),
        }),
    });
  }

  app.get('/health', async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok', time: new Date().toISOString() };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  const uploads: UploadsContext = {
    db,
    storage: deps.storage === undefined ? createObjectStorage(env) : deps.storage,
    baseUrl: mediaBaseUrl(env),
    secret: env.AUTH_SECRET,
    reader: deps.reader ?? null,
    dataKey: dataKeyFrom(env),
  };
  const media = deps.media ?? createMediaResolver(uploads.baseUrl);

  const senders = {
    mailer: deps.mailer ?? createMailer(env, app.log),
    sms: deps.sms ?? createSmsSender(env, app.log),
    canReceiveMail: deps.canReceiveMail ?? createMailDomainCheck(),
  };
  app.decorate('notifier', { db, ...senders, clientUrl: allowedOrigins(env)[0] ?? '', log: app.log });

  const auth: AuthContext = {
    db,
    env,
    log: app.log,
    media,
    captcha: deps.captcha === undefined ? createCaptchaCheck(env, app.log) : deps.captcha,
    delivery: createDelivery({ db, ...senders }),
  };
  await app.register(authRoutes(auth), { prefix: '/api/auth' });
  await app.register(accountRoutes(auth), { prefix: '/api/account' });
  await app.register(bidRoutes(db), { prefix: '/api/bids' });

  const market: MarketContext = {
    db,
    env,
    plates: withApiLog(deps.plates ?? createPlateRegistry(app.log), db),
    media,
    uploads,
    payments: deps.payments === undefined ? createPaymentProvider(env) : deps.payments,
  };
  app.decorate('payments', market.payments);
  app.decorate('uploads', uploads);
  await app.register(mediaRoutes(uploads), { prefix: '/api' });
  await app.register(catalogRoutes(market), { prefix: '/api' });
  await app.register(carRoutes(market), { prefix: '/api/cars' });
  await app.register(auctionRoutes(market), { prefix: '/api/auctions' });
  await app.register(adminAuctionRoutes(market), { prefix: '/api/admin/auctions' });
  await app.register(meRoutes(market), { prefix: '/api/me' });
  await app.register(riskRoutes(db), { prefix: '/api/admin/fraud' });
  await app.register(paymentRoutes(market), { prefix: '/api/payments' });
  await app.register(auctionMoneyRoutes(market), { prefix: '/api/auctions' });
  await app.register(dealRoutes(market), { prefix: '/api/deals' });
  await app.register(adminMoneyRoutes(market), { prefix: '/api/admin' });
  await app.register(messageRoutes(market), { prefix: '/api/messages' });
  await app.register(ticketRoutes(market), { prefix: '/api' });
  await app.register(adminRoutes(market), { prefix: '/api/admin' });
  await app.register(verificationRoutes(market), { prefix: '/api' });
  await app.register(publicRoutes(market));

  if (deps.realtime) await startRealtime(app, { ...deps.realtime, db, env });

  return app;
}
