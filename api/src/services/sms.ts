/**
 * Outgoing SMS through Twilio's HTTP API. Without credentials the message is written
 * to the log, which the environment check allows outside production only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../config/env.ts';
import { AppError } from '../http/errors.ts';

export interface SmsMessage {
  /** E.164 number. */
  to: string;
  body: string;
}

export interface SmsSender {
  send(message: SmsMessage): Promise<void>;
}

const SEND_TIMEOUT_MS = 8_000;

export function createSmsSender(env: Env, log: FastifyBaseLogger, fetchImpl: typeof fetch = fetch): SmsSender {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_FROM_NUMBER: from } = env;
  if (!sid || !token || !from) {
    return {
      async send(message) {
        log.warn({ to: message.to, body: message.body }, 'sms not sent: no provider configured');
      },
    };
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
  const authorization = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`;

  return {
    async send(message) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', authorization },
          body: new URLSearchParams({ To: message.to, From: from, Body: message.body }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
      } catch (error) {
        log.error({ err: error }, 'sms provider unreachable');
        throw new AppError(502, 'SMS_SEND_FAILED', 'SMS could not be sent. Please try again.');
      }
      if (!response.ok) {
        log.error({ status: response.status }, 'sms provider refused the message');
        throw new AppError(502, 'SMS_SEND_FAILED', 'SMS could not be sent. Please try again.');
      }
    },
  };
}
