/**
 * Builds the HTTP app against the test database with the email and SMS providers
 * replaced by recorders, plus a small browser-like client that keeps cookies.
 */
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp, type AppDeps } from '../../src/app.ts';
import { loadEnv, type Env } from '../../src/config/env.ts';
import type { Db } from '../../src/db/client.ts';
import type { User } from '../../src/db/schema.ts';
import { AppError } from '../../src/http/errors.ts';
import { hashPassword } from '../../src/modules/auth/passwords.ts';
import type { EmailMessage } from '../../src/services/mailer.ts';
import { normalizePlateNumber, type GovernmentMeta, type PlateRegistry } from '../../src/services/plateRegistry.ts';
import type { SmsMessage } from '../../src/services/sms.ts';
import { createMemoryStorage } from '../../src/services/storage.ts';
import { makeUser } from './db.ts';

export const ORIGIN = 'https://app.example.test';
export const PASSWORD = 'Str0ng!Passw0rd';

export function testEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'unused-in-tests',
    CLIENT_URL: ORIGIN,
    AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    ...overrides,
  });
}

/** The least a production configuration needs to be accepted. */
export const PRODUCTION_SETTINGS = {
  NODE_ENV: 'production',
  SENDGRID_API_KEY: 'key',
  TWILIO_ACCOUNT_SID: 'sid',
  TWILIO_AUTH_TOKEN: 'token',
  TWILIO_FROM_NUMBER: '+15550000000',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
} as const;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Keeps cookies between requests and sends the Origin header a browser page would. */
export class Client {
  readonly cookies = new Map<string, string>();
  private readonly app: FastifyInstance;
  origin: string | undefined;

  constructor(app: FastifyInstance, origin: string | undefined = ORIGIN) {
    this.app = app;
    this.origin = origin;
  }

  async request(
    method: Method,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ): Promise<LightMyRequestResponse> {
    const options: InjectOptions = {
      method,
      url,
      headers: {
        ...(this.origin ? { origin: this.origin } : {}),
        ...(this.cookies.size
          ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ') }
          : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    };
    const res = await this.app.inject(options);
    for (const cookie of res.cookies) {
      const expired = cookie.expires !== undefined && cookie.expires.getTime() <= Date.now();
      if (cookie.value === '' || expired) this.cookies.delete(cookie.name);
      else this.cookies.set(cookie.name, cookie.value);
    }
    return res;
  }

  get = (url: string, headers?: Record<string, string>) => this.request('GET', url, undefined, headers);
  post = (url: string, body?: unknown, headers?: Record<string, string>) => this.request('POST', url, body, headers);
  put = (url: string, body?: unknown, headers?: Record<string, string>) => this.request('PUT', url, body, headers);
  patch = (url: string, body?: unknown, headers?: Record<string, string>) => this.request('PATCH', url, body, headers);
  delete = (url: string, headers?: Record<string, string>) => this.request('DELETE', url, undefined, headers);
  /** Sends a file the way the upload form does: the bytes as the body. */
  upload = (url: string, bytes: Buffer, contentType = 'image/jpeg', method: Method = 'POST') =>
    this.request(method, url, bytes, { 'content-type': contentType });
}

export interface Harness {
  app: FastifyInstance;
  env: Env;
  emails: EmailMessage[];
  texts: SmsMessage[];
  /** Set to make the next sends fail like a provider outage. */
  failEmail: boolean;
  failSms: boolean;
  /** Plates the stand-in vehicle registry knows, by digits. Add to it with registerPlate. */
  registry: Map<string, GovernmentMeta>;
  /** Set to make the registry unreachable. */
  registryDown: boolean;
  registerPlate(plate: string, meta?: Partial<GovernmentMeta>): void;
  /** Where uploads end up: an in-memory stand-in for object storage. */
  storage: ReturnType<typeof createMemoryStorage>;
  client(origin?: string): Client;
  /** The 6-digit code in the latest message to this address or number. Waits for background sends. */
  codeFor(recipient: string): Promise<string>;
  /** Waits until a message to the recipient with this subject fragment was recorded. */
  emailTo(recipient: string, subjectPart?: string): Promise<EmailMessage>;
  clearMessages(): void;
}

async function waitFor<T>(find: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = find();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function createHarness(db: Db, overrides: Partial<AppDeps> = {}): Promise<Harness> {
  const env = overrides.env ?? testEnv();
  const harness: Harness = {
    app: undefined as unknown as FastifyInstance,
    env,
    emails: [],
    texts: [],
    failEmail: false,
    failSms: false,
    registry: new Map(),
    registryDown: false,
    storage: createMemoryStorage(),
    registerPlate: (plate, meta = {}) => {
      harness.registry.set(plate, {
        plateNumber: plate,
        make: 'Toyota',
        model: 'Corolla',
        kinuyMishari: 'COROLLA',
        year: 2020,
        color: 'White',
        ownership: 'Private',
        licenseValidUntil: '2027-01-01',
        vin: `VIN${plate}`,
        fuelType: 'Petrol',
        trim: '',
        ...meta,
      });
    },
    client: (origin) => new Client(harness.app, origin ?? ORIGIN),
    codeFor: (recipient) =>
      waitFor(() => {
        const texts = [
          ...harness.emails.filter((m) => m.to === recipient).map((m) => m.text),
          ...harness.texts.filter((m) => m.to === recipient).map((m) => m.body),
        ];
        return texts.at(-1)?.match(/\b\d{6}\b/)?.[0];
      }, `a code for ${recipient}`),
    emailTo: (recipient, subjectPart = '') =>
      waitFor(
        () => harness.emails.findLast((m) => m.to === recipient && m.subject.includes(subjectPart)),
        `an email to ${recipient}`
      ),
    clearMessages: () => {
      harness.emails.length = 0;
      harness.texts.length = 0;
    },
  };

  const plates: PlateRegistry = {
    async verify(plate) {
      const normalizedPlate = normalizePlateNumber(plate);
      if (normalizedPlate.length < 5 || normalizedPlate.length > 8) {
        return { found: false, normalizedPlate, reason: 'invalid_format', error: 'Plate must be 5–8 digits' };
      }
      if (harness.registryDown) {
        return {
          found: false,
          normalizedPlate,
          reason: 'upstream_error',
          error: 'The vehicle registry could not be reached.',
        };
      }
      const governmentMeta = harness.registry.get(normalizedPlate);
      if (!governmentMeta) {
        return {
          found: false,
          normalizedPlate,
          reason: 'not_found',
          error: 'Plate number not found in government database',
        };
      }
      return { found: true, normalizedPlate, governmentMeta };
    },
  };

  harness.app = await buildApp({
    db,
    plates,
    rateLimit: false,
    systemConfigTtlMs: 0,
    storage: harness.storage,
    canReceiveMail: async () => true,
    mailer: {
      async send(message) {
        if (harness.failEmail) throw new AppError(502, 'EMAIL_SEND_FAILED', 'Email could not be sent.');
        harness.emails.push(message);
      },
    },
    sms: {
      async send(message) {
        if (harness.failSms) throw new AppError(502, 'SMS_SEND_FAILED', 'SMS could not be sent.');
        harness.texts.push(message);
      },
    },
    ...overrides,
    env,
  });
  return harness;
}

let defaultPasswordHash: Promise<string> | undefined;

/** A verified account that can sign in with PASSWORD. */
export async function makeAccount(db: Db, overrides: Parameters<typeof makeUser>[1] = {}): Promise<User> {
  defaultPasswordHash ??= hashPassword(PASSWORD);
  return makeUser(db, { passwordHash: await defaultPasswordHash, ...overrides });
}

/** A client already signed in as the given account. */
export async function signIn(harness: Harness, user: User, password = PASSWORD): Promise<Client> {
  const client = harness.client();
  const res = await client.post('/api/auth/login', { email: user.email, password });
  if (res.statusCode !== 200) throw new Error(`Sign-in failed: ${res.statusCode} ${res.body}`);
  return client;
}
