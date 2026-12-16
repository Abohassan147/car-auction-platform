/**
 * Which text a failed request shows: our own wording for a code we translate, in
 * Hebrew and Arabic; the server's message otherwise.
 */
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import i18n from 'i18next';
import { getErrorCode, getErrorMessage } from './errorHandler';

const failure = (code, message = 'Server said so') => ({ response: { data: { code, message } } });

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: {
      en: { translation: { errors: { AUCTION_ENDED: 'This auction has ended.' } } },
      ar: { translation: { errors: { AUCTION_ENDED: 'انتهى هذا المزاد.' } } },
    },
  });
});
afterEach(() => i18n.changeLanguage('en'));

describe('getErrorMessage', () => {
  test('in English the server message is kept: it is already English and more specific', () => {
    expect(getErrorMessage(failure('AUCTION_ENDED', 'Auction ended at 14:00'))).toBe('Auction ended at 14:00');
  });

  test('in another language a known code is shown in that language', async () => {
    await i18n.changeLanguage('ar');
    expect(getErrorMessage(failure('AUCTION_ENDED'))).toBe('انتهى هذا المزاد.');
  });

  test('a code with no translation falls back to the server message, then the fallback', async () => {
    await i18n.changeLanguage('ar');
    expect(getErrorMessage(failure('SOMETHING_NEW'))).toBe('Server said so');
    expect(getErrorMessage({ message: 'Network Error' })).toBe('Network Error');
    expect(getErrorMessage(null, 'Try again')).toBe('Try again');
  });

  test('the code is read from the response', () => {
    expect(getErrorCode(failure('BID_TOO_LOW'))).toBe('BID_TOO_LOW');
    expect(getErrorCode({})).toBeNull();
  });
});
