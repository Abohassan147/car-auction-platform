/**
 * The websocket side of the API: who may connect, which rooms they are in, and the
 * few things a browser may ask for. Browsers only listen here; a bid is still an HTTP
 * request, with its own checks and audit trail.
 *
 * Rooms:
 *   auction:<id>  anyone watching that auction's page (public data only)
 *   auctions      anyone on a page that lists auctions (public data only)
 *   user:<id>     the signed-in user's own connections
 */
import { limitKeyOf } from '../http/address.ts';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import { Server, type DefaultEventsMap, type Socket } from 'socket.io';
import { z } from 'zod';
import { allowedOrigins, type Env } from '../config/env.ts';
import type { Db } from '../db/client.ts';
import { liveSessionIds, resolveSession, sessionCookieName } from '../modules/auth/sessions.ts';
import { LIST_ROOM, auctionRoom, userRoom, type RealtimeMessage } from './events.ts';
import type { Presence } from './presence.ts';

/** Auctions one connection may watch at once. A page watches one; a list watches none. */
const MAX_WATCHED_AUCTIONS = 30;
/** Requests one connection may send in a window before it is dropped. */
const MAX_REQUESTS_PER_WINDOW = 40;
const REQUEST_WINDOW_MS = 10_000;
/** The viewer count is sent to a room at most this often. */
const VIEWERS_INTERVAL_MS = 1_000;

interface SocketData {
  userId: string | null;
  sessionId: string | null;
  ip: string;
  /** Gives the per-address connection slot back; safe to call more than once. */
  free: () => void;
  watched: Set<string>;
  requests: { count: number; windowStart: number };
}

type AppSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

const watchRequest = z.object({ auctionId: z.uuid() });

export interface SocketServerOptions {
  server: HttpServer;
  db: Db;
  env: Env;
  log: FastifyBaseLogger;
  presence: Presence;
}

export interface SocketServer {
  io: Server;
  /** Sends messages to the browsers connected to this instance. */
  deliver(messages: RealtimeMessage[]): void;
  /** Tells every browser on this instance to reload what it shows. */
  resync(): void;
  /** Schedules the viewer count of an auction to be sent to its room. */
  viewersChanged(auctionId: string): void;
  /** Ends the connections whose session is no longer valid. */
  sweepSessions(): Promise<void>;
  /** Drops every connection and stops the timers. */
  shutdown(): void;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

/**
 * The address a connection came from, trusting exactly `trustedHops` proxies, the same
 * rule the HTTP side follows. Trusting more would let a client choose its own address.
 */
export function clientAddress(request: IncomingMessage, trustedHops: number): string {
  const direct = request.socket.remoteAddress ?? 'unknown';
  if (trustedHops <= 0) return direct;
  const forwarded = String(request.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  // Nearest first: the peer itself, then what each proxy in turn reported.
  const chain = [direct, ...forwarded.reverse()];
  return chain[Math.min(trustedHops, chain.length - 1)] ?? direct;
}

export function createSocketServer({ server, db, env, log, presence }: SocketServerOptions): SocketServer {
  const origins = allowedOrigins(env);
  const cookieName = sessionCookieName(env);
  const perAddress = new Map<string, number>();

  const io = new Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>(server, {
    // Websocket only. Long-polling would need every request of a connection to reach
    // the same instance; without it any load balancer will do. A network that blocks
    // websockets leaves the page on its slower HTTP refresh.
    transports: ['websocket'],
    serveClient: false,
    // Browsers only send small requests ("watch this auction").
    maxHttpBufferSize: 4_096,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    // A websocket handshake is not subject to CORS, so a page on another site could
    // open one and the browser would attach the visitor's cookie. Refuse by Origin.
    allowRequest: (request, callback) => {
      const origin = request.headers.origin;
      callback(null, origin === undefined || origins.includes(origin));
    },
  });

  io.use((socket, next) => {
    const request = socket.request;
    const ip = limitKeyOf(clientAddress(request, env.TRUST_PROXY));
    const open = perAddress.get(ip) ?? 0;
    if (open >= env.SOCKET_MAX_PER_ADDRESS) {
      next(new Error('TOO_MANY_CONNECTIONS'));
      return;
    }

    // Counted from here on, and given back exactly once: when the socket disconnects,
    // or when its connection closes before it ever got that far.
    perAddress.set(ip, open + 1);
    let released = false;
    const free = (): void => {
      if (released) return;
      released = true;
      release(ip);
    };
    socket.conn.once('close', free);
    socket.data = {
      userId: null,
      sessionId: null,
      ip,
      free,
      watched: new Set(),
      requests: { count: 0, windowStart: Date.now() },
    };

    // No Origin means this is not a browser page, and a cookie is never accepted that way.
    const token = request.headers.origin === undefined ? undefined : readCookie(request.headers.cookie, cookieName);
    if (!token) {
      next();
      return;
    }
    resolveSession(db, token)
      .then((session) => {
        if (session && session.user.status !== 'BANNED') {
          socket.data.userId = session.user.id;
          socket.data.sessionId = session.sessionId;
        }
        next();
      })
      .catch((error: unknown) => {
        log.error({ err: error }, 'socket session lookup failed');
        free();
        next(new Error('UNAVAILABLE'));
      });
  });

  // Many connections from one address must not add up to a flood either: each
  // request can cause work for every instance (the viewer count travels to all).
  const addressRequests = new Map<string, { count: number; windowStart: number }>();
  const addressBudget = env.SOCKET_MAX_PER_ADDRESS * 3;
  function withinAddressBudget(ip: string, now: number): boolean {
    const entry = addressRequests.get(ip);
    if (!entry || now - entry.windowStart > REQUEST_WINDOW_MS) {
      addressRequests.set(ip, { count: 1, windowStart: now });
      // Forget addresses that went quiet, so the map cannot grow without bound.
      if (addressRequests.size > 10_000) {
        for (const [key, value] of addressRequests) {
          if (now - value.windowStart > REQUEST_WINDOW_MS) addressRequests.delete(key);
        }
      }
      return true;
    }
    entry.count += 1;
    return entry.count <= addressBudget;
  }

  function release(ip: string): void {
    const open = (perAddress.get(ip) ?? 1) - 1;
    if (open > 0) perAddress.set(ip, open);
    else perAddress.delete(ip);
  }

  const viewerTimers = new Map<string, NodeJS.Timeout>();
  function viewersChanged(auctionId: string): void {
    if (viewerTimers.has(auctionId)) return;
    viewerTimers.set(
      auctionId,
      setTimeout(() => {
        viewerTimers.delete(auctionId);
        io.to(auctionRoom(auctionId)).emit('auction:viewers', { auctionId, count: presence.total(auctionId) });
      }, VIEWERS_INTERVAL_MS)
    );
  }

  function unwatch(socket: AppSocket, auctionId: string): void {
    if (!socket.data.watched.delete(auctionId)) return;
    void socket.leave(auctionRoom(auctionId));
    presence.leave(auctionId);
  }

  io.on('connection', (socket: AppSocket) => {
    if (socket.data.userId) void socket.join(userRoom(socket.data.userId));

    // A connection that floods requests is dropped; a page sends a handful at most.
    socket.use((_packet, next) => {
      const { requests } = socket.data;
      const now = Date.now();
      if (now - requests.windowStart > REQUEST_WINDOW_MS) {
        requests.count = 0;
        requests.windowStart = now;
      }
      requests.count += 1;
      if (requests.count > MAX_REQUESTS_PER_WINDOW || !withinAddressBudget(socket.data.ip, now)) {
        socket.disconnect(true);
        return;
      }
      next();
    });

    const on = (event: string, handler: (payload: unknown, reply: (answer: object) => void) => void) => {
      socket.on(event, (payload: unknown, ack: unknown) => {
        handler(payload, typeof ack === 'function' ? (ack as (answer: object) => void) : () => {});
      });
    };

    on('watch', (payload, reply) => {
      const parsed = watchRequest.safeParse(payload);
      if (!parsed.success) return reply({ ok: false, code: 'INVALID_REQUEST' });
      const { auctionId } = parsed.data;
      if (!socket.data.watched.has(auctionId)) {
        if (socket.data.watched.size >= MAX_WATCHED_AUCTIONS) return reply({ ok: false, code: 'TOO_MANY_ROOMS' });
        socket.data.watched.add(auctionId);
        void socket.join(auctionRoom(auctionId));
        presence.join(auctionId);
      }
      return reply({ ok: true, viewers: presence.total(auctionId), serverTime: Date.now() });
    });

    on('unwatch', (payload, reply) => {
      const parsed = watchRequest.safeParse(payload);
      if (!parsed.success) return reply({ ok: false, code: 'INVALID_REQUEST' });
      unwatch(socket, parsed.data.auctionId);
      return reply({ ok: true });
    });

    on('list:watch', (_payload, reply) => {
      void socket.join(LIST_ROOM);
      reply({ ok: true, serverTime: Date.now() });
    });

    on('list:unwatch', (_payload, reply) => {
      void socket.leave(LIST_ROOM);
      reply({ ok: true });
    });

    socket.on('disconnect', () => {
      for (const auctionId of [...socket.data.watched]) unwatch(socket, auctionId);
      socket.data.free();
    });

    socket.emit('hello', { serverTime: Date.now(), signedIn: socket.data.userId !== null });
  });

  return {
    io,
    viewersChanged,

    deliver(messages) {
      const serverTime = Date.now();
      for (const message of messages) {
        io.to(message.room).emit(message.event, { ...message.data, serverTime });
      }
    },

    resync() {
      io.emit('resync', { serverTime: Date.now() });
    },

    async sweepSessions() {
      const signedIn = [...io.sockets.sockets.values()].filter((socket) => socket.data.sessionId !== null);
      if (signedIn.length === 0) return;
      const live = await liveSessionIds(db, [...new Set(signedIn.map((socket) => socket.data.sessionId as string))]);
      for (const socket of signedIn) {
        // The browser reconnects by itself and, without a valid cookie, as a visitor.
        if (!live.has(socket.data.sessionId as string)) socket.disconnect(true);
      }
    },

    shutdown() {
      for (const timer of viewerTimers.values()) clearTimeout(timer);
      viewerTimers.clear();
      io.disconnectSockets(true);
    },
  };
}
