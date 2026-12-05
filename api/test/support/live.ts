/**
 * A running API with live updates on a real port, and websocket clients that record
 * what they are sent.
 */
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import type { AppDeps } from '../../src/app.ts';
import type { Database } from '../../src/db/client.ts';
import type { RealtimeOptions } from '../../src/realtime/index.ts';
import { ORIGIN, createHarness, type Client, type Harness } from './app.ts';

export interface LiveHarness extends Harness {
  url: string;
}

/**
 * Starts an API instance with live updates. The periodic "look for pending events"
 * fallback is pushed far out, so an event that arrives within a test arrived because
 * the database woke the publisher.
 */
export async function startLive(
  database: Database,
  overrides: Partial<AppDeps> = {},
  realtime: Partial<RealtimeOptions> = {}
): Promise<LiveHarness> {
  const harness = await createHarness(database.db, {
    ...overrides,
    realtime: { sql: database.client, publishEveryMs: 60_000, sessionSweepMs: 60_000, ...realtime },
  });
  await harness.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = harness.app.server.address() as AddressInfo;
  return Object.assign(harness, { url: `http://127.0.0.1:${port}` });
}

export interface Received {
  event: string;
  data: Record<string, unknown>;
  at: number;
}

export interface LiveSocket {
  socket: Socket;
  received: Received[];
  /** Resolves with the first matching message, including ones that already arrived. */
  next(event: string, match?: (data: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Received>;
  /** Every message of this kind received so far. */
  all(event: string): Received[];
  ask(event: string, payload?: unknown): Promise<Record<string, unknown>>;
  close(): void;
}

export interface ConnectOptions {
  /** Sends this signed-in client's cookies, as a browser would. */
  as?: Client;
  /** The page's origin; null for a client that is not a browser page. */
  origin?: string | null;
  transports?: string[];
  headers?: Record<string, string>;
}

const open: Socket[] = [];

/** Connects and waits for the server's greeting. Rejects when the server refuses. */
export function connect(url: string, options: ConnectOptions = {}): Promise<LiveSocket> {
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  const cookies = options.as ? [...options.as.cookies].map(([name, value]) => `${name}=${value}`).join('; ') : '';
  const socket = io(url, {
    transports: options.transports ?? ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: {
      ...(origin ? { origin } : {}),
      ...(cookies ? { cookie: cookies } : {}),
      ...options.headers,
    },
  });
  open.push(socket);

  const received: Received[] = [];
  const waiters = new Set<() => void>();
  socket.onAny((event: string, data: Record<string, unknown>) => {
    received.push({ event, data, at: Date.now() });
    for (const check of [...waiters]) check();
  });

  const live: LiveSocket = {
    socket,
    received,
    all: (event) => received.filter((item) => item.event === event),
    next: (event, match = () => true, timeoutMs = 3_000) =>
      new Promise((resolve, reject) => {
        const find = () => received.find((item) => item.event === event && match(item.data));
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`No "${event}" within ${timeoutMs} ms. Received: ${JSON.stringify(received)}`));
        }, timeoutMs);
        const check = () => {
          const found = find();
          if (!found) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        };
        waiters.add(check);
        check();
      }),
    ask: (event, payload = {}) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No answer to "${event}"`)), 3_000);
        socket.emit(event, payload, (answer: Record<string, unknown>) => {
          clearTimeout(timer);
          resolve(answer);
        });
      }),
    close: () => void socket.disconnect(),
  };

  return new Promise((resolve, reject) => {
    socket.once('connect_error', (error) => reject(error));
    live.next('hello').then(() => resolve(live), reject);
  });
}

/** Closes every socket the tests opened. Call in afterEach. */
export function closeSockets(): void {
  for (const socket of open.splice(0)) socket.disconnect();
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the condition holds. */
export async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}
