import createError from 'http-errors';
import { normalizeLanguage } from '../constants/languages.js';

export const SMS_MESSAGE_TYPES = {
  PHONE_VERIFY: 'PHONE_VERIFY',
  LOGIN_OTP: 'LOGIN_OTP',
};

const SMS_TEMPLATES = {
  [SMS_MESSAGE_TYPES.PHONE_VERIFY]: {
    en: ({ code, minutes }) => `Your phone verification code is ${code}. It expires in ${minutes} minutes.`,
    he: ({ code, minutes }) => `קוד אימות הטלפון שלך הוא ${code}. תוקף הקוד ${minutes} דקות.`,
    ar: ({ code, minutes }) => `رمز التحقق من الهاتف هو ${code}. صالح لمدة ${minutes} دقائق.`,
  },
  [SMS_MESSAGE_TYPES.LOGIN_OTP]: {
    en: ({ code, minutes }) => `Your login code is ${code}. It expires in ${minutes} minutes.`,
    he: ({ code, minutes }) => `קוד ההתחברות שלך הוא ${code}. תוקף הקוד ${minutes} דקות.`,
    ar: ({ code, minutes }) => `رمز تسجيل الدخول هو ${code}. صالح لمدة ${minutes} دقائق.`,
  },
};

/**
 * Renders a localized SMS message body for a given message type, language, and parameters, falling
 * back to English when the requested language is unavailable.
 * @param {Object} input - Render parameters.
 * @param {string} input.type - The SMS message type (see SMS_MESSAGE_TYPES).
 * @param {string} input.language - Preferred language code.
 * @param {Object} input.params - Interpolation values for the template.
 * @returns {string} The rendered SMS body.
 * @throws {HttpError} 400 when the message type is unsupported.
 */
export function renderSmsTemplate({ type, language, params }) {
  const lang = normalizeLanguage(language);
  const templateGroup = SMS_TEMPLATES[type];
  if (!templateGroup) throw createError(400, 'Unsupported SMS message type');
  const template = templateGroup[lang] || templateGroup.en;
  return template(params || {});
}
