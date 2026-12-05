/**
 * Sends account emails and SMS with the abuse limits applied: a domain that cannot
 * receive mail is refused before a send is spent on it, every send takes a slot from
 * the throttle, and a failed send gives its slot back.
 */
import { resolveMx } from 'node:dns/promises';
import type { Db } from '../../db/client.ts';
import { AppError } from '../../http/errors.ts';
import type { EmailMessage, Mailer } from '../../services/mailer.ts';
import type { SmsSender } from '../../services/sms.ts';
import { takeSendSlot } from './throttle.ts';

export interface Delivery {
  /** @param scope who asked for the message: `ip:…` or `user:…`. */
  email(scope: string, message: EmailMessage): Promise<void>;
  sms(scope: string, to: string, body: string): Promise<void>;
}

export type MailDomainCheck = (domain: string) => Promise<boolean>;

/**
 * Domains that can never accept mail: the RFC 2606 reserved names and local-only
 * suffixes. Mail to them is recorded by the provider as an invalid address, and a high
 * invalid rate lowers the sender reputation that real verification codes depend on.
 */
const RESERVED_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'example.edu']);
const RESERVED_SUFFIXES = ['.test', '.invalid', '.localhost', '.local', '.localdomain', '.example'];

const MX_CACHE_TTL_MS = 60 * 60_000;
const MX_LOOKUP_TIMEOUT_MS = 2_000;

/**
 * Checks once an hour per domain whether it has a mail exchanger. DNS trouble counts
 * as deliverable on purpose: a slow resolver must not block a code that would have
 * arrived. Only a definite "no such domain / no mail exchanger" answer blocks.
 */
export function createMailDomainCheck(): MailDomainCheck {
  const cache = new Map<string, { ok: boolean; at: number }>();
  return async (domain) => {
    if (RESERVED_DOMAINS.has(domain) || RESERVED_SUFFIXES.some((suffix) => domain.endsWith(suffix))) return false;
    if (!domain.includes('.')) return false;

    const cached = cache.get(domain);
    if (cached && Date.now() - cached.at < MX_CACHE_TTL_MS) return cached.ok;

    let timer: NodeJS.Timeout | undefined;
    try {
      const records = await Promise.race([
        resolveMx(domain),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('MX lookup timed out')), MX_LOOKUP_TIMEOUT_MS);
        }),
      ]);
      const ok = records.length > 0;
      cache.set(domain, { ok, at: Date.now() });
      return ok;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') {
        cache.set(domain, { ok: false, at: Date.now() });
        return false;
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface DeliveryDeps {
  db: Db;
  mailer: Mailer;
  sms: SmsSender;
  canReceiveMail: MailDomainCheck;
}

export function createDelivery({ db, mailer, sms, canReceiveMail }: DeliveryDeps): Delivery {
  return {
    async email(scope, message) {
      const domain = message.to.split('@')[1]?.toLowerCase() ?? '';
      if (!(await canReceiveMail(domain))) {
        throw new AppError(400, 'EMAIL_UNDELIVERABLE', 'This email address cannot receive mail.');
      }
      const slot = await takeSendSlot(db, 'email', scope, message.to);
      try {
        await mailer.send(message);
      } catch (error) {
        await slot.release();
        throw error;
      }
    },
    async sms(scope, to, body) {
      const slot = await takeSendSlot(db, 'sms', scope, to);
      try {
        await sms.send({ to, body });
      } catch (error) {
        await slot.release();
        throw error;
      }
    },
  };
}
