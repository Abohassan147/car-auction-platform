/**
 * Resolves the message to show for a failed API call: the server's message, then the
 * transport error, then the caller's fallback. Every page goes through this instead
 * of reaching into `err.response.data` itself.
 * @param {*} err - The error (axios or plain).
 * @param {string} [fallback] - Shown when neither the server nor the error carries text.
 * @returns {string}
 */
export function getErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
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
