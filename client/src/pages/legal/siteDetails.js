/**
 * What only the owner of the site knows, and the legal pages have to show: who
 * operates the site, how to reach them, who the accessibility coordinator is, and
 * when the texts were last updated. Each value comes from a Vite env variable and
 * may be empty; the pages show a visible "to be completed" marker in place of an
 * empty one, so a missing detail cannot go unnoticed.
 *
 * `reviewed` is true only when VITE_LEGAL_REVIEWED is exactly "true". Until then
 * every legal page carries a notice that its text is a draft.
 */
const clean = (value) => (typeof value === 'string' ? value.trim() : '');

const siteDetails = Object.freeze({
  /** The company or licensed dealer operating the site. */
  operatorName: clean(import.meta.env.VITE_LEGAL_OPERATOR_NAME),
  /** Its company / dealer number. */
  operatorId: clean(import.meta.env.VITE_LEGAL_OPERATOR_ID),
  address: clean(import.meta.env.VITE_LEGAL_ADDRESS),
  contactEmail: clean(import.meta.env.VITE_LEGAL_CONTACT_EMAIL),
  contactPhone: clean(import.meta.env.VITE_LEGAL_CONTACT_PHONE),
  coordinatorName: clean(import.meta.env.VITE_ACCESSIBILITY_COORDINATOR_NAME),
  coordinatorEmail: clean(import.meta.env.VITE_ACCESSIBILITY_COORDINATOR_EMAIL),
  coordinatorPhone: clean(import.meta.env.VITE_ACCESSIBILITY_COORDINATOR_PHONE),
  /** A date string, shown as written. */
  lastUpdated: clean(import.meta.env.VITE_LEGAL_LAST_UPDATED),
  reviewed: import.meta.env.VITE_LEGAL_REVIEWED === 'true',
});

export default siteDetails;
