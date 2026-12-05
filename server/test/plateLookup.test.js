/**
 * Focused tests for the plate verification flow:
 * - normalizePlateNumber input cleaning
 * - verifyPlate outcome mapping (found / not_found / invalid_format / upstream_error)
 * - exact-match data.gov.il query (filters on mispar_rechev, leading zeros dropped)
 * - postVerifyPlate HTTP status mapping (200 for a genuine not-found, 400/503 otherwise)
 *
 * Run with: npm test (node --test). No database needed — ApiLog writes are
 * best-effort and time out fast via the shortened mongoose buffer timeout.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

// Fail ApiLog writes fast instead of buffering for 10s while disconnected.
mongoose.set('bufferTimeoutMS', 20);

process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const { normalizeMongoUri } = await import('../src/config/env.js');
const { normalizePlateNumber, verifyPlate } = await import('../src/services/plateLookup.js');
const { postVerifyPlate } = await import('../src/controllers/integrationController.js');

const SAMPLE_RECORD = {
  mispar_rechev: 44369402,
  tozeret_nm: 'מזדה תאילנד',
  degem_nm: 'DJ6HV',
  kinuy_mishari: 'MAZDA 2',
  shnat_yitzur: 2021,
  tzeva_rechev: 'כסף',
  baalut: 'סוחר',
  tokef_dt: '2027-01-02',
  misgeret: 'MMZDJ6HVAZW627700',
  sug_delek_nm: 'בנזין',
  ramat_gimur: 'DYNAMIC',
};

/** Installs a fetch mock and returns a log of requested URLs. */
function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push(String(url));
    return handler(String(url), opts);
  };
  return calls;
}

const okResponse = (records) => ({
  ok: true,
  json: async () => ({ success: true, result: { records } }),
});

/** Minimal Express res mock capturing status code and JSON body. */
function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

describe('normalizeMongoUri', () => {
  test('rejects a non-Mongo URI scheme with a descriptive error', () => {
    assert.throws(() => normalizeMongoUri('https://localhost:27017/test?retryWrites=true'), /MongoDB URI/i);
  });

  test('preserves the configured target database and query-string options', () => {
    process.env.MONGO_DB_NAME = 'car_auction';
    const uri = 'mongodb://localhost:27017/legacy?retryWrites=true&w=majority';
    const result = normalizeMongoUri(uri);
    assert.equal(result, 'mongodb://localhost:27017/car_auction?retryWrites=true&w=majority');
  });
});

describe('normalizePlateNumber', () => {
  test('strips spaces, dashes and non-digits', () => {
    assert.equal(normalizePlateNumber(' 12-345-67 '), '1234567');
    assert.equal(normalizePlateNumber('12a34b567'), '1234567');
  });

  test('preserves leading zeros', () => {
    assert.equal(normalizePlateNumber('012-34-56'), '0123456');
  });

  test('handles empty/nullish input', () => {
    assert.equal(normalizePlateNumber(''), '');
    assert.equal(normalizePlateNumber(null), '');
    assert.equal(normalizePlateNumber(undefined), '');
  });
});

describe('verifyPlate', () => {
  test('rejects plates outside 5-8 digits with invalid_format', async () => {
    const out = await verifyPlate('1234');
    assert.equal(out.found, false);
    assert.equal(out.reason, 'invalid_format');

    const out2 = await verifyPlate('123456789');
    assert.equal(out2.found, false);
    assert.equal(out2.reason, 'invalid_format');
  });

  test('found: maps government record and queries by exact mispar_rechev filter', async () => {
    const calls = mockFetch(() => okResponse([SAMPLE_RECORD]));
    const out = await verifyPlate('44-369-402');
    assert.equal(out.found, true);
    assert.equal(out.normalizedPlate, '44369402');
    assert.equal(out.governmentMeta.make, 'מזדה תאילנד');
    assert.equal(out.governmentMeta.kinuyMishari, 'MAZDA 2');
    assert.equal(out.governmentMeta.year, 2021);
    assert.equal(out.governmentMeta.vin, 'MMZDJ6HVAZW627700');
    // exact-match filter, not fuzzy q= search
    assert.match(calls[0], /filters=/);
    assert.ok(calls[0].includes(encodeURIComponent('{"mispar_rechev":44369402}')));
    assert.doesNotMatch(calls[0], /[?&]q=/);
  });

  test('found result is cached: second call does not hit the API', async () => {
    const calls = mockFetch(() => okResponse([SAMPLE_RECORD]));
    const out = await verifyPlate('44369402'); // cached by previous test too
    assert.equal(out.found, true);
    assert.equal(calls.length, 0);
  });

  test('leading zeros: query uses numeric value, normalizedPlate keeps zeros', async () => {
    const calls = mockFetch(() => okResponse([]));
    const out = await verifyPlate('01234-56');
    assert.equal(out.found, false);
    assert.equal(out.reason, 'not_found');
    assert.equal(out.normalizedPlate, '0123456');
    assert.ok(calls[0].includes(encodeURIComponent('{"mispar_rechev":123456}')));
  });

  test('no matching record → not_found', async () => {
    mockFetch(() => okResponse([]));
    const out = await verifyPlate('7654321');
    assert.equal(out.found, false);
    assert.equal(out.reason, 'not_found');
    assert.match(out.error, /not found/i);
  });

  test('network failure → upstream_error after retries', async () => {
    mockFetch(() => { throw new Error('network unreachable'); });
    const out = await verifyPlate('7654329');
    assert.equal(out.found, false);
    assert.equal(out.reason, 'upstream_error');
  });

  test('non-OK upstream response → upstream_error', async () => {
    mockFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
    const out = await verifyPlate('7654328');
    assert.equal(out.found, false);
    assert.equal(out.reason, 'upstream_error');
  });
});

describe('postVerifyPlate HTTP status mapping', () => {
  test('genuine not-found returns 200 with found:false (not a route-style 404)', async () => {
    mockFetch(() => okResponse([]));
    const res = mockRes();
    await postVerifyPlate({ body: { plateNumber: '7654327' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.found, false);
    assert.equal(res.body.reason, 'not_found');
  });

  test('found returns 200 with governmentMeta', async () => {
    mockFetch(() => okResponse([SAMPLE_RECORD]));
    const res = mockRes();
    await postVerifyPlate({ body: { plateNumber: '44369402' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.found, true);
    assert.ok(res.body.governmentMeta);
  });

  test('invalid format returns 400', async () => {
    const res = mockRes();
    await postVerifyPlate({ body: { plateNumber: '12' } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.reason, 'invalid_format');
  });

  test('upstream failure returns 503', async () => {
    mockFetch(() => { throw new Error('connect ECONNREFUSED'); });
    const res = mockRes();
    await postVerifyPlate({ body: { plateNumber: '7654326' } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.reason, 'upstream_error');
  });

  test('missing body returns 400 invalid_format', async () => {
    const res = mockRes();
    await postVerifyPlate({}, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.reason, 'invalid_format');
  });
});
