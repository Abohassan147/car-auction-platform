/**
 * What is hidden from a listing's public text, and what is left alone.
 */
import { describe, expect, test } from 'vitest';
import { maskContacts } from '../src/modules/auctions/contacts.ts';

describe('maskContacts', () => {
  test('phone numbers, however they are written, are hidden', () => {
    for (const phone of [
      '050-1234567',
      '0501234567',
      '050 123 4567',
      '+972-50-123-4567',
      '+972501234567',
      '04-6123456',
      '(050) 123.4567',
    ]) {
      expect(maskContacts(`Call me ${phone} today`), phone).toBe('Call me ••• today');
    }
  });

  test('email addresses and links are hidden', () => {
    expect(maskContacts('write to dana.levi+cars@mail.co.il')).toBe('write to •••');
    expect(maskContacts('more photos: https://example.com/album?id=7 and www.example.com')).toBe(
      'more photos: ••• and •••'
    );
    expect(maskContacts('whatsapp wa.me/972501234567')).toBe('whatsapp •••');
  });

  test('prices, mileage, years and plate numbers are left alone', () => {
    const text = 'Toyota Corolla 2019, 120,000 km, plate 12-345-67, asking 45,000, second hand. טסט עד 06/2027';
    expect(maskContacts(text)).toBe(text);
    expect(maskContacts('رقم اللوحة 1234567 والسعر 38000')).toBe('رقم اللوحة 1234567 والسعر 38000');
  });

  test('a text with nothing to hide comes back as it was', () => {
    expect(maskContacts('')).toBe('');
    expect(maskContacts('One owner, garage kept.')).toBe('One owner, garage kept.');
  });
});
