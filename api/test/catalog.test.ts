/**
 * Reference data: policy numbers, categories, and the vehicle-registry lookup. Covers
 * what server/test/plateLookup.test.js covered for the old server.
 */
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { MIN_BID_INCREMENT_RATIO } from '@shared';
import type { Database } from '../src/db/client.ts';
import { adminAuditLog, categories } from '../src/db/schema.ts';
import { createPlateRegistry, normalizePlateNumber } from '../src/services/plateRegistry.ts';
import { createHarness, makeAccount, signIn, type Harness } from './support/app.ts';
import { makeCar, makeCategory, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;

beforeAll(async () => {
  database = openTestDatabase(10);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  h.registry.clear();
  h.registryDown = false;
});

const quietLog = { warn: () => {} } as unknown as FastifyBaseLogger;
const record = {
  mispar_rechev: 1234567,
  tozeret_nm: 'טויוטה',
  degem_nm: 'ZRE172',
  kinuy_mishari: 'COROLLA',
  shnat_yitzur: 2019,
  tzeva_rechev: 'לבן',
  baalut: 'פרטי',
  tokef_dt: '2027-03-01',
  misgeret: 'JT1',
  sug_delek_nm: 'בנזין',
  ramat_gimur: 'SUN',
};

/** A registry whose HTTP layer is a script of responses; records the URLs asked for. */
function scriptedRegistry(responses: (() => Response | Promise<Response>)[]) {
  const urls: string[] = [];
  let clock = 0;
  const registry = createPlateRegistry(quietLog, {
    retryDelayMs: 0,
    now: () => clock,
    fetchImpl: (async (url: string) => {
      urls.push(String(url));
      const next = responses.shift();
      if (!next) throw new Error('unexpected request');
      return next();
    }) as typeof fetch,
  });
  return { registry, urls, advance: (ms: number) => (clock += ms) };
}
const found = () => Response.json({ success: true, result: { records: [record] } });
const empty = () => Response.json({ success: true, result: { records: [] } });

describe('plate registry', () => {
  test('normalizes to digits and keeps leading zeros', () => {
    expect(normalizePlateNumber(' 12-345-67 ')).toBe('1234567');
    expect(normalizePlateNumber('00123ab45')).toBe('0012345');
    expect(normalizePlateNumber(1234567)).toBe('1234567');
    for (const junk of [null, undefined, {}, ['1234567']]) expect(normalizePlateNumber(junk)).toBe('');
  });

  test('rejects anything that is not 5 to 8 digits without asking the registry', async () => {
    const { registry, urls } = scriptedRegistry([]);
    for (const plate of ['1234', '123456789', '', null, { $gt: '' }]) {
      expect(await registry.verify(plate)).toMatchObject({ found: false, reason: 'invalid_format' });
    }
    expect(urls).toEqual([]);
  });

  test('asks for the exact plate and maps the record', async () => {
    const { registry, urls } = scriptedRegistry([found]);
    const result = await registry.verify('12-345-67');
    expect(result).toMatchObject({
      found: true,
      normalizedPlate: '1234567',
      governmentMeta: {
        make: 'טויוטה',
        model: 'ZRE172',
        kinuyMishari: 'COROLLA',
        year: 2019,
        ownership: 'פרטי',
        vin: 'JT1',
      },
    });
    const url = new URL(urls[0]!);
    expect(url.host).toBe('data.gov.il');
    expect(JSON.parse(url.searchParams.get('filters')!)).toEqual({ mispar_rechev: 1234567 });
    expect(url.searchParams.has('q')).toBe(false);
  });

  test('a found plate is cached for a day; a missing one is asked again', async () => {
    const { registry, urls, advance } = scriptedRegistry([found, found, empty, empty]);
    await registry.verify('1234567');
    await registry.verify('1234567');
    expect(urls).toHaveLength(1);
    advance(24 * 60 * 60 * 1000 + 1);
    await registry.verify('1234567');
    expect(urls).toHaveLength(2);

    expect(await registry.verify('7654321')).toMatchObject({ found: false, reason: 'not_found' });
    await registry.verify('7654321');
    expect(urls).toHaveLength(4);
  });

  test('leading zeros: asked as a number, answered with the zeros', async () => {
    const { registry, urls } = scriptedRegistry([found]);
    const result = await registry.verify('0012345');
    expect(result.normalizedPlate).toBe('0012345');
    expect(JSON.parse(new URL(urls[0]!).searchParams.get('filters')!)).toEqual({ mispar_rechev: 12345 });
  });

  test('a failing registry is retried once, then reported as unreachable, not as "no such plate"', async () => {
    const failures = [() => Promise.reject(new Error('network down')), () => new Response('nope', { status: 500 })];
    const { registry, urls } = scriptedRegistry([...failures]);
    expect(await registry.verify('1234567')).toMatchObject({ found: false, reason: 'upstream_error' });
    expect(urls).toHaveLength(2);

    const recovered = scriptedRegistry([() => Response.json({ success: false }), found]);
    expect(await recovered.registry.verify('1234567')).toMatchObject({ found: true });
  });
});

describe('POST /api/integration/plate/verify', () => {
  test('200 when found or genuinely absent, 400 for bad input, 503 when the registry is down', async () => {
    h.registerPlate('1234567');
    const verify = (body?: unknown) => h.client().post('/api/integration/plate/verify', body);

    const ok = await verify({ plateNumber: '12-345-67' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ found: true, normalizedPlate: '1234567', governmentMeta: { make: 'Toyota' } });

    const absent = await verify({ plateNumber: '7654321' });
    expect(absent.statusCode).toBe(200);
    expect(absent.json()).toMatchObject({ found: false, reason: 'not_found' });

    for (const body of [{ plateNumber: '12' }, {}, undefined, { plateNumber: { $ne: 1 } }]) {
      const res = await verify(body);
      expect(res.statusCode).toBe(400);
      expect(res.json().reason).toBe('invalid_format');
    }
    h.registryDown = true;
    expect((await verify({ plateNumber: '1234567' })).statusCode).toBe(503);
  });
});

describe('policy and categories', () => {
  test('the policy numbers are public and cacheable', async () => {
    const res = await h.client().get('/api/policy');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=600');
    expect(res.json()).toMatchObject({
      minBidIncrementRatio: MIN_BID_INCREMENT_RATIO,
      maxListingImages: 10,
      maxAntiSnipingExtensions: 24,
    });
  });

  test('categories are listed by name with "Other" last', async () => {
    for (const name of ['Other', 'Van', 'Coupe']) await makeCategory(database.db, name);
    const res = await h.client().get('/api/categories');
    expect(res.json().map((c: { name: string }) => c.name)).toEqual(['Coupe', 'Van', 'Other']);
    expect(res.json()[0]).toMatchObject({ slug: 'coupe', description: '' });
    expect(res.json()[0]._id).toBe(res.json()[0].id);
  });

  test('only administrators manage categories; slugs are unique; one in use cannot be removed', async () => {
    const { db } = database;
    const user = await signIn(h, await makeAccount(db));
    const admin = await signIn(h, await makeAccount(db, { role: 'admin' }));
    const body = { name: 'Pickup <b>', slug: 'Pickup', description: 'Open bed' };
    expect((await h.client().post('/api/categories', body)).statusCode).toBe(401);
    expect((await user.post('/api/categories', body)).statusCode).toBe(403);

    const created = await admin.post('/api/categories', body);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: 'Pickup b', slug: 'pickup' });
    expect((await admin.post('/api/categories', body)).json().code).toBe('SLUG_IN_USE');
    expect((await admin.post('/api/categories', { name: 'x', slug: 'not a slug' })).statusCode).toBe(400);

    const id = created.json()._id;
    const other = await makeCategory(db, 'Sedan');
    expect((await admin.put(`/api/categories/${id}`, { slug: 'sedan' })).statusCode).toBe(409);
    expect((await admin.put(`/api/categories/${id}`, { name: 'Pickup truck' })).json()).toMatchObject({
      name: 'Pickup truck',
      slug: 'pickup',
    });
    expect((await user.put(`/api/categories/${id}`, { name: 'x' })).statusCode).toBe(403);
    expect((await admin.put('/api/categories/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4', { name: 'x' })).statusCode).toBe(
      404
    );

    await makeCar(db, await makeAccount(db), { categoryId: other.id });
    const inUse = await admin.delete(`/api/categories/${other.id}`);
    expect([inUse.statusCode, inUse.json().code]).toEqual([409, 'CATEGORY_IN_USE']);
    expect((await user.delete(`/api/categories/${id}`)).statusCode).toBe(403);
    expect((await admin.delete(`/api/categories/${id}`)).json()).toEqual({ ok: true });
    expect((await admin.delete(`/api/categories/${id}`)).statusCode).toBe(404);
    expect(await db.select().from(categories)).toHaveLength(1);
    expect((await db.select().from(adminAuditLog)).map((entry) => entry.action)).toEqual([
      'create_category',
      'update_category',
      'delete_category',
    ]);
  });

  test('a new database comes with the default categories', async () => {
    // resetDatabase empties the table, so read what the migration itself inserts.
    const sql = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../drizzle/0004_default_categories.sql', import.meta.url), 'utf8')
    );
    await database.db.execute(sql);
    const res = await h.client().get('/api/categories');
    expect(res.json()).toHaveLength(15);
    expect(res.json().at(-1).slug).toBe('other');
  });
});
