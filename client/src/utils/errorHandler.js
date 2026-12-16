import i18n from 'i18next';

/**
 * Resolves the message to show for a failed API call: our own wording for the server's
 * error code when the page is in Hebrew or Arabic, else the server's message, then the
 * transport error, then the caller's fallback. The server writes its messages in
 * English, so in English they are kept: they are often more specific. Every page goes through this instead
 * of reaching into `err.response.data` itself.
 * @param {*} err - The error (axios or plain).
 * @param {string} [fallback] - Shown when neither the server nor the error carries text.
 * @returns {string}
 */
export function getErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  const code = err?.response?.data?.code;
  if (typeof code === 'string' && i18n.isInitialized && i18n.resolvedLanguage !== 'en') {
    const key = `errors.${code}`;
    if (i18n.exists(key)) return i18n.t(key);
  }
  return err?.response?.data?.message || err?.message || fallback;
}

/**
 * The machine-readable code the server attached to the failure, if any.
 * @param {*} err
 * @returns {string|null}
 */
export function getErrorCode(err) {
  const code = err?.response?.data?.code;
  return typeof code === 'string' ? code : null;
}
