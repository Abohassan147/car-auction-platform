/**
 * Outgoing email. SendGrid's HTTP API when a key is configured; otherwise the message
 * is written to the log, which the environment check allows outside production only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../config/env.ts';
import { AppError } from '../http/errors.ts';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

const SENDGRID_API = 'https://api.sendgrid.com/v3/mail/send';
const SEND_TIMEOUT_MS = 8_000;

export function createMailer(env: Env, log: FastifyBaseLogger, fetchImpl: typeof fetch = fetch): Mailer {
  const apiKey = env.SENDGRID_API_KEY;
  if (!apiKey) {
    return {
      async send(message) {
        log.warn(
          { to: message.to, subject: message.subject, text: message.text },
          'email not sent: no provider configured'
        );
      },
    };
  }

  return {
    async send(message) {
      let response: Response;
      try {
        response = await fetchImpl(SENDGRID_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            personalizations: [{ to: [{ email: message.to }] }],
            from: { email: env.EMAIL_FROM_EMAIL, name: env.EMAIL_FROM_NAME },
            ...(env.EMAIL_REPLY_TO ? { reply_to: { email: env.EMAIL_REPLY_TO } } : {}),
            subject: message.subject,
            content: [
              { type: 'text/plain', value: message.text },
              { type: 'text/html', value: message.html },
            ],
          }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        log.error({ err: error }, 'email provider unreachable');
        throw new AppError(timedOut ? 504 : 502, 'EMAIL_SEND_FAILED', 'Email could not be sent. Please try again.');
      }
      if (!response.ok) {
        // The provider's error text can quote the request; log the status only.
        log.error({ status: response.status }, 'email provider refused the message');
        throw new AppError(502, 'EMAIL_SEND_FAILED', 'Email could not be sent. Please try again.');
      }
    },
  };
}
