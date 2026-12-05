/**
 * The pure rules behind the security fixes: which address a limit is counted against,
 * which phone numbers are texted, and who hears that a second-chance offer was turned down.
 */
import { describe, expect, test } from 'vitest';
import { isAllowedPhone } from '@shared';
import { limitKeyOf } from '../src/http/address.ts';
import { PHONE_COUNTRY_MESSAGE, phone } from '../src/http/validation.ts';
import { toMessages, userRoom } from '../src/realtime/events.ts';

describe('the address a limit is counted against', () => {
  test('an IPv4 address is counted as itself', () => {
    expect(limitKeyOf('203.0.113.9')).toBe('203.0.113.9');
    expect(limitKeyOf(' 203.0.113.9 ')).toBe('203.0.113.9');
    expect(limitKeyOf('203.0.113.9')).not.toBe(limitKeyOf('203.0.113.10'));
  });

  test('an IPv4 client seen through an IPv6 socket is counted as its IPv4 address', () => {
    expect(limitKeyOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(limitKeyOf('::FFFF:203.0.113.9')).toBe('203.0.113.9');
  });

  test('every address in one IPv6 /64 is counted together, however it is written', () => {
    const key = limitKeyOf('2001:db8:1:2::1');
    expect(key).toBe('2001:db8:1:2::/64');
    for (const same of [
      '2001:db8:1:2::2',
      '2001:db8:1:2:ffff:ffff:ffff:ffff',
      '2001:0db8:0001:0002:0000:0000:0000:0001',
      '2001:DB8:1:2:AAAA:BBBB:CCCC:DDDD',
      '2001:db8:1:2::1%eth0',
    ]) {
      expect(limitKeyOf(same), same).toBe(key);
    }
    // A run of zeros inside the first four groups is still part of the prefix.
    expect(limitKeyOf('2001:db8::1')).toBe(limitKeyOf('2001:db8:0:0:1::'));
    expect(limitKeyOf('::1')).toBe(limitKeyOf('::2'));
  });

  test('another /64 is counted apart', () => {
    const key = limitKeyOf('2001:db8:1:2::1');
    for (const other of ['2001:db8:1:3::1', '2001:db8:2:2::1', '2001:db9:1:2::1', '2001:db8::1']) {
      expect(limitKeyOf(other), other).not.toBe(key);
    }
  });

  test('something that is not an address is no error, and a missing address is one bucket', () => {
    for (const odd of ['not an address', '::::', '1.2.3', '2001:db8:::1', '%', ':', 'ffff::ffff::ffff', '999.1.1.1']) {
      expect(typeof limitKeyOf(odd), odd).toBe('string');
    }
    expect(limitKeyOf(undefined)).toBe(limitKeyOf(null));
    expect(limitKeyOf('')).toBe(limitKeyOf(undefined));
    expect(limitKeyOf(undefined)).not.toBe(limitKeyOf('203.0.113.9'));
  });
});

describe('the numbers the site sends texts to', () => {
  test('are Israeli ones only', () => {
    for (const ok of ['+972501234567', '+97248123456']) expect(isAllowedPhone(ok), ok).toBe(true);
    for (const foreign of ['+15551234567', '+447911123456', '+971501234567', '+9705912345678', '+79161234567']) {
      expect(isAllowedPhone(foreign), foreign).toBe(false);
    }
  });

  test('the form field takes the local and international spellings and refuses another country by name', () => {
    for (const ok of ['050-123-4567', '0501234567', '972501234567', '00972501234567', '+972 50 123 4567']) {
      expect(phone.parse(ok), ok).toBe('+972501234567');
    }
    for (const foreign of ['+15551234567', '+44 7911 123456', '0015551234567']) {
      const result = phone.safeParse(foreign);
      expect(result.success, foreign).toBe(false);
      expect(result.error!.issues.map((issue) => issue.message)).toEqual([PHONE_COUNTRY_MESSAGE]);
    }
  });
});

describe('who hears that a second-chance offer was turned down', () => {
  const payload = { dealId: 'deal-1', auctionId: 'auction-1', buyerUserId: 'buyer', sellerUserId: 'seller' };

  test('the bidder it was made to, and not the seller, who never knew of it', () => {
    const messages = toMessages('deal.updated', { ...payload, state: 'declined' }, 'secret');
    expect(messages).toEqual([
      {
        room: userRoom('buyer'),
        event: 'me:deal',
        data: { dealId: 'deal-1', auctionId: 'auction-1', state: 'declined' },
      },
    ]);
    expect(messages.filter((message) => message.room === userRoom('seller'))).toEqual([]);
  });
});
