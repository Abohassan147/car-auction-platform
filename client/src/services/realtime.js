import { io } from 'socket.io-client';
import { setServerTime } from '../utils/serverClock';

/**
 * The live connection to the server (a websocket), shared by the whole app.
 *
 * The server pushes what changed (a bid, an auction ending, something for the
 * signed-in user), so pages do not have to ask every few seconds. Nothing is sent to
 * the server this way except "tell me about this auction": a bid is still an HTTP
 * request.
 *
 * It is switched on by VITE_SOCKET_URL. Without it (the old server has no websocket)
 * every function here does nothing and the pages keep refreshing on a timer.
 *
 * A connection can drop. Whatever was announced meanwhile is lost, so each time it is
 * (re)established the pages are told to load their data again: that is what the
 * `onJoined` callbacks and `onResync` are for.
 */

const url = (import.meta.env.VITE_SOCKET_URL || '').replace(/\/+$/, '');

/** Whether this build talks to a server that has live updates. */
export const realtimeEnabled = Boolean(url);

/** Wait this long before reopening a connection the server closed or refused. */
const SERVER_CLOSED_RETRY_MS = 2000;
const REFUSED_RETRY_MS = 30000;

let socket = null;
let connected = false;
let retryTimer = null;

// Who the app believes is signed in, and what the server said about this connection.
let identity = null;
let identityKnown = false;
let greeted = false;
let greetedSignedIn = false;
// The connection is reopened at most once for each change of who is signed in. If the
// server still disagrees after that (the session has ended, or the browser withholds
// the cookie), reopening again would only loop.
let reopenedForIdentity = false;

const statusListeners = new Set();
const resyncListeners = new Set();
const handlers = new Map(); // event -> Set<function>
const auctionWatchers = new Map(); // auctionId -> Set<{ onJoined }>
const listWatchers = new Set(); // { onJoined }

function setConnected(next) {
  if (connected === next) return;
  connected = next;
  for (const listener of [...statusListeners]) listener();
}

function dispatch(event, data) {
  for (const handler of [...(handlers.get(event) || [])]) handler(data);
}

function joinAuction(auctionId) {
  socket.emit('watch', { auctionId }, (answer) => {
    const watchers = auctionWatchers.get(auctionId);
    if (!answer?.ok || !watchers) return;
    if (typeof answer.viewers === 'number') dispatch('auction:viewers', { auctionId, count: answer.viewers });
    for (const watcher of [...watchers]) watcher.onJoined?.();
  });
}

function joinList() {
  socket.emit('list:watch', {}, (answer) => {
    if (!answer?.ok) return;
    for (const watcher of [...listWatchers]) watcher.onJoined?.();
  });
}

function reopen() {
  if (!socket) return;
  clearTimeout(retryTimer);
  greeted = false;
  socket.disconnect();
  socket.connect();
}

function retryIn(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => socket && !socket.connected && socket.connect(), ms);
}

function ensureSocket() {
  if (!realtimeEnabled || socket) return socket;
  socket = io(url, {
    // The server serves websockets only; see api/src/realtime/sockets.ts.
    transports: ['websocket'],
    // Send the session cookie with the handshake, so the server knows who this is.
    withCredentials: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
    randomizationFactor: 0.5,
  });

  socket.on('connect', () => {
    setConnected(true);
    for (const auctionId of auctionWatchers.keys()) joinAuction(auctionId);
    if (listWatchers.size > 0) joinList();
  });

  socket.on('disconnect', (reason) => {
    setConnected(false);
    // The library reconnects by itself after a network drop, but not when the server
    // ended the connection (its session check, or a restart).
    if (reason === 'io server disconnect') retryIn(SERVER_CLOSED_RETRY_MS);
  });

  // Refused by the server (too many connections from this address): try again later.
  socket.on('connect_error', () => {
    if (!socket.active) retryIn(REFUSED_RETRY_MS);
  });

  socket.on('hello', (data) => {
    setServerTime(data?.serverTime);
    greeted = true;
    greetedSignedIn = Boolean(data?.signedIn);
    // Signed in while this connection was being opened: open it again, as that user.
    if (identityKnown && identity !== null && !greetedSignedIn && !reopenedForIdentity) {
      reopenedForIdentity = true;
      reopen();
    }
  });

  socket.on('resync', () => {
    for (const listener of [...resyncListeners]) listener();
  });

  socket.onAny((event, data) => dispatch(event, data));
  return socket;
}

/**
 * Tells the connection who is signed in (null for nobody). A websocket is identified
 * once, when it opens, so it is reopened when the user changes.
 * @param {string|null} userId
 * @returns {void}
 */
export function setRealtimeIdentity(userId) {
  const previous = identity;
  identity = userId || null;
  identityKnown = true;
  if (previous !== identity) reopenedForIdentity = false;
  if (!socket) return;
  const switchedUser = previous !== null && identity !== null && previous !== identity;
  const outOfStep = greeted && (identity !== null) !== greetedSignedIn;
  if ((switchedUser || outOfStep) && !reopenedForIdentity) {
    reopenedForIdentity = true;
    reopen();
  }
}

/**
 * Whether the live connection is up right now.
 * @returns {boolean}
 */
export function isRealtimeConnected() {
  return connected;
}

/**
 * Calls the listener whenever the connection goes up or down.
 * @param {() => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function subscribeRealtimeStatus(listener) {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/**
 * Listens for one kind of message from the server.
 * @param {string} event - e.g. 'auction:bid', 'list:update', 'me:activity'.
 * @param {(data: object) => void} handler
 * @returns {() => void} Unsubscribe.
 */
export function onRealtimeEvent(event, handler) {
  if (!realtimeEnabled) return () => {};
  ensureSocket();
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(handler);
  return () => handlers.get(event)?.delete(handler);
}

/**
 * Calls the listener when the server says its own feed of events was interrupted, so
 * whatever is on screen may be out of date.
 * @param {() => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function onResync(listener) {
  if (!realtimeEnabled) return () => {};
  ensureSocket();
  resyncListeners.add(listener);
  return () => resyncListeners.delete(listener);
}

/**
 * Starts receiving one auction's messages ('auction:bid', 'auction:state',
 * 'auction:viewers').
 * @param {string} auctionId
 * @param {() => void} [onJoined] - Called each time the server confirms, including
 *   after a reconnect: the moment to load the auction again, because anything that
 *   happened before it is not going to be announced.
 * @returns {() => void} Stop watching.
 */
export function watchAuction(auctionId, onJoined) {
  if (!realtimeEnabled || !auctionId) return () => {};
  ensureSocket();
  const watcher = { onJoined };
  const first = !auctionWatchers.has(auctionId);
  if (first) auctionWatchers.set(auctionId, new Set());
  auctionWatchers.get(auctionId).add(watcher);
  if (first && socket.connected) joinAuction(auctionId);

  return () => {
    const watchers = auctionWatchers.get(auctionId);
    if (!watchers?.delete(watcher) || watchers.size > 0) return;
    auctionWatchers.delete(auctionId);
    if (socket.connected) socket.emit('unwatch', { auctionId });
  };
}

/**
 * Starts receiving the messages meant for pages that list auctions ('list:update',
 * 'list:new').
 * @param {() => void} [onJoined] - As for watchAuction.
 * @returns {() => void} Stop watching.
 */
export function watchAuctionList(onJoined) {
  if (!realtimeEnabled) return () => {};
  ensureSocket();
  const watcher = { onJoined };
  listWatchers.add(watcher);
  if (listWatchers.size === 1 && socket.connected) joinList();

  return () => {
    if (!listWatchers.delete(watcher) || listWatchers.size > 0) return;
    if (socket.connected) socket.emit('list:unwatch', {});
  };
}
