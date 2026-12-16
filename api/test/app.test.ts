import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp, describeError, redactUrl } from '../src/app.ts';
import { allowedOrigins, loadEnv } from '../src/config/env.ts';
import type { Database } from '../src/db/client.ts';
import { testEnv } from './support/app.ts';
import { openTestDatabase } from './support/db.ts';

let database: Database;
let app: FastifyInstance;

beforeAll(async () => {
  database = openTestDatabase(2);
  const env = testEnv({ CLIENT_URL: 'https://app.example.test, https://admin.example.test/' });
  app = await buildApp({ env, db: database.db });
});
afterAll(async () => {
  await app.close();
  await database.close();
});

test('health reports ok when the database answers', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ status: 'ok' });
});

test('responses carry security headers and hide the server', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  expect(res.headers['strict-transport-security']).toBeDefined();
  expect(res.headers['x-powered-by']).toBeUndefined();
});

test('only listed browser origins get CORS headers', async () => {
  const allowed = await app.inject({
    method: 'GET',
    url: '/health',
    headers: { origin: 'https://app.example.test' },
  });
  expect(allowed.headers['access-control-allow-origin']).toBe('https://app.example.test');
  expect(allowed.headers['access-control-allow-credentials']).toBe('true');

  const other = await app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://evil.example' } });
  expect(other.statusCode).toBe(200);
  expect(other.headers['access-control-allow-origin']).toBeUndefined();
});

test('every answer carries its own request id', async () => {
  const [first, second] = await Promise.all([
    app.inject({ method: 'GET', url: '/health' }),
    app.inject({ method: 'GET', url: '/api/nope' }),
  ]);
  const ids = [first, second].map((res) => String(res.headers['x-request-id']));
  for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[0]).not.toBe(ids[1]);
});

test('unknown routes answer 404 as JSON without internals', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/nope' });
  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ message: 'Not found' });
});

test('oversized bodies are refused', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/health',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ blob: 'x'.repeat(200 * 1024) }),
  });
  expect(res.statusCode).toBe(413);
});

test('environment parsing normalises origins and rejects a missing database url', () => {
  expect(allowedOrigins(testEnv({ CLIENT_URL: ' https://a.test/ ,https://b.test' }))).toEqual([
    'https://a.test',
    'https://b.test',
  ]);
  expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
});

test('what is logged of an address carries nothing that works as a key', () => {
  expect(redactUrl('/api/media/file/abc?exp=1794931084042&sig=AbC-123_x')).toBe(
    '/api/media/file/abc?exp=1794931084042&sig=[redacted]'
  );
  expect(redactUrl('/x?token=t&a=1&code=123456&challenge=zzz#frag')).toBe(
    '/x?token=[redacted]&a=1&code=[redacted]&challenge=[redacted]#frag'
  );
  expect(redactUrl('/api/auctions?status=live&page=2')).toBe('/api/auctions?status=live&page=2');
  // A parameter that merely ends with one of the names is not touched.
  expect(redactUrl('/x?design=1&postcode=5')).toBe('/x?design=1&postcode=5');
});

test('what is logged of a failed query carries none of the values sent with it', () => {
  const failed = Object.assign(
    new Error(
      'Failed query: insert into "users" ("email", "password_hash") values ($1, $2)\nparams: dana@mail.test,$argon2id$v=19$secret'
    ),
    {
      cause: Object.assign(new Error('duplicate key'), {
        name: 'PostgresError',
        code: '23505',
        constraint_name: 'users_email_key',
        detail: 'Key (email)=(dana@mail.test) already exists.',
      }),
    }
  );
  const logged = JSON.stringify(describeError(failed));
  expect(logged).toContain('insert into');
  expect(logged).toContain('users_email_key');
  expect(logged).toContain('23505');
  expect(logged).not.toContain('dana@mail.test');
  expect(logged).not.toContain('argon2id');
  expect(describeError('plain text')).toEqual({ type: 'string', message: 'plain text', stack: '' });
});
