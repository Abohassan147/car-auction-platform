/**
 * How many browsers are watching each auction, added up over every API instance.
 *
 * An instance only knows its own connections. Each one therefore announces its count
 * for an auction whenever it changes, and repeats the non-zero ones on a heartbeat;
 * the total is the instance's own count plus the latest announcement of every other
 * instance. An instance that stops announcing (it crashed or was replaced) drops out
 * of the total after `ttlMs`.
 *
 * The number counts connections, so one person with two tabs open counts twice.
 */

export interface PresenceAnnouncement {
  /** Announcing instance. */
  i: string;
  /** Auction id. */
  a: string;
  /** Connections that instance has on the auction. */
  n: number;
}

export interface PresenceOptions {
  instanceId: string;
  /** Tells the other instances this instance's count for an auction. */
  announce: (announcement: PresenceAnnouncement) => void;
  /** Called when an auction's total changes. */
  onChange: (auctionId: string, total: number) => void;
  /** Announcements older than this no longer count. */
  ttlMs?: number;
  now?: () => number;
}

export interface Presence {
  join(auctionId: string): void;
  leave(auctionId: string): void;
  /** An announcement that arrived from an instance, possibly this one. */
  receive(announcement: PresenceAnnouncement): void;
  total(auctionId: string): number;
  /** Repeats this instance's counts and forgets instances that went quiet. */
  heartbeat(): void;
}

export function createPresence(options: PresenceOptions): Presence {
  const { instanceId, announce, onChange } = options;
  const ttlMs = options.ttlMs ?? 45_000;
  const now = options.now ?? Date.now;

  const local = new Map<string, number>();
  const remote = new Map<string, Map<string, { n: number; at: number }>>();

  function total(auctionId: string): number {
    let sum = local.get(auctionId) ?? 0;
    const cutoff = now() - ttlMs;
    for (const entry of remote.get(auctionId)?.values() ?? []) {
      if (entry.at >= cutoff) sum += entry.n;
    }
    return sum;
  }

  function setLocal(auctionId: string, count: number): void {
    if (count > 0) local.set(auctionId, count);
    else local.delete(auctionId);
    announce({ i: instanceId, a: auctionId, n: count });
    onChange(auctionId, total(auctionId));
  }

  return {
    total,
    join: (auctionId) => setLocal(auctionId, (local.get(auctionId) ?? 0) + 1),
    leave: (auctionId) => setLocal(auctionId, Math.max(0, (local.get(auctionId) ?? 0) - 1)),

    receive({ i, a, n }) {
      if (i === instanceId) return;
      const before = total(a);
      const instances = remote.get(a) ?? new Map<string, { n: number; at: number }>();
      if (n > 0) instances.set(i, { n, at: now() });
      else instances.delete(i);
      if (instances.size > 0) remote.set(a, instances);
      else remote.delete(a);
      const after = total(a);
      if (after !== before) onChange(a, after);
    },

    heartbeat() {
      for (const [auctionId, count] of local) announce({ i: instanceId, a: auctionId, n: count });
      const cutoff = now() - ttlMs;
      for (const [auctionId, instances] of remote) {
        let dropped = false;
        for (const [instance, entry] of instances) {
          if (entry.at < cutoff) {
            instances.delete(instance);
            dropped = true;
          }
        }
        if (instances.size === 0) remote.delete(auctionId);
        // The stale entry had already stopped counting; say so to whoever is watching.
        if (dropped) onChange(auctionId, total(auctionId));
      }
    },
  };
}
