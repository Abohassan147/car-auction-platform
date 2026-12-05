/**
 * The live connection manager, against a stand-in for the websocket library.
 * Run with: npm test (vitest).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/** Behaves like a socket.io client socket as far as the manager uses one. */
class FakeSocket {
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.connected = false;
    this.active = true;
    this.listeners = new Map();
    this.anyListeners = [];
    this.sent = [];
    this.connectCalls = 0;
    this.disconnectCalls = 0;
  }
  on(event, handler) {
    this.listeners.set(event, [...(this.listeners.get(event) || []), handler]);
  }
  onAny(handler) {
    this.anyListeners.push(handler);
  }
  emit(event, payload, ack) {
    this.sent.push({ event, payload, ack });
  }
  connect() {
    this.connectCalls += 1;
  }
  disconnect() {
    this.disconnectCalls += 1;
    this.connected = false;
    this.fire('disconnect', 'io client disconnect');
  }
  // What the library would do, driven by the test:
  fire(event, ...args) {
    for (const handler of this.listeners.get(event) || []) handler(...args);
  }
  comeUp(signedIn = false) {
    this.connected = true;
    this.fire('connect');
    this.receive('hello', { serverTime: Date.now(), signedIn });
  }
  receive(event, data) {
    this.fire(event, data);
    for (const handler of this.anyListeners) handler(event, data);
  }
  answer(event, reply, index = -1) {
    const calls = this.sent.filter((item) => item.event === event);
    calls.at(index).ack(reply);
  }
  sentEvents() {
    return this.sent.map((item) => item.event);
  }
}

let sockets;
let realtime;

async function load(url = 'http://api.test') {
  sockets = [];
  vi.resetModules();
  vi.stubEnv('VITE_SOCKET_URL', url);
  vi.doMock('socket.io-client', () => ({
    io: (target, options) => {
      const socket = new FakeSocket(target, options);
      sockets.push(socket);
      return socket;
    },
  }));
  realtime = await import('./realtime');
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.doUnmock('socket.io-client');
});

describe('without a live server', () => {
  test('nothing connects and every call is a harmless no-op', async () => {
    await load('');
    expect(realtime.realtimeEnabled).toBe(false);
    const stop = realtime.watchAuction('a1', () => {});
    realtime.watchAuctionList(() => {})();
    realtime.onRealtimeEvent('auction:bid', () => {})();
    realtime.onResync(() => {})();
    realtime.setRealtimeIdentity('u1');
    stop();
    expect(sockets).toHaveLength(0);
    expect(realtime.isRealtimeConnected()).toBe(false);
  });
});

describe('with a live server', () => {
  beforeEach(() => load());

  test('connects once, on first use, with the session cookie and websockets only', () => {
    expect(sockets).toHaveLength(0);
    realtime.watchAuction('a1');
    realtime.onRealtimeEvent('me:activity', () => {});
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('http://api.test');
    expect(sockets[0].options).toMatchObject({ transports: ['websocket'], withCredentials: true });
  });

  test('joins what the pages watch when the connection comes up, and again after every reconnection', () => {
    const joined = vi.fn();
    const listJoined = vi.fn();
    realtime.watchAuction('a1', joined);
    realtime.watchAuctionList(listJoined);
    const [socket] = sockets;
    expect(socket.sent).toEqual([]);

    socket.comeUp();
    expect(socket.sentEvents()).toEqual(['watch', 'list:watch']);
    expect(socket.sent[0].payload).toEqual({ auctionId: 'a1' });
    // The page loads its data when the server confirms, not before.
    expect(joined).not.toHaveBeenCalled();
    socket.answer('watch', { ok: true, viewers: 3 });
    socket.answer('list:watch', { ok: true });
    expect(joined).toHaveBeenCalledTimes(1);
    expect(listJoined).toHaveBeenCalledTimes(1);

    socket.connected = false;
    socket.fire('disconnect', 'transport close');
    expect(realtime.isRealtimeConnected()).toBe(false);
    socket.comeUp();
    socket.answer('watch', { ok: true, viewers: 2 });
    socket.answer('list:watch', { ok: true });
    expect(joined).toHaveBeenCalledTimes(2);
    expect(listJoined).toHaveBeenCalledTimes(2);
  });

  test('watching while already connected joins at once; the last page to leave stops it', () => {
    realtime.onRealtimeEvent('auction:bid', () => {});
    const [socket] = sockets;
    socket.comeUp();

    const stopFirst = realtime.watchAuction('a1');
    const stopSecond = realtime.watchAuction('a1');
    expect(socket.sentEvents()).toEqual(['watch']);
    stopFirst();
    expect(socket.sentEvents()).toEqual(['watch']);
    stopSecond();
    stopSecond();
    expect(socket.sentEvents()).toEqual(['watch', 'unwatch']);
    expect(socket.sent[1].payload).toEqual({ auctionId: 'a1' });

    const stopList = realtime.watchAuctionList();
    stopList();
    expect(socket.sentEvents()).toEqual(['watch', 'unwatch', 'list:watch', 'list:unwatch']);
  });

  test('a refused join calls nobody', () => {
    const joined = vi.fn();
    realtime.watchAuction('a1', joined);
    sockets[0].comeUp();
    sockets[0].answer('watch', { ok: false, code: 'TOO_MANY_ROOMS' });
    expect(joined).not.toHaveBeenCalled();
  });

  test('messages reach their handlers until unsubscribed; the viewer count comes with the join', () => {
    const bids = vi.fn();
    const viewers = vi.fn();
    const stop = realtime.onRealtimeEvent('auction:bid', bids);
    realtime.onRealtimeEvent('auction:viewers', viewers);
    realtime.watchAuction('a1');
    const [socket] = sockets;
    socket.comeUp();
    socket.answer('watch', { ok: true, viewers: 7 });
    expect(viewers).toHaveBeenCalledWith({ auctionId: 'a1', count: 7 });

    socket.receive('auction:bid', { auctionId: 'a1', currentPrice: 1500 });
    socket.receive('list:update', { auctionId: 'a1' });
    expect(bids).toHaveBeenCalledTimes(1);
    expect(bids).toHaveBeenCalledWith({ auctionId: 'a1', currentPrice: 1500 });
    stop();
    socket.receive('auction:bid', { auctionId: 'a1', currentPrice: 1600 });
    expect(bids).toHaveBeenCalledTimes(1);
  });

  test('the connection state is reported to subscribers', () => {
    const changed = vi.fn();
    const stop = realtime.subscribeRealtimeStatus(changed);
    realtime.watchAuctionList();
    const [socket] = sockets;
    socket.comeUp();
    expect(realtime.isRealtimeConnected()).toBe(true);
    socket.connected = false;
    socket.fire('disconnect', 'transport close');
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    socket.comeUp();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test('the server asking for a resync reaches the pages', () => {
    const resync = vi.fn();
    const stop = realtime.onResync(resync);
    sockets[0].comeUp();
    sockets[0].receive('resync', { serverTime: 1 });
    expect(resync).toHaveBeenCalledTimes(1);
    stop();
    sockets[0].receive('resync', { serverTime: 2 });
    expect(resync).toHaveBeenCalledTimes(1);
  });

  test('a connection the server closed is reopened after a pause; a network drop is left to the library', () => {
    realtime.watchAuctionList();
    const [socket] = sockets;
    socket.comeUp();

    socket.connected = false;
    socket.fire('disconnect', 'transport close');
    vi.advanceTimersByTime(60000);
    expect(socket.connectCalls).toBe(0);

    socket.fire('disconnect', 'io server disconnect');
    vi.advanceTimersByTime(1000);
    expect(socket.connectCalls).toBe(0);
    vi.advanceTimersByTime(1500);
    expect(socket.connectCalls).toBe(1);
  });

  test('a refused connection is retried later, not in a tight loop', () => {
    realtime.watchAuctionList();
    const [socket] = sockets;
    socket.active = false;
    socket.fire('connect_error', new Error('TOO_MANY_CONNECTIONS'));
    vi.advanceTimersByTime(5000);
    expect(socket.connectCalls).toBe(0);
    vi.advanceTimersByTime(30000);
    expect(socket.connectCalls).toBe(1);
    // While the library is still retrying by itself, the manager stays out of it.
    socket.active = true;
    socket.fire('connect_error', new Error('network'));
    vi.advanceTimersByTime(60000);
    expect(socket.connectCalls).toBe(1);
  });

  describe('who is signed in', () => {
    const reopened = (socket) => [socket.disconnectCalls, socket.connectCalls];

    test('loading the page signed in does not reopen a connection that already knows', () => {
      realtime.watchAuctionList();
      const [socket] = sockets;
      socket.comeUp(true);
      realtime.setRealtimeIdentity('u1');
      expect(reopened(socket)).toEqual([0, 0]);
    });

    test('signing in and signing out reopen it, so the server sees the change', () => {
      realtime.watchAuctionList();
      const [socket] = sockets;
      socket.comeUp(false);
      realtime.setRealtimeIdentity(null);
      expect(reopened(socket)).toEqual([0, 0]);

      realtime.setRealtimeIdentity('u1');
      expect(reopened(socket)).toEqual([1, 1]);
      socket.comeUp(true);

      realtime.setRealtimeIdentity(null);
      expect(reopened(socket)).toEqual([2, 2]);
    });

    test('switching straight to another account reopens it', () => {
      realtime.watchAuctionList();
      const [socket] = sockets;
      socket.comeUp(true);
      realtime.setRealtimeIdentity('u1');
      realtime.setRealtimeIdentity('u2');
      expect(reopened(socket)).toEqual([1, 1]);
    });

    test('signing in while the connection was still opening is noticed when it greets', () => {
      realtime.watchAuctionList();
      const [socket] = sockets;
      realtime.setRealtimeIdentity('u1');
      expect(reopened(socket)).toEqual([0, 0]);
      // The handshake left before the cookie existed: the server says "visitor".
      socket.comeUp(false);
      expect(reopened(socket)).toEqual([1, 1]);
      // If it still says so (the session is gone, or the browser withholds the
      // cookie), it is not reopened again and again.
      socket.comeUp(false);
      socket.comeUp(false);
      socket.comeUp(false);
      expect(reopened(socket)).toEqual([1, 1]);
      // A later sign-in gets its own single attempt.
      realtime.setRealtimeIdentity(null);
      realtime.setRealtimeIdentity('u2');
      expect(reopened(socket)).toEqual([2, 2]);
    });
  });
});
