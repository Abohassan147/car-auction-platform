/**
 * Car listings over HTTP: creating one from a registry-verified plate, who may edit or
 * remove it, and who may reuse a plate. Covers what the car rules in
 * server/test/ownershipAndTickets.test.js covered for the old server.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { OWNER_AUCTION_SELF_CANCEL_WINDOW_MS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { adminAuditLog, cars } from '../src/db/schema.ts';
import type { Category, User } from '../src/db/schema.ts';
import { isStorableImageRef } from '../src/services/media.ts';
import { createHarness, makeAccount, signIn, type Client, type Harness } from './support/app.ts';
import { getAuction, makeAuction, makeCar, makeCategory, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let seller: User;
let other: User;
let admin: User;
let category: Category;
let client: Client;

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  const { db } = database;
  await resetDatabase(db);
  h.registry.clear();
  h.registryDown = false;
  [seller, other, admin] = await Promise.all([makeAccount(db), makeAccount(db), makeAccount(db, { role: 'admin' })]);
  category = await makeCategory(db);
  client = await signIn(h, seller);
  h.registerPlate('1234567');
});

const listing = (overrides: Record<string, unknown> = {}) => ({
  plateNumber: '12-345-67',
  categoryId: category.id,
  mileage: 85_000,
  hand: 2,
  description: 'Well kept',
  ...overrides,
});
const activeCars = () => database.db.select().from(cars).where(eq(cars.plateNumber, '1234567'));

describe('image references', () => {
  test("only uploaded keys and the app's own paths can be stored", () => {
    for (const ok of ['/demo-cars/1.jpg', 'car-images/2026/ab12.jpg', 'a.png'])
      expect(isStorableImageRef(ok), ok).toBe(true);
    for (const bad of [
      'https://evil.example/x.jpg',
      'http://127.0.0.1/admin',
      '//evil.example/x.jpg',
      'data:image/png;base64,AAAA',
      'blob:https://app/1',
      'javascript:alert(1)',
      '../secret',
      'car-images/../../etc/passwd',
      '.env',
      'a b.jpg',
      '',
    ]) {
      expect(isStorableImageRef(bad), bad).toBe(false);
    }
  });
});

describe('POST /api/cars', () => {
  test('takes the vehicle facts from the registry, not from the form', async () => {
    h.registerPlate('1234567', { make: 'Toyota', model: 'Corolla', year: 2019, color: 'White', vin: 'JT123' });
    const res = await client.post(
      '/api/cars',
      listing({ make: 'Ferrari', model: 'F8', year: 2024, color: 'Red', vin: 'FAKE', images: ['/demo-cars/1.jpg'] })
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      plateNumber: '1234567',
      make: 'Toyota',
      model: 'Corolla',
      year: 2019,
      color: 'White',
      vin: 'JT123',
      mileage: 85_000,
      hand: 2,
      governmentVerified: true,
      governmentalMeta: { ownership: 'Private', licenseValidUntil: '2027-01-01' },
      createdBy: seller.id,
      images: ['/demo-cars/1.jpg'],
    });
    expect(res.json()._id).toBe(res.json().id);
    // The seller's values fill only what the registry does not know.
    h.registerPlate('7654321', { make: 'Mazda', model: '', year: null, color: '' });
    const partial = await client.post(
      '/api/cars',
      listing({ plateNumber: '7654321', model: '3', year: 2018, color: 'Blue' })
    );
    expect(partial.json()).toMatchObject({ make: 'Mazda', model: '3', year: 2018, color: 'Blue' });
    // With neither source giving a model and a year, there is nothing to list.
    h.registerPlate('2222222', { make: 'Mazda', model: '', year: null });
    const missing = await client.post('/api/cars', listing({ plateNumber: '2222222' }));
    expect(missing.statusCode).toBe(400);
    expect(missing.json().message).toMatch(/make, model and year/);
  });

  test('refuses plates the registry does not know, and says so when the registry is down', async () => {
    const unknown = await client.post('/api/cars', listing({ plateNumber: '99999999' }));
    expect([unknown.statusCode, unknown.json().code]).toEqual([400, 'PLATE_NOT_FOUND']);
    const malformed = await client.post('/api/cars', listing({ plateNumber: '12' }));
    expect([malformed.statusCode, malformed.json().code]).toEqual([400, 'INVALID_PLATE']);
    h.registryDown = true;
    const down = await client.post('/api/cars', listing());
    expect([down.statusCode, down.json().code]).toEqual([503, 'REGISTRY_UNAVAILABLE']);
    expect(await database.db.select().from(cars)).toHaveLength(0);
  });

  test('validates the form and who is asking', async () => {
    expect((await h.client().post('/api/cars', listing())).statusCode).toBe(401);
    const suspended = await signIn(h, await makeAccount(database.db, { status: 'SUSPENDED' }));
    expect((await suspended.post('/api/cars', listing())).json().code).toBe('ACCOUNT_RESTRICTED');

    const bad: Record<string, unknown>[] = [
      { categoryId: '2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4' },
      { categoryId: 'nope' },
      { mileage: -1 },
      { hand: 1.5 },
      { year: 1800 },
      { description: 'x'.repeat(5001) },
      { images: ['https://evil.example/tracker.gif'] },
      { images: ['data:image/png;base64,AAAA'] },
      { images: Array.from({ length: 11 }, (_, i) => `/demo-cars/${i}.jpg`) },
    ];
    for (const overrides of bad) {
      const res = await client.post('/api/cars', listing(overrides));
      expect(res.statusCode, JSON.stringify(overrides)).toBe(400);
    }
    expect(await database.db.select().from(cars)).toHaveLength(0);

    // Markup never reaches the stored text; an empty "hand" field means not given.
    const ok = await client.post('/api/cars', listing({ description: '<b>Great</b> <script>x</script>car', hand: '' }));
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ description: 'bGreat/b scriptx/scriptcar', hand: null });
  });

  test('a plate listed by someone else cannot be taken over', async () => {
    expect((await client.post('/api/cars', listing())).statusCode).toBe(201);
    const res = await (await signIn(h, other)).post('/api/cars', listing());
    expect([res.statusCode, res.json().code]).toEqual([409, 'PLATE_IN_USE']);
    expect(res.json().message).toMatch(/another seller/);
    expect((await activeCars()).filter((car) => car.deletedAt === null)).toHaveLength(1);
  });

  test('the owner may relist a plate once its auctions are finished unsold, never while one is open or after a sale', async () => {
    const { db } = database;
    const first = (await client.post('/api/cars', listing())).json();
    const [stored] = await db.select().from(cars).where(eq(cars.id, first._id));

    const open = await makeAuction(db, stored!);
    const blocked = await client.post('/api/cars', listing());
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().message).toMatch(/active auction/);

    await db.execute(`update auctions set status = 'ended' where id = '${open.id}'`);
    const relisted = await client.post('/api/cars', listing({ description: 'Second try' }));
    expect(relisted.statusCode).toBe(201);
    expect(relisted.json()._id).not.toBe(first._id);
    // The old listing is kept, marked removed; its auction keeps its outcome.
    const rows = await activeCars();
    expect(rows).toHaveLength(2);
    expect(rows.filter((car) => car.deletedAt === null).map((car) => car.id)).toEqual([relisted.json()._id]);
    expect((await getAuction(db, open.id)).status).toBe('ended');

    const [current] = await db.select().from(cars).where(eq(cars.id, relisted.json()._id));
    await makeAuction(db, current!, { status: 'sold', endsAt: new Date(Date.now() - 1000) });
    const afterSale = await client.post('/api/cars', listing());
    expect(afterSale.statusCode).toBe(409);
    expect(afterSale.json().message).toMatch(/sold/);
  });

  test('two simultaneous listings of one plate create one car', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => client.post('/api/cars', listing())));
    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses.filter((status) => status >= 500)).toEqual([]);
    expect((await activeCars()).filter((car) => car.deletedAt === null)).toHaveLength(1);
    expect(statuses[0]).toBe(201);
  });
});

describe('PUT /api/cars/:id', () => {
  test('the owner may change the description and photos, nothing else', async () => {
    const car = await makeCar(database.db, seller);
    const res = await client.put(`/api/cars/${car.id}`, { description: 'New text', images: ['/demo-cars/2.jpg'] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ description: 'New text', images: ['/demo-cars/2.jpg'], make: 'Toyota' });

    const forbidden = await client.put(`/api/cars/${car.id}`, { description: 'x', mileage: 10, make: 'BMW' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().message).toMatch(/mileage, make/);
    expect((await client.put(`/api/cars/${car.id}`, { images: ['https://x.example/a.jpg'] })).statusCode).toBe(400);
    expect((await (await signIn(h, other)).put(`/api/cars/${car.id}`, { description: 'mine now' })).statusCode).toBe(
      403
    );
    expect((await h.client().put(`/api/cars/${car.id}`, { description: 'x' })).statusCode).toBe(401);
    expect((await client.put('/api/cars/2f1b6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4', { description: 'x' })).statusCode).toBe(
      404
    );
    const [stored] = await database.db.select().from(cars).where(eq(cars.id, car.id));
    expect(stored).toMatchObject({ description: 'New text', mileage: 0, make: 'Toyota' });
  });

  test('an administrator may change any field; a new plate is checked against the registry and recorded', async () => {
    const car = await makeCar(database.db, seller, { plateNumber: '1111111' });
    const adminClient = await signIn(h, admin);
    const res = await adminClient.put(`/api/cars/${car.id}`, { mileage: 120_000, isDamaged: true });
    expect(res.json()).toMatchObject({ mileage: 120_000, isDamaged: true, plateNumber: '1111111' });

    expect((await adminClient.put(`/api/cars/${car.id}`, { plateNumber: '5555555' })).statusCode).toBe(400);
    h.registerPlate('5555555', { ownership: 'Leasing' });
    const moved = await adminClient.put(`/api/cars/${car.id}`, { plateNumber: '55-555-55' });
    expect(moved.json()).toMatchObject({ plateNumber: '5555555', governmentalMeta: { ownership: 'Leasing' } });
    const entries = await database.db.select().from(adminAuditLog);
    expect(entries.at(-1)).toMatchObject({
      actorId: admin.id,
      action: 'update_car',
      metadata: { plateBefore: '1111111', plateAfter: '5555555' },
    });

    // Not onto a plate that is already listed.
    await makeCar(database.db, other, { plateNumber: '1234567' });
    const taken = await adminClient.put(`/api/cars/${car.id}`, { plateNumber: '1234567' });
    expect([taken.statusCode, taken.json().code]).toEqual([409, 'PLATE_IN_USE']);
  });
});

describe('DELETE /api/cars/:id', () => {
  test('the owner may remove a fresh listing with no open auction', async () => {
    const { db } = database;
    const car = await makeCar(db, seller);
    expect((await (await signIn(h, other)).delete(`/api/cars/${car.id}`)).statusCode).toBe(403);

    const withAuction = await makeCar(db, seller);
    await makeAuction(db, withAuction);
    const blocked = await client.delete(`/api/cars/${withAuction.id}`);
    expect([blocked.statusCode, blocked.json().code]).toEqual([403, 'CAR_HAS_ACTIVE_AUCTION']);

    const old = await makeCar(db, seller, {
      createdAt: new Date(Date.now() - OWNER_AUCTION_SELF_CANCEL_WINDOW_MS - 1000),
    });
    const expired = await client.delete(`/api/cars/${old.id}`);
    expect([expired.statusCode, expired.json().code]).toEqual([403, 'REMOVE_WINDOW_EXPIRED']);

    expect((await client.delete(`/api/cars/${car.id}`)).json()).toEqual({ ok: true });
    const [stored] = await db.select().from(cars).where(eq(cars.id, car.id));
    expect(stored!.deletedAt).not.toBeNull();
    expect((await client.delete(`/api/cars/${car.id}`)).statusCode).toBe(404);
    expect((await client.put(`/api/cars/${car.id}`, { description: 'x' })).statusCode).toBe(404);
  });

  test('an administrator may always remove one, cancelling its open auction; a sold car stays', async () => {
    const { db } = database;
    const adminClient = await signIn(h, admin);
    const car = await makeCar(db, seller, {
      createdAt: new Date(Date.now() - 10 * OWNER_AUCTION_SELF_CANCEL_WINDOW_MS),
    });
    const finished = await makeAuction(db, car, { status: 'ended', endsAt: new Date(Date.now() - 1000) });
    const open = await makeAuction(db, car);

    expect((await adminClient.delete(`/api/cars/${car.id}`)).statusCode).toBe(200);
    expect((await getAuction(db, open.id)).status).toBe('cancelled');
    expect((await getAuction(db, finished.id)).status).toBe('ended');
    expect((await db.select().from(adminAuditLog))[0]).toMatchObject({
      action: 'delete_car',
      metadata: { cancelledAuctions: 1 },
    });
    // Its auctions are gone from the public list.
    expect((await h.client().get('/api/auctions')).json().total).toBe(0);

    const soldCar = await makeCar(db, seller);
    await makeAuction(db, soldCar, { status: 'sold', endsAt: new Date(Date.now() - 1000) });
    const kept = await adminClient.delete(`/api/cars/${soldCar.id}`);
    expect([kept.statusCode, kept.json().code]).toEqual([403, 'CAR_SOLD']);
  });
});
