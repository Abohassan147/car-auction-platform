/**
 * Whether the site accepts this number. Codes are sent by SMS to Israeli numbers
 * only; the server refuses the rest, this says so before the form is sent.
 * @param {string} phone - As typed, or in international form.
 * @returns {boolean}
 */
export function isAcceptedPhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits.startsWith('+972');
  if (digits.startsWith('00')) return digits.startsWith('00972');
  // A local number (05x-...) or one typed without the plus.
  return digits.startsWith('0') || digits.startsWith('972');
}
