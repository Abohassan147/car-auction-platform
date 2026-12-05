/**
 * Regression tests for the phase-1 security fixes:
 * - H1: cancelled / paused auctions are never auto-finalized into 'sold'
 * - H2: TRUST_PROXY parsing and the rate-limit key no longer trusting X-Forwarded-For
 * - H3: 5xx responses hide the stack and internal message in production
 * - H4: user input is escaped before reaching a $regex filter
 * - M7: createAuction accepts endsAt without startsAt, still rejects endsAt < startsAt
 *
 * Run with: npm test (node --test). No database needed — every unit here is pure.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { escapeRegExp, safeUserRegex } = await import('../src/utils/regex.js');
const { parseTrustProxy, config } = await import('../src/config/env.js');
const { isAuctionFinalizable } = await import('../src/services/auctionFinalization.js');
const { schemas } = await import('../src/middlewares/validation.js');
const { rateLimit } = await import('../src/middlewares/rateLimit.js');
const { errorHandler } = await import('../src/middlewares/error.js');

describe('H4 — regex escaping for user search input', () => {
  test('metacharacters are escaped so the pattern matches literally', () => {
    assert.equal(escapeRegExp('(.*a){30}b'), '\\(\\.\\*a\\)\\{30\\}b');
    const re = safeUserRegex('(.*a){30}b');
    assert.ok(re.test('xx(.*a){30}b'));
    assert.ok(!re.test('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaab'));
  });

  test('exact mode anchors the whole field, case-insensitively', () => {
    const re = safeUserRegex('bmw', { exact: true });
    assert.ok(re.test('BMW'));
    assert.ok(!re.test('BMW X5'));
  });

  test('empty or whitespace input yields null; long input is capped', () => {
    assert.equal(safeUserRegex('   '), null);
    assert.equal(safeUserRegex(undefined), null);
    const re = safeUserRegex('a'.repeat(500), { maxLength: 10 });
    assert.equal(re.source, 'a'.repeat(10));
  });
});

describe('H2 — TRUST_PROXY parsing and rate-limit key', () => {
  test('unset, "false" and "0" disable proxy trust', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy(''), false);
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('0'), false);
  });

  test('"true" trusts every hop; a number is a hop count; strings pass through', () => {
    assert.equal(parseTrustProxy('true'), true);
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('loopback'), 'loopback');
  });

  test('config defaults to not trusting the proxy', () => {
    assert.equal(config.trustProxy, false);
  });

  test('a spoofed X-Forwarded-For does not open a fresh bucket', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const responses = [];
    const makeReq = (xff) => ({ ip: '10.0.0.5', headers: { 'x-forwarded-for': xff }, socket: {} });
    const makeRes = () => {
      const res = { headers: {}, statusCode: 200 };
      res.set = (k, v) => { res.headers[k] = v; return res; };
      res.status = (code) => { res.statusCode = code; return res; };
      res.json = (body) => { responses.push({ status: res.statusCode, body }); return res; };
      return res;
    };
    let passed = 0;
    for (let i = 0; i < 4; i += 1) {
      limiter(makeReq(`1.2.3.${i}`), makeRes(), () => { passed += 1; });
    }
    assert.equal(passed, 2, 'only `max` requests pass regardless of the forged header');
    assert.equal(responses.length, 2);
    assert.ok(responses.every((r) => r.status === 429));
  });
});

describe('H1 — cancelled and paused auctions are not finalizable', () => {
  test('live/upcoming/draft auctions can be finalized', () => {
    for (const status of ['live', 'upcoming', 'draft']) {
      assert.equal(isAuctionFinalizable({ status }), true, status);
    }
  });

  test('ended, sold, cancelled and paused auctions are left alone', () => {
    for (const status of ['ended', 'sold', 'cancelled', 'paused']) {
      assert.equal(isAuctionFinalizable({ status }), false, status);
    }
    assert.equal(isAuctionFinalizable(null), false);
  });
});

describe('M7 — createAuction endsAt validation', () => {
  const base = { carId: '6ad4ec35f44cb5e27755bd13', startPrice: 100 };

  test('endsAt alone is accepted (startsAt defaults to now in the controller)', () => {
    const { error } = schemas.createAuction.validate({ ...base, endsAt: '2030-01-01T00:00:00Z' });
    assert.equal(error, undefined);
  });

  test('endsAt before startsAt is still rejected', () => {
    const { error } = schemas.createAuction.validate({
      ...base,
      startsAt: '2030-01-02T00:00:00Z',
      endsAt: '2030-01-01T00:00:00Z',
    });
    assert.ok(error, 'expected a validation error');
  });

  test('endsAt after startsAt is accepted', () => {
    const { error } = schemas.createAuction.validate({
      ...base,
      startsAt: '2030-01-01T00:00:00Z',
      endsAt: '2030-01-02T00:00:00Z',
    });
    assert.equal(error, undefined);
  });
});

describe('H3 — error handler output', () => {
  const run = (err) => {
    let captured;
    const res = {
      status(code) { this.code = code; return this; },
      json(body) { captured = { status: this.code, body }; return this; },
    };
    const originalError = console.error;
    console.error = () => {};
    try {
      errorHandler(err, { requestId: 'req-1' }, res, () => {});
    } finally {
      console.error = originalError;
    }
    return captured;
  };

  test('outside production a 500 carries the stack for debugging', () => {
    const out = run(new Error('mongo exploded'));
    assert.equal(out.status, 500);
    assert.equal(out.body.message, 'mongo exploded');
    assert.ok(typeof out.body.stack === 'string');
  });

  test('in production a 500 hides the stack and the internal message', () => {
    const previous = config.isProduction;
    config.isProduction = true;
    try {
      const out = run(new Error('mongo exploded'));
      assert.equal(out.status, 500);
      assert.equal(out.body.message, 'Internal server error');
      assert.equal(out.body.stack, undefined);
      assert.equal(out.body.requestId, 'req-1');
    } finally {
      config.isProduction = previous;
    }
  });

  test('4xx messages are passed through unchanged in production', () => {
    const previous = config.isProduction;
    config.isProduction = true;
    try {
      const err = Object.assign(new Error('Auction not found'), { status: 404 });
      const out = run(err);
      assert.equal(out.status, 404);
      assert.equal(out.body.message, 'Auction not found');
      assert.equal(out.body.stack, undefined);
    } finally {
      config.isProduction = previous;
    }
  });
});
