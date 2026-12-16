import { z } from 'zod';

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5002),
    DATABASE_URL: z.string().min(1),
    /** Largest number of pooled connections this process opens. */
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
    /** Comma-separated origins allowed to call the API from a browser. */
    CLIENT_URL: z.string().default('http://localhost:3000'),
    /** Set to the number of proxies in front of the API (Cloudflare + load balancer). */
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    /** Keys the hashes of emailed and texted codes. Generate with `openssl rand -hex 32`. */
    AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
    /**
     * `lax` suits a client and API on the same site (app.example.co.il and
     * api.example.co.il). `none` is only for a client on an unrelated domain.
     */
    SESSION_COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    /** Set to false on instances that should serve HTTP only and leave timed jobs to others. */
    RUN_JOBS: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),

    /**
     * Websocket connections one address may hold at once. Whole offices and mobile
     * networks share an address, so this is a ceiling against abuse, not a per-person limit.
     */
    SOCKET_MAX_PER_ADDRESS: z.coerce.number().int().min(1).max(100_000).default(60),

    /**
     * Whether an administrator must have two-step sign-in on before the admin routes
     * answer. Left unset: required in production, not elsewhere.
     */
    ADMIN_2FA_REQUIRED: z.enum(['true', 'false']).optional(),
    /**
     * Cloudflare Turnstile secret. When set, registering, signing in and asking for a
     * code need a token from the widget on the page; unset, nothing is asked for.
     */
    TURNSTILE_SECRET_KEY: optional,
    /** The version of the terms of use a new account accepts. Change it when the terms change. */
    TERMS_VERSION: z.string().trim().min(1).max(40).default('2026-11'),

    /**
     * Who holds deposits and charges fees. `none`: nobody, so deposits and fees must stay
     * switched off. `sandbox`: a stand-in that accepts test card numbers only.
     */
    PAYMENT_PROVIDER: z.enum(['none', 'sandbox']).default('none'),

    /**
     * Where uploaded files are kept. `none`: uploads are switched off. `disk`: a folder
     * (MEDIA_DIR) on this machine, for development or a single instance. `s3`: an
     * S3-compatible bucket.
     */
    MEDIA_STORAGE: z.enum(['none', 'disk', 's3']).default('none'),
    MEDIA_DIR: z.string().trim().default('./data/media'),
    /**
     * Seals the private files (identity documents and other papers) before they reach
     * the disk or the bucket: 64 hex characters, from `openssl rand -hex 32`. Losing it
     * makes every sealed file unreadable, so keep a copy somewhere safe.
     */
    MEDIA_ENCRYPTION_KEY: z.string().trim().optional(),
    /**
     * The address browsers load files from, without a trailing slash. Defaults to this
     * API (`/api/media`); a CDN in front of the bucket's `public/` folder can take the
     * public files, in which case `/file/...` links must still reach the API.
     */
    MEDIA_BASE_URL: optional,
    S3_BUCKET: optional,
    S3_REGION: optional,
    S3_ENDPOINT: optional,
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,

    SENDGRID_API_KEY: optional,
    EMAIL_FROM_EMAIL: z.string().trim().default('no-reply@market-auctions.com'),
    EMAIL_FROM_NAME: z.string().trim().default('Market Auctions'),
    EMAIL_REPLY_TO: optional,

    TWILIO_ACCOUNT_SID: optional,
    TWILIO_AUTH_TOKEN: optional,
    TWILIO_FROM_NUMBER: optional,
  })
  .superRefine((env, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (env.SESSION_COOKIE_SAMESITE === 'none' && env.NODE_ENV !== 'production') {
      problem('SESSION_COOKIE_SAMESITE', '"none" needs a Secure cookie, which is only set in production');
    }
    if (env.MEDIA_STORAGE === 's3') {
      for (const name of ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
        if (!env[name]) problem(name, 'required when MEDIA_STORAGE is s3');
      }
    }
    if (env.MEDIA_BASE_URL && !/^https?:\/\/[^\s?#]+$/.test(env.MEDIA_BASE_URL)) {
      problem('MEDIA_BASE_URL', 'must be an http(s) address without a query');
    }
    if (env.MEDIA_ENCRYPTION_KEY && !/^[0-9a-f]{64}$/i.test(env.MEDIA_ENCRYPTION_KEY)) {
      problem('MEDIA_ENCRYPTION_KEY', 'must be 64 hex characters; generate one with `openssl rand -hex 32`');
    }
    if (env.NODE_ENV === 'production' && env.MEDIA_STORAGE !== 'none' && !env.MEDIA_ENCRYPTION_KEY) {
      // People's identity documents are stored here: never in the clear on a live site.
      problem(
        'MEDIA_ENCRYPTION_KEY',
        'required in production when uploads are on; generate one with `openssl rand -hex 32`'
      );
    }
    if (env.NODE_ENV === 'production' && env.MEDIA_STORAGE !== 'none' && !env.MEDIA_BASE_URL) {
      problem('MEDIA_BASE_URL', 'required in production when uploads are on');
    }
    if (env.NODE_ENV === 'production') {
      // The value in the example file, or anything like it, is known to everyone.
      if (/change[-_ ]?me|example|placeholder/i.test(env.AUTH_SECRET) || new Set(env.AUTH_SECRET).size < 10) {
        problem('AUTH_SECRET', 'looks like a placeholder; generate one with `openssl rand -hex 32`');
      }
      // The session cookie is Secure and tied to these origins: they have to be real https ones.
      for (const origin of env.CLIENT_URL.split(',')
        .map((value) => value.trim())
        .filter(Boolean)) {
        if (!/^https:\/\/[^/]+$/.test(origin.replace(/\/+$/, '')) || /\/\/(localhost|127\.|\[::1\])/.test(origin)) {
          problem('CLIENT_URL', `"${origin}" must be an https origin that is not this machine`);
        }
      }
      if (env.ADMIN_2FA_REQUIRED === 'false') {
        problem('ADMIN_2FA_REQUIRED', 'administrators must use two-step sign-in in production');
      }
      // Registering and asking for a code make the site send paid text messages.
      if (!env.TURNSTILE_SECRET_KEY) problem('TURNSTILE_SECRET_KEY', 'required in production');
    }
    // Without a provider the codes are written to the log, which is for development only.
    if (env.NODE_ENV === 'production') {
      if (env.PAYMENT_PROVIDER === 'sandbox') problem('PAYMENT_PROVIDER', 'the sandbox takes no real money');
      if (!env.SENDGRID_API_KEY) problem('SENDGRID_API_KEY', 'required in production');
      for (const name of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER'] as const) {
        if (!env[name]) problem(name, 'required in production');
      }
    }
  });

export type Env = z.infer<typeof schema>;

/** Parses the process environment and stops the process on a bad configuration. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}

/** Whether an administrator without two-step sign-in is kept out of the admin routes. */
export function adminTwoFactorRequired(env: Env): boolean {
  return env.ADMIN_2FA_REQUIRED === undefined ? env.NODE_ENV === 'production' : env.ADMIN_2FA_REQUIRED === 'true';
}

/** Where browsers load uploaded files from. */
export function mediaBaseUrl(env: Env): string {
  return (env.MEDIA_BASE_URL ?? `http://localhost:${env.PORT}/api/media`).replace(/\/+$/, '');
}

export function allowedOrigins(env: Env): string[] {
  return env.CLIENT_URL.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}
