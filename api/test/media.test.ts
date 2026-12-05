/**
 * Uploaded files: what is accepted, how it is cleaned and stored, who can load it,
 * and that a request can only attach files its own sender uploaded.
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { cars, uploads, users, type Category, type User } from '../src/db/schema.ts';
import {
  MAX_UNATTACHED_UPLOADS,
  MAX_UPLOAD_BYTES,
  PRIVATE_LINK_TTL_MS,
  UNATTACHED_TTL_MS,
  createMediaResolver,
  deleteUnattachedUploads,
  isValidFileLink,
  privateFileLink,
  toStoredRef,
} from '../src/modules/media/uploads.ts';
import { sniffType } from '../src/services/images.ts';
import { createDiskStorage, createS3Storage, isStorageKey } from '../src/services/storage.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { makeCategory, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let alice: User;
let bob: User;
let category: Category;
let client: Client;
let photo: Buffer;
let pdf: Buffer;

const BASE = 'http://localhost:5002/api/media';

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
  // A photo carrying what phones put in one: an orientation and a note about itself.
  photo = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#a03020' } })
    .withExif({ IFD0: { Copyright: 'secret-owner-note', ImageDescription: 'taken at home' } })
    .jpeg()
    .toBuffer();
  pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  h.storage.objects.clear();
  h.registry.clear();
  [alice, bob] = await Promise.all([makeAccount(db), makeAccount(db)]);
  category = await makeCategory(db);
  client = await signIn(h, alice);
  h.registerPlate('1234567');
});

const uploadAs = (who: Client, purpose: string, bytes: Buffer = photo, type = 'image/jpeg') =>
  who.upload(`/api/media/upload?purpose=${purpose}`, bytes, type);

const listing = (images: string[]) => ({ plateNumber: '1234567', categoryId: category.id, mileage: 1000, images });

/** Loads an address the API handed out, the way a browser's <img> would: no cookie, no Origin. */
const load = (url: string) =>
  h.client(undefined).get(new URL(url).pathname.replace(/^\/api\/media/, '/api/media') + new URL(url).search);

describe('what a file is', () => {
  test('the first bytes decide, not the name or the claimed type', () => {
    expect(sniffType(photo)).toBe('image/jpeg');
    expect(sniffType(pdf)).toBe('application/pdf');
    expect(sniffType(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniffType(Buffer.from('GIF89a....'))).toBeNull();
    expect(sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffType(Buffer.alloc(0))).toBeNull();
    // RIFF alone is not WebP: it is also WAV and AVI.
    expect(sniffType(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(sniffType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  });

  test('only keys this server makes are storage keys', () => {
    for (const ok of ['public/cars/3f0e7c1a-1111-4222-8333-444455556666.webp', 'private/deals/a-b.pdf']) {
      expect(isStorageKey(ok), ok).toBe(true);
    }
    for (const bad of [
      'public/../private/x.webp',
      '/public/cars/x.webp',
      'public/cars/x.html',
      'public/cars/x.svg',
      'other/x.webp',
      'public/cars/X.webp',
      'public/cars/.webp',
      `public/${'a'.repeat(300)}.webp`,
    ]) {
      expect(isStorageKey(bad), bad).toBe(false);
    }
  });

  test('addresses resolve to the app paths and public files only, and back', () => {
    const resolve = createMediaResolver(BASE);
    expect(resolve('/demo-cars/1.jpg')).toBe('/demo-cars/1.jpg');
    expect(resolve('public/cars/abc.webp')).toBe(`${BASE}/public/cars/abc.webp`);
    expect(resolve('private/deals/abc.pdf')).toBeNull();
    expect(resolve('https://evil.example/x.jpg')).toBeNull();
    expect(resolve('//evil.example/x.jpg')).toBeNull();
    expect(resolve('/demo-cars/../../etc/passwd')).toBeNull();
    expect(toStoredRef(BASE, `${BASE}/public/cars/abc.webp`)).toBe('public/cars/abc.webp');
    expect(toStoredRef(BASE, 'https://evil.example/api/media/public/cars/abc.webp')).toBe(
      'https://evil.example/api/media/public/cars/abc.webp'
    );
    expect(toStoredRef(BASE, '/demo-cars/1.jpg')).toBe('/demo-cars/1.jpg');
  });
});

describe('POST /api/media/upload', () => {
  test('stores a cleaned copy: smaller, WebP, without the metadata the camera wrote', async () => {
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const res = await uploadAs(client, 'car_image');
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.key).toMatch(/^public\/cars\/[0-9a-f-]{36}\.webp$/);
    expect(body.url).toBe(`${BASE}/${body.key}`);

    const stored = h.storage.objects.get(body.key)!;
    expect(stored.contentType).toBe('image/webp');
    const meta = await sharp(stored.body).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1920, 640]);
    expect(meta.exif).toBeUndefined();
    expect(stored.body.includes('secret-owner-note')).toBe(false);

    const [row] = await database.db.select().from(uploads);
    expect(row).toMatchObject({ ownerUserId: alice.id, purpose: 'car_image', key: body.key, attachedAt: null });
    expect(row!.sizeBytes).toBe(stored.body.length);
  });

  test('refuses what is not a picture, whatever it is called', async () => {
    const cases: [Buffer, string, string, number, string][] = [
      [Buffer.from('<script>alert(1)</script>'), 'image/jpeg', 'car_image', 400, 'UNSUPPORTED_FILE_TYPE'],
      [pdf, 'application/pdf', 'car_image', 400, 'UNSUPPORTED_FILE_TYPE'],
      [pdf, 'image/jpeg', 'ticket_attachment', 400, 'UNSUPPORTED_FILE_TYPE'],
      // Starts like a JPEG and is not one.
      [
        Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('not really')]),
        'image/jpeg',
        'car_image',
        400,
        'INVALID_IMAGE',
      ],
      [Buffer.alloc(0), 'image/jpeg', 'car_image', 400, 'VALIDATION_ERROR'],
    ];
    for (const [bytes, type, purpose, status, code] of cases) {
      const res = await uploadAs(client, purpose, bytes, type);
      expect([res.statusCode, res.json().code], `${type} as ${purpose}`).toEqual([status, code]);
    }
    expect(h.storage.objects.size).toBe(0);
    expect(await database.db.select().from(uploads)).toHaveLength(0);
  });

  test('needs a signed-in user, a known purpose and a file within the size limit', async () => {
    expect((await uploadAs(h.client(), 'car_image')).statusCode).toBe(401);
    expect((await uploadAs(client, 'nonsense')).statusCode).toBe(400);
    // A profile picture has its own route, which also puts it on the account.
    expect((await uploadAs(client, 'avatar')).statusCode).toBe(400);
    const big = Buffer.concat([photo, Buffer.alloc(MAX_UPLOAD_BYTES)]);
    expect((await uploadAs(client, 'car_image', big)).statusCode).toBe(413);
    // JSON is not a file.
    expect(
      (await client.post('/api/media/upload?purpose=car_image', { file: 'data:image/png;base64,AAAA' })).statusCode
    ).toBe(400);
    expect(h.storage.objects.size).toBe(0);
  });

  test('a PDF is kept as it is, for the purposes that accept one', async () => {
    const res = await uploadAs(client, 'verification_document', pdf, 'application/pdf');
    expect(res.statusCode).toBe(201);
    const [row] = await database.db.select().from(uploads);
    expect(row).toMatchObject({ contentType: 'application/pdf', purpose: 'verification_document' });
    expect(row!.key).toMatch(/^private\/verification\/[0-9a-f-]{36}\.pdf$/);
    expect(h.storage.objects.get(row!.key)!.body.equals(pdf)).toBe(true);
    // A private file is named by its id; where it is kept is not told.
    expect(res.json().key).toBe(row!.id);
    expect(JSON.stringify(res.json())).not.toContain('private/');
  });

  test('stops a user who piles up files without using them', async () => {
    await database.db.insert(uploads).values(
      Array.from({ length: MAX_UNATTACHED_UPLOADS }, (_, i) => ({
        ownerUserId: alice.id,
        purpose: 'car_image' as const,
        key: `public/cars/waiting-${i}.webp`,
        contentType: 'image/webp',
        sizeBytes: 1,
      }))
    );
    const res = await uploadAs(client, 'car_image');
    expect([res.statusCode, res.json().code]).toEqual([429, 'TOO_MANY_UPLOADS']);
    // Someone else is not affected.
    expect((await uploadAs(await signIn(h, bob), 'car_image')).statusCode).toBe(201);
  });

  test('answers 503 when uploads are switched off', async () => {
    const off = await createHarness(database.db, { storage: null });
    try {
      const res = await uploadAs(await signIn(off, alice), 'car_image');
      expect([res.statusCode, res.json().code]).toEqual([503, 'MEDIA_UNAVAILABLE']);
    } finally {
      await off.app.close();
    }
  });
});

describe('loading files', () => {
  test('a public file is served to anyone, cacheable, and usable from the client pages', async () => {
    const { url, key } = (await uploadAs(client, 'car_image')).json();
    const res = await load(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.rawPayload.equals(h.storage.objects.get(key)!.body)).toBe(true);

    for (const missing of ['public/cars/nothing.webp', 'public/cars/..%2f..%2fprivate%2fx.webp', 'public/x.html']) {
      expect((await h.client().get(`/api/media/${missing}`)).statusCode, missing).toBe(404);
    }
  });

  test('a private file is reachable only through a link that is whole and not expired', async () => {
    const res = await uploadAs(client, 'deal_document');
    const { id, url } = res.json();
    const [row] = await database.db.select().from(uploads).where(eq(uploads.id, id));
    // Not through the public route, even by someone who knows the key.
    expect((await h.client().get(`/api/media/${row!.key}`)).statusCode).toBe(404);

    const ok = await load(url);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.rawPayload.equals(h.storage.objects.get(row!.key)!.body)).toBe(true);

    const link = new URL(url);
    const exp = Number(link.searchParams.get('exp'));
    const sig = link.searchParams.get('sig')!;
    const get = (fileId: string, e: number, s: string) => h.client().get(`/api/media/file/${fileId}?exp=${e}&sig=${s}`);
    expect((await get(id, exp, sig)).statusCode).toBe(200);
    expect((await get(id, exp + 60_000, sig)).statusCode).toBe(404);
    expect((await get(id, exp, `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)).statusCode).toBe(404);
    expect((await h.client().get(`/api/media/file/${id}`)).statusCode).toBe(400);
    // A link is for one file.
    const other = (await uploadAs(client, 'deal_document')).json();
    expect((await get(other.id, exp, sig)).statusCode).toBe(404);

    const ctx = h.app.uploads;
    const now = new Date();
    const made = privateFileLink(ctx, { id }, now);
    expect(made.expiresAt.getTime() - now.getTime()).toBe(PRIVATE_LINK_TTL_MS);
    const madeSig = new URL(made.url).searchParams.get('sig')!;
    expect(isValidFileLink(ctx, id, made.expiresAt.getTime(), madeSig, now)).toBe(true);
    expect(isValidFileLink(ctx, id, made.expiresAt.getTime(), madeSig, made.expiresAt)).toBe(false);
    expect(isValidFileLink({ ...ctx, secret: 'another-secret' }, id, made.expiresAt.getTime(), madeSig, now)).toBe(
      false
    );
  });

  test('a PDF is offered as a download', async () => {
    const { url } = (await uploadAs(client, 'deal_document', pdf, 'application/pdf')).json();
    const res = await load(url);
    expect([res.statusCode, res.headers['content-type'], res.headers['content-disposition']]).toEqual([
      200,
      'application/pdf',
      'attachment',
    ]);
  });
});

describe('photos on a listing', () => {
  test('a listing takes the files its owner uploaded and shows their addresses', async () => {
    const first = (await uploadAs(client, 'car_image')).json();
    const res = await client.post('/api/cars', listing([first.key, '/demo-cars/1.jpg']));
    expect(res.statusCode).toBe(201);
    expect(res.json().images).toEqual([first.url, '/demo-cars/1.jpg']);
    const [car] = await database.db.select().from(cars);
    expect(car!.images).toEqual([first.key, '/demo-cars/1.jpg']);
    const [row] = await database.db.select().from(uploads);
    expect(row!.attachedAt).not.toBeNull();
  });

  test("refuses a file that is someone else's, of another kind, or was never uploaded", async () => {
    const bobs = (await uploadAs(await signIn(h, bob), 'car_image')).json();
    const document = (await uploadAs(client, 'deal_document')).json();
    const [documentRow] = await database.db.select().from(uploads).where(eq(uploads.id, document.id));
    for (const reference of [bobs.key, document.id, documentRow!.key, 'public/cars/never-uploaded.webp']) {
      const res = await client.post('/api/cars', listing([reference]));
      expect([res.statusCode, res.json().code], reference).toEqual([400, 'INVALID_UPLOAD']);
    }
    expect(await database.db.select().from(cars)).toHaveLength(0);
    // Bob's file is still waiting for Bob.
    const [bobsRow] = await database.db.select().from(uploads).where(eq(uploads.key, bobs.key));
    expect(bobsRow!.attachedAt).toBeNull();
  });

  test('editing sends the shown addresses back; removed photos are deleted, kept ones are not', async () => {
    const [one, two, three] = await Promise.all(
      [1, 2, 3].map(async () => (await uploadAs(client, 'car_image')).json() as { key: string; url: string })
    );
    const created = (await client.post('/api/cars', listing([one!.key, two!.key]))).json();
    // The edit form was filled from the addresses in the response.
    const res = await client.put(`/api/cars/${created.id}`, { images: [created.images[0], three!.key] });
    expect(res.statusCode).toBe(200);
    expect(res.json().images).toEqual([one!.url, three!.url]);
    const [car] = await database.db.select().from(cars);
    expect(car!.images).toEqual([one!.key, three!.key]);
    expect([...h.storage.objects.keys()].sort()).toEqual([one!.key, three!.key].sort());
    expect((await database.db.select().from(uploads)).map((row) => row.key).sort()).toEqual(
      [one!.key, three!.key].sort()
    );

    // Someone else's file cannot be slipped in by an edit either.
    const bobs = (await uploadAs(await signIn(h, bob), 'car_image')).json();
    const sneaky = await client.put(`/api/cars/${created.id}`, { images: [one!.key, bobs.key] });
    expect([sneaky.statusCode, sneaky.json().code]).toEqual([400, 'INVALID_UPLOAD']);
  });

  test('an auction gallery holds photos of that car only', async () => {
    const mine = (await uploadAs(client, 'car_image')).json();
    const loose = (await uploadAs(client, 'car_image')).json();
    const car = (await client.post('/api/cars', listing([mine.key]))).json();
    const refused = await client.post('/api/auctions', {
      carId: car.id,
      startPrice: 1000,
      media: [{ key: loose.key }],
    });
    expect([refused.statusCode, refused.json().code]).toEqual([400, 'VALIDATION_ERROR']);
    const ok = await client.post('/api/auctions', {
      carId: car.id,
      startPrice: 1000,
      media: [{ key: mine.key, cover: true }],
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().media).toEqual([{ type: 'image', key: mine.key, url: mine.url, cover: true }]);
  });

  test('files uploaded and never used are deleted after a day', async () => {
    const used = (await uploadAs(client, 'car_image')).json();
    const unused = (await uploadAs(client, 'car_image')).json();
    await client.post('/api/cars', listing([used.key]));
    const ctx = h.app.uploads;
    const soon = new Date(Date.now() + UNATTACHED_TTL_MS - 60_000);
    expect(await deleteUnattachedUploads(ctx, soon)).toBe(0);
    const later = new Date(Date.now() + UNATTACHED_TTL_MS + 60_000);
    expect(await deleteUnattachedUploads(ctx, later)).toBe(1);
    expect([...h.storage.objects.keys()]).toEqual([used.key]);
    expect((await database.db.select().from(uploads)).map((row) => row.key)).toEqual([used.key]);
    expect((await load(unused.url)).statusCode).toBe(404);
  });
});

describe('profile picture', () => {
  test('is cropped square, shown on the account, replaced and removed', async () => {
    const first = await client.upload('/api/account/profile-picture', photo, 'image/jpeg', 'PUT');
    expect(first.statusCode).toBe(200);
    const url = first.json().profilePicture.url as string;
    expect(url).toMatch(/\/public\/avatars\/[0-9a-f-]{36}\.webp$/);
    const key = toStoredRef(BASE, url);
    const meta = await sharp(h.storage.objects.get(key)!.body).metadata();
    expect([meta.width, meta.height]).toEqual([400, 400]);
    expect((await client.get('/api/auth/me')).json().user.profilePicture).toBe(url);
    // Signing in again shows it too.
    const again = await h.client().post('/api/auth/login', { email: alice.email, password: 'Str0ng!Passw0rd' });
    expect(again.json().user.profilePicture).toBe(url);

    const second = await client.upload('/api/account/profile-picture', photo, 'image/jpeg', 'PUT');
    const secondKey = toStoredRef(BASE, second.json().profilePicture.url);
    expect([...h.storage.objects.keys()]).toEqual([secondKey]);
    const rows = await database.db.select().from(uploads);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'avatar', key: secondKey });
    expect(rows[0]!.attachedAt).not.toBeNull();

    expect((await client.delete('/api/account/profile-picture')).statusCode).toBe(200);
    expect(h.storage.objects.size).toBe(0);
    expect((await client.get('/api/auth/me')).json().user.profilePicture).toBeNull();
    const [user] = await database.db.select().from(users).where(eq(users.id, alice.id));
    expect(user!.profilePictureKey).toBeNull();
  });

  test('refuses a document and an anonymous caller', async () => {
    expect((await client.upload('/api/account/profile-picture', pdf, 'application/pdf', 'PUT')).statusCode).toBe(400);
    expect((await h.client().upload('/api/account/profile-picture', photo, 'image/jpeg', 'PUT')).statusCode).toBe(401);
    expect(h.storage.objects.size).toBe(0);
  });
});

describe('storage drivers', () => {
  const KEY = 'public/cars/3f0e7c1a-1111-4222-8333-444455556666.webp';

  test('a folder on disk', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ma-media-'));
    try {
      const disk = createDiskStorage(directory);
      expect(await disk.get(KEY)).toBeNull();
      await disk.put(KEY, Buffer.from('bytes'), 'image/webp');
      expect(await disk.get(KEY)).toEqual({ body: Buffer.from('bytes'), contentType: 'image/webp' });
      await disk.delete(KEY);
      await disk.delete(KEY);
      expect(await disk.get(KEY)).toBeNull();
      // Nothing outside the folder is ever read or written.
      expect(await disk.get('../outside.webp')).toBeNull();
      await expect(disk.put('../outside.webp', Buffer.from('x'), 'image/webp')).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  describe('an S3-compatible bucket', () => {
    let server: Server;
    const objects = new Map<string, { body: Buffer; type: string }>();
    const seen: { method: string; url: string; signed: boolean }[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const url = (req.url ?? '').split('?')[0]!;
          seen.push({ method: req.method!, url, signed: /^AWS4-HMAC-SHA256 /.test(req.headers.authorization ?? '') });
          if (req.method === 'PUT') {
            objects.set(url, { body: Buffer.concat(chunks), type: String(req.headers['content-type']) });
            res.writeHead(200).end();
          } else if (req.method === 'GET') {
            const found = objects.get(url);
            if (!found) {
              res.writeHead(404, { 'content-type': 'application/xml' });
              res.end('<Error><Code>NoSuchKey</Code><Message>no such key</Message></Error>');
            } else {
              res.writeHead(200, { 'content-type': found.type, 'content-length': found.body.length });
              res.end(found.body);
            }
          } else if (req.method === 'DELETE') {
            objects.delete(url);
            res.writeHead(204).end();
          } else {
            res.writeHead(405).end();
          }
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    test('puts, gets and deletes objects with signed requests', async () => {
      const s3 = createS3Storage({
        bucket: 'media-bucket',
        region: 'eu-central-1',
        endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        accessKeyId: 'test-key-id',
        secretAccessKey: 'test-secret',
      });
      expect(await s3.get(KEY)).toBeNull();
      await s3.put(KEY, Buffer.from('picture'), 'image/webp');
      expect(objects.get(`/media-bucket/${KEY}`)).toEqual({ body: Buffer.from('picture'), type: 'image/webp' });
      expect(await s3.get(KEY)).toEqual({ body: Buffer.from('picture'), contentType: 'image/webp' });
      await s3.delete(KEY);
      expect(await s3.get(KEY)).toBeNull();
      expect(seen.length).toBeGreaterThanOrEqual(5);
      expect(seen.every((request) => request.signed)).toBe(true);
      // A key the server could not have made is never asked for.
      const before = seen.length;
      expect(await s3.get('../../secrets')).toBeNull();
      expect(seen.length).toBe(before);
    });
  });
});
