/**
 * The maintenance gate (middlewares/maintenance.js) against a real MongoDB: while
 * SystemConfig.maintenanceMode is on, anonymous and ordinary callers get 503 outside
 * the always-open prefixes, administrators and the auth/admin/policy routes pass,
 * and switching the flag off through saveSystemConfig takes effect at once.
 *
 * Run with: npm test. Uses mongodb-memory-server unless MONGO_TEST_URI is set.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb, makeUser } from '../test-utils/db.js';

const { maintenanceGate, ALWAYS_OPEN_PREFIXES } = await import('../src/middlewares/maintenance.js');
const { loadSystemConfig, saveSystemConfig } = await import('../src/services/systemConfig.js');
const { signSessionToken } = await import('../src/utils/sessionToken.js');
const { invalidateCache } = await import('../src/utils/responseCache.js');

let db;

before(async () => {
  db = await startTestDb();
});
after(async () => {
  await db.stop();
});
beforeEach(async () => {
  await db.reset();
  invalidateCache('system:config');
});

async function setMaintenance(on) {
  const config = await loadSystemConfig();
  config.maintenanceMode = on;
  await saveSystemConfig(config);
}

/** Runs the gate for a path, optionally as the holder of `token`. */
async function pass(path, token) {
  const req = { path, headers: token ? { authorization: `Bearer ${token}` } : {} };
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  let nextArg = 'not called';
  await maintenanceGate(req, res, (arg) => { nextArg = arg; });
  return { next: nextArg === undefined, error: nextArg instanceof Error ? nextArg : null, res };
}

describe('maintenanceGate', () => {
  test('is transparent while the flag is off', async () => {
    const { next } = await pass('/auctions');
    assert.equal(next, true);
  });

  test('answers 503 with a code and Retry-After to anonymous callers while on', async () => {
    await setMaintenance(true);
    const { next, res } = await pass('/auctions');
    assert.equal(next, false);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'MAINTENANCE_MODE');
    assert.equal(res.headers['Retry-After'], '600');
  });

  test('keeps the auth, admin and policy routes open so an admin can sign in and switch it off', async () => {
    await setMaintenance(true);
    assert.deepEqual(ALWAYS_OPEN_PREFIXES, ['/auth/', '/admin/', '/policy']);
    for (const path of ['/auth/login', '/admin/system-config', '/policy']) {
      const { next } = await pass(path);
      assert.equal(next, true, `${path} should stay open`);
    }
  });

  test('lets administrators through and blocks ordinary accounts, even with a valid token', async () => {
    await setMaintenance(true);
    const admin = await makeUser({ role: 'admin' });
    const user = await makeUser();
    assert.equal((await pass('/auctions', signSessionToken(admin))).next, true);
    const blocked = await pass('/auctions', signSessionToken(user));
    assert.equal(blocked.next, false);
    assert.equal(blocked.res.statusCode, 503);
    // A garbage token is treated like no token, not like an error.
    const garbage = await pass('/auctions', 'not-a-jwt');
    assert.equal(garbage.error, null);
    assert.equal(garbage.res.statusCode, 503);
  });

  test('switching the flag off through saveSystemConfig takes effect without waiting for the cache', async () => {
    await setMaintenance(true);
    assert.equal((await pass('/auctions')).res.statusCode, 503);
    await setMaintenance(false);
    assert.equal((await pass('/auctions')).next, true);
  });
});
