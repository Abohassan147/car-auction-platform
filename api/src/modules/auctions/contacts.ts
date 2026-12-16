/**
 * Keeping contact details out of a listing's public text.
 *
 * Buyer and seller are put in touch by the site once an auction is sold. A phone
 * number or an address written into the description lets them meet before that, off
 * the site, with none of what the site records about a sale. The text is stored as
 * the seller wrote it; what is hidden is hidden when it is shown to someone else.
 */

const HIDDEN = '•••';

/** An email address. */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** A web address, with or without the scheme, including the messaging short links. */
const LINK = /(?:https?:\/\/|www\.)\S+|\b(?:wa\.me|t\.me|bit\.ly|facebook\.com|instagram\.com)\/\S*/gi;
/**
 * A run of digits written the way phone numbers are: digits with spaces, dots,
 * dashes or brackets between them. Whether it is a phone number is decided by how
 * many digits it holds (see below).
 */
const DIGIT_RUN = /\(?\+?\d[\d\s().-]{6,}\d/g;
/** Phone numbers have at least nine digits; plates, prices, years and mileage have fewer. */
const PHONE_MIN_DIGITS = 9;

/**
 * The text with email addresses, links and phone numbers replaced by a marker.
 * A price ("45,000"), a mileage ("120,000 km"), a year or a plate number is left alone.
 */
export function maskContacts(text: string): string {
  return text
    .replace(EMAIL, HIDDEN)
    .replace(LINK, HIDDEN)
    .replace(DIGIT_RUN, (run) => (run.replace(/\D/g, '').length >= PHONE_MIN_DIGITS ? HIDDEN : run));
}
