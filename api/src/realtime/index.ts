/**
 * Live updates: starts the websocket server on the API's HTTP server and connects it
 * to the events the database records.
 *
 * Everything travels through PostgreSQL, so running several API instances needs no
 * extra piece: whichever instance publishes an event notifies them all, and each tells
 * its own browsers.
 *
 *   outbox row committed ──trigger──► NOTIFY outbox_new ──► an instance publishes it
 *        ──► NOTIFY realtime ──► every instance ──► its connected browsers
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import { z } from 'zod';
import type { Env } from '../config/env.ts';
import type { Db } from '../db/client.ts';
import type { RealtimeMessage } from './events.ts';
import { MESSAGES_CHANNEL, OUTBOX_CHANNEL, publishPending } from './outboxPublisher.ts';
import { createPresence, type PresenceAnnouncement } from './presence.ts';
import { createSocketServer, type SocketServer } from './sockets.ts';

const PRESENCE_CHANNEL = 'presence';

const messageList = z.array(z.object({ room: z.string(), event: z.string(), data: z.record(z.string(), z.unknown()) }));
/** Viewer counts of one instance: its id and [auction, count] pairs. */
const announcementBatch = z.object({
  i: z.string(),
  l: z.array(z.tuple([z.string(), z.number().int().min(0)])).max(200),
});
const PRESENCE_FLUSH_MS = 250;
/** Pairs per notification; PostgreSQL carries at most 8000 bytes in one. */
const PRESENCE_BATCH = 120;

export interface RealtimeOptions {
  db: Db;
  /** The database driver, for LISTEN and NOTIFY. */
  sql: postgres.Sql;
  env: Env;
  /** Pending events are also looked for this often, in case a notification was missed. */
  publishEveryMs?: number;
  /** How often open connections have their session checked again. */
  sessionSweepMs?: number;
  presenceHeartbeatMs?: number;
  presenceTtlMs?: number;
}

export interface Realtime {
  sockets: SocketServer;
  /** Publishes whatever is pending now. The notifications reach the browsers shortly after. */
  publish(): Promise<void>;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Present when the app was built with live updates. */
    realtime?: Realtime;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Starts live updates on the app's HTTP server. Call it before the app starts
 * listening; closing the app stops it.
 */
export async function startRealtime(app: FastifyInstance, options: RealtimeOptions): Promise<Realtime> {
  const { db, sql, env } = options;
  const log = app.log;
  const instanceId = randomUUID();
  let closed = false;

  const notify = (channel: string, payload: string): void => {
    if (closed) return;
    sql`select pg_notify(${channel}, ${payload})`.catch((error: unknown) =>
      log.error({ err: error, channel }, 'notification failed')
    );
  };

  const pendingPresence = new Map<string, number>();
  let presenceTimer: NodeJS.Timeout | null = null;
  function flushPresence(): void {
    presenceTimer = null;
    const items = [...pendingPresence];
    pendingPresence.clear();
    for (let i = 0; i < items.length; i += PRESENCE_BATCH) {
      notify(PRESENCE_CHANNEL, JSON.stringify({ i: instanceId, l: items.slice(i, i + PRESENCE_BATCH) }));
    }
  }

  const presence = createPresence({
    instanceId,
    ttlMs: options.presenceTtlMs,
    announce: (item: PresenceAnnouncement) => {
      // Collected and sent together a few times a second: every "watch" a browser
      // sends would otherwise be a query of its own on the shared connection pool.
      pendingPresence.set(item.a, item.n);
      presenceTimer ??= setTimeout(flushPresence, PRESENCE_FLUSH_MS);
    },
    onChange: (auctionId) => sockets.viewersChanged(auctionId),
  });
  const sockets = createSocketServer({ server: app.server, db, env, log, presence });

  // One publishing run at a time on this instance; a wake-up that arrives during a run
  // causes one more run after it, so nothing committed meanwhile is left waiting.
  let publishing: Promise<void> | null = null;
  let again = false;
  function publish(): Promise<void> {
    if (publishing) {
      again = true;
      return publishing;
    }
    publishing = (async () => {
      do {
        again = false;
        try {
          await publishPending(db, env.AUTH_SECRET);
        } catch (error) {
          if (!closed) log.error({ err: error }, 'publishing events failed');
        }
      } while (again && !closed);
      publishing = null;
    })();
    return publishing;
  }

  // The driver re-opens a dropped listening connection by itself and calls the last
  // argument again. Whatever was announced in between is gone, so the browsers are
  // told to reload what they show.
  let listening = false;
  const subscriptions = await Promise.all([
    sql.listen(
      MESSAGES_CHANNEL,
      (payload) => {
        const parsed = messageList.safeParse(parseJson(payload));
        if (parsed.success) sockets.deliver(parsed.data as RealtimeMessage[]);
      },
      () => {
        if (listening) {
          log.warn('event feed reconnected; asking browsers to resync');
          sockets.resync();
          void publish();
        }
        listening = true;
      }
    ),
    sql.listen(OUTBOX_CHANNEL, () => void publish()),
    sql.listen(PRESENCE_CHANNEL, (payload) => {
      const parsed = announcementBatch.safeParse(parseJson(payload));
      if (!parsed.success) return;
      for (const [a, n] of parsed.data.l) presence.receive({ i: parsed.data.i, a, n });
    }),
  ]);

  const every = (ms: number, run: () => unknown): NodeJS.Timeout => {
    const timer = setInterval(() => {
      Promise.resolve()
        .then(run)
        .catch((error: unknown) => log.error({ err: error }, 'realtime housekeeping failed'));
    }, ms);
    timer.unref();
    return timer;
  };
  const timers = [
    every(options.publishEveryMs ?? 2_000, publish),
    every(options.sessionSweepMs ?? 30_000, () => sockets.sweepSessions()),
    every(options.presenceHeartbeatMs ?? 15_000, () => presence.heartbeat()),
  ];

  // Connections are dropped before the HTTP server closes, or it would wait for them.
  app.addHook('preClose', async () => {
    closed = true;
    for (const timer of timers) clearInterval(timer);
    sockets.shutdown();
    await Promise.all(subscriptions.map((subscription) => subscription.unlisten().catch(() => {})));
    await publishing;
  });
  app.addHook('onClose', async () => {
    await sockets.io.close().catch(() => {});
  });

  // Events recorded while no instance was running.
  void publish();

  const realtime: Realtime = { sockets, publish };
  app.decorate('realtime', realtime);
  return realtime;
}
