import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getErrorMessage } from '../utils/errorHandler';

/**
 * State machine for every "request a code, then confirm it" flow: email change,
 * password change, phone verification, phone login and password reset. The five
 * copies of this (each with its own seven useState calls) collapse into one hook.
 *
 * @param {Object} options
 * @param {(payload: object) => Promise<object>} options.request - Sends the code.
 * @param {(payload: object) => Promise<object>} options.verify - Confirms it; receives `{ code, ...extra }`.
 * @param {Function} [options.onRequested] - Called with the request response.
 * @param {Function} [options.onVerified] - Called with the verify response.
 * @param {string} [options.requestedMessage] - Fallback success text after the request.
 * @param {string} [options.verifiedMessage] - Fallback success text after verification.
 * @param {string} [options.requestErrorFallback]
 * @param {string} [options.verifyErrorFallback]
 * @returns {{
 *   code: string, setCode: Function, codeSent: boolean, requesting: boolean, verifying: boolean,
 *   message: string, error: string, setError: Function, setMessage: Function,
 *   submitRequest: (payload: object) => Promise<object|null>,
 *   submitCode: (extra?: object) => Promise<object|null>,
 *   reset: Function,
 * }}
 */
export default function useTwoStepVerification({
  request,
  verify,
  onRequested,
  onVerified,
  requestedMessage,
  verifiedMessage,
  requestErrorFallback,
  verifyErrorFallback,
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const reset = useCallback(() => {
    setCode('');
    setCodeSent(false);
    setMessage('');
    setError('');
  }, []);

  const submitRequest = useCallback(async (payload) => {
    setError('');
    setMessage('');
    setCodeSent(false);
    setCode('');
    setRequesting(true);
    try {
      const res = await request(payload);
      setMessage(res?.message || requestedMessage || t('account.verificationCodeSent'));
      setCodeSent(true);
      onRequested?.(res);
      return res;
    } catch (err) {
      setError(getErrorMessage(err, requestErrorFallback || t('auth.failedToSendCode')));
      return null;
    } finally {
      setRequesting(false);
    }
  }, [request, requestedMessage, requestErrorFallback, onRequested, t]);

  const submitCode = useCallback(async (extra = {}) => {
    setError('');
    setMessage('');
    const trimmed = code.trim();
    if (!trimmed) {
      setError(t('auth.codeRequired'));
      return null;
    }
    setVerifying(true);
    try {
      const res = await verify({ code: trimmed, ...extra });
      setMessage(res?.message || verifiedMessage || '');
      setCodeSent(false);
      setCode('');
      onVerified?.(res);
      return res;
    } catch (err) {
      setError(getErrorMessage(err, verifyErrorFallback || t('auth.verificationFailed', { defaultValue: 'Verification failed.' })));
      return null;
    } finally {
      setVerifying(false);
    }
  }, [code, verify, verifiedMessage, verifyErrorFallback, onVerified, t]);

  return { code, setCode, codeSent, requesting, verifying, message, error, setError, setMessage, submitRequest, submitCode, reset };
}
