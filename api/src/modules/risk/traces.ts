/**
 * Where accounts were seen from, and which accounts that ties together.
 *
 * Two accounts used from the same browser are very likely one person. Two accounts
 * behind the same address may be: it can also be a family, an office or a whole mobile
 * network. The rules that read these links weigh the two accordingly, and an address
 * that many accounts share is treated as public and links nobody.
 */
import { BlockList, isIP } from 'node:net';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.ts';
import { accountTraces, type TraceKind } from '../../db/schema.ts';

import { RETENTION } from '../retention/job.ts';
export { deleteOldTraces } from '../retention/job.ts';

/** An address seen on more accounts than this is a shared one (carrier, campus) and says nothing. */
export const SHARED_ADDRESS_LIMIT = 8;
/** Traces not seen again for this long are deleted. */
export const TRACE_RETENTION_MS = RETENTION.tracesMs;

const notRoutable = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  notRoutable.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  notRoutable.addSubnet(network, prefix, 'ipv6');
}

/** Writes an IPv6 address out in full: eight groups of four hex digits. */
function expandIpv6(address: string): string[] {
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right].map((group) => group.padStart(4, '0'));
}

/**
 * The form an address is compared in, or null for one that identifies nobody (the
 * server's own network, a private range, something that is not an address).
 *
 * An IPv6 device changes the second half of its address all the time, so IPv6 is
 * compared by its network (/64).
 */
export function linkableAddress(ip: string | undefined | null): string | null {
  if (!ip) return null;
  let address = ip.trim().toLowerCase();
  // An IPv4 client reaching an IPv6 socket.
  if (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4) address = address.slice(7);

  const family = isIP(address);
  if (family === 4) return notRoutable.check(address, 'ipv4') ? null : address;
  if (family === 6) {
    if (notRoutable.check(address, 'ipv6')) return null;
    return `${expandIpv6(address).slice(0, 4).join(':')}::/64`;
  }
  return null;
}

export interface SeenFrom {
  ip?: string | null;
  deviceId?: string | null;
}

/** Notes that an account was just seen from this address and device. */
export async function recordTraces(db: DbOrTx, userId: string, seen: SeenFrom, now: Date = new Date()): Promise<void> {
  const rows: { userId: string; kind: TraceKind; value: string; firstSeenAt: Date; lastSeenAt: Date }[] = [];
  const address = linkableAddress(seen.ip);
  if (address) rows.push({ userId, kind: 'ip', value: address, firstSeenAt: now, lastSeenAt: now });
  if (seen.deviceId) rows.push({ userId, kind: 'device', value: seen.deviceId, firstSeenAt: now, lastSeenAt: now });
  if (rows.length === 0) return;
  await db
    .insert(accountTraces)
    .values(rows)
    .onConflictDoUpdate({
      target: [accountTraces.userId, accountTraces.kind, accountTraces.value],
      set: { lastSeenAt: now },
    });
}

/** Two accounts seen from the same device or address. `a` sorts before `b`. */
export interface AccountLink {
  a: string;
  b: string;
  kind: TraceKind;
}

const uuidList = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  );

/**
 * A shared address counts only while few enough accounts share it; a shared device,
 * business number or identity document always does.
 */
const linkingValue = (alias: string) => sql`(
  ${sql.raw(alias)}.kind <> 'ip'
  or (select count(*) from account_traces c where c.kind = ${sql.raw(alias)}.kind and c.value = ${sql.raw(alias)}.value) <= ${SHARED_ADDRESS_LIMIT}
)`;

/** The links between the given accounts, each pair and kind once. */
export async function linksAmong(db: DbOrTx, userIds: string[]): Promise<AccountLink[]> {
  const ids = [...new Set(userIds)];
  if (ids.length < 2) return [];
  const rows = await db.execute<{ a: string; b: string; kind: TraceKind }>(sql`
    select distinct t1.user_id as a, t2.user_id as b, t1.kind as kind
    from account_traces t1
    join account_traces t2 on t2.kind = t1.kind and t2.value = t1.value and t1.user_id < t2.user_id
    where t1.user_id in (${uuidList(ids)}) and t2.user_id in (${uuidList(ids)}) and ${linkingValue('t1')}
  `);
  return rows.map((row) => ({ a: row.a, b: row.b, kind: row.kind }));
}

export interface LinkedAccount {
  userId: string;
  kind: TraceKind;
  value: string;
  lastSeenAt: Date;
}

/** Every other account seen from a device or address this account was seen from. */
export async function linkedAccounts(db: DbOrTx, userId: string, limit = 100): Promise<LinkedAccount[]> {
  const rows = await db.execute<{ user_id: string; kind: TraceKind; value: string; last_seen_at: Date | string }>(sql`
    select t2.user_id, t1.kind, t1.value, t2.last_seen_at
    from account_traces t1
    join account_traces t2 on t2.kind = t1.kind and t2.value = t1.value and t2.user_id <> t1.user_id
    where t1.user_id = ${userId}::uuid and ${linkingValue('t1')}
    order by t1.kind desc, t2.last_seen_at desc
    limit ${limit}
  `);
  return rows.map((row) => ({
    userId: row.user_id,
    kind: row.kind,
    value: row.value,
    lastSeenAt: new Date(row.last_seen_at),
  }));
}

export interface DeviceCluster {
  deviceId: string;
  userIds: string[];
}

/** Devices used by at least `minAccounts` accounts, among the devices seen since `since`. */
export async function deviceClusters(db: DbOrTx, since: Date, minAccounts: number): Promise<DeviceCluster[]> {
  const rows = await db.execute<{ value: string; user_ids: string[] }>(sql`
    select value, array_agg(user_id order by first_seen_at) as user_ids
    from account_traces
    where kind = 'device'
      and value in (select value from account_traces where kind = 'device' and last_seen_at >= ${since.toISOString()}::timestamptz)
    group by value
    having count(*) >= ${minAccounts}
  `);
  return rows.map((row) => ({ deviceId: row.value, userIds: row.user_ids }));
}

/** What a business number looks like once spacing, dashes and case stop mattering. */
export const normalBusinessNumber = (value: string): string => value.replace(/[^0-9a-z]/gi, '').toUpperCase();

/**
 * Notes, for every account, what it has told the site about who it is: the business
 * and licence numbers of a dealer (from the profile and from every request, approved
 * or not), and the fingerprint of each identity document it sent in. They are kept as
 * traces, so two accounts that gave the same one are linked like two accounts on one
 * device. Run before each scan: a value still on file is "seen" again, and one that
 * was deleted ages out with the other traces.
 */
export async function recordIdentityTraces(db: Db, now: Date = new Date()): Promise<void> {
  const stamp = now.toISOString();
  // Numbers under five characters ("0000", "1234") say nothing and are left out below.
  const number = (column: string) => sql`upper(regexp_replace(${sql.raw(column)}, '[^0-9A-Za-z]', '', 'g'))`;
  await db.execute(sql`
    insert into account_traces (user_id, kind, value, first_seen_at, last_seen_at)
    select distinct user_id, kind::trace_kind, value, ${stamp}::timestamptz, ${stamp}::timestamptz from (
      select user_id, 'business' as kind, 'number:' || ${number('business_number')} as value
        from dealer_profiles where length(${number('business_number')}) >= 5
      union all
      select user_id, 'business', 'licence:' || ${number('licence_number')}
        from dealer_profiles where length(${number('licence_number')}) >= 5
      union all
      select user_id, 'business', 'number:' || ${number("details->>'businessNumber'")}
        from verification_requests where length(${number("coalesce(details->>'businessNumber', '')")}) >= 5
      union all
      select user_id, 'business', 'licence:' || ${number("details->>'licenceNumber'")}
        from verification_requests where length(${number("coalesce(details->>'licenceNumber', '')")}) >= 5
      union all
      select owner_user_id, 'document', content_hash
        from uploads where purpose = 'verification_document' and content_hash is not null and attached_at is not null
      union all
      select owner_user_id, 'document', 'id:' || id_fingerprint
        from uploads where purpose = 'verification_document' and id_fingerprint is not null and attached_at is not null
    ) found
    on conflict (user_id, kind, value) do update set last_seen_at = excluded.last_seen_at
  `);
}

export interface IdentityCluster {
  kind: Extract<TraceKind, 'business' | 'document'>;
  value: string;
  userIds: string[];
}

/** Business numbers and identity documents that more than one account gave. */
export async function identityClusters(db: DbOrTx): Promise<IdentityCluster[]> {
  const rows = await db.execute<{ kind: IdentityCluster['kind']; value: string; user_ids: string[] }>(sql`
    select kind, value, array_agg(user_id order by first_seen_at, user_id) as user_ids
    from account_traces
    where kind in ('business', 'document')
    group by kind, value
    having count(*) >= 2
  `);
  return rows.map((row) => ({ kind: row.kind, value: row.value, userIds: row.user_ids }));
}

/** The traces of one account, most recent first. */
export async function tracesOf(db: DbOrTx, userId: string, limit = 50) {
  return db
    .select({
      kind: accountTraces.kind,
      value: accountTraces.value,
      firstSeenAt: accountTraces.firstSeenAt,
      lastSeenAt: accountTraces.lastSeenAt,
    })
    .from(accountTraces)
    .where(and(eq(accountTraces.userId, userId)))
    .orderBy(sql`${accountTraces.lastSeenAt} desc`)
    .limit(limit);
}
