/**
 * Tests for the bidding-eligibility rules enforced by placeBid:
 * - administrator accounts are refused outright (they moderate the market)
 * - a seller cannot bid on their own auction
 * - an auction whose seller cannot be resolved refuses bids (fail closed)
 *
 * Run with: npm test (node --test). No database needed — the rules are pure.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { adminBidRejection, sellerBidRejection } = await import('../src/utils/bidEligibility.js');

describe('adminBidRejection', () => {
  test('admin accounts are refused with 403', () => {
    const refusal = adminBidRejection({ _id: 'a1', role: 'admin' });
    assert.equal(refusal?.status, 403);
    assert.match(refusal.message, /Administrators cannot place bids/);
  });

  test('ordinary users are allowed', () => {
    assert.equal(adminBidRejection({ _id: 'u1', role: 'user' }), null);
  });

  test('a missing user is refused, not allowed through', () => {
    assert.equal(adminBidRejection(undefined)?.status, 401);
    assert.equal(adminBidRejection(null)?.status, 401);
  });
});

describe('sellerBidRejection', () => {
  test('the seller bidding on their own auction is refused with 403', () => {
    const refusal = sellerBidRejection('507f1f77bcf86cd799439011', '507f1f77bcf86cd799439011');
    assert.equal(refusal?.status, 403);
    assert.match(refusal.message, /own auctions/);
  });

  test('id types differing (ObjectId-like object vs string) still match the seller', () => {
    const objectIdLike = { toString: () => '507f1f77bcf86cd799439011' };
    assert.equal(sellerBidRejection(objectIdLike, '507f1f77bcf86cd799439011')?.status, 403);
  });

  test('a different bidder is allowed', () => {
    assert.equal(
      sellerBidRejection('507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'),
      null
    );
  });

  test('fails closed when the seller cannot be resolved', () => {
    for (const unresolved of [null, undefined, '']) {
      const refusal = sellerBidRejection(unresolved, '507f1f77bcf86cd799439012');
      assert.equal(refusal?.status, 409, `expected refusal for seller=${String(unresolved)}`);
    }
  });

  test('fails closed when the bidder id is missing', () => {
    assert.equal(sellerBidRejection('507f1f77bcf86cd799439011', null)?.status, 401);
  });
});
