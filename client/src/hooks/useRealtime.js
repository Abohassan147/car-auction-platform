import { useEffect, useRef, useSyncExternalStore } from 'react';
import usePolling from './usePolling';
import { isRealtimeConnected, onRealtimeEvent, onResync, subscribeRealtimeStatus } from '../services/realtime';

/**
 * Whether the live connection to the server is up. Always false when the app runs
 * against a server without live updates.
 * @returns {boolean}
 */
export function useRealtimeConnected() {
  return useSyncExternalStore(subscribeRealtimeStatus, isRealtimeConnected, () => false);
}

/**
 * Runs the handler for each message of one kind the server pushes. The handler may
 * change between renders without the subscription being torn down.
 * @param {string} event - e.g. 'auction:bid', 'list:update', 'me:activity'.
 * @param {(data: object) => void} handler
 * @returns {void}
 */
export function useRealtimeEvent(event, handler) {
  const saved = useRef(handler);
  useEffect(() => {
    saved.current = handler;
  }, [handler]);
  useEffect(() => onRealtimeEvent(event, (data) => saved.current(data)), [event]);
}

/** A page that loaded its data this recently does not load it again because the connection came up. */
const JUST_LOADED_MS = 3000;

/**
 * Keeps data fresh without asking on a timer while the live connection is up.
 *
 * While connected the callback runs only when something says the data may be stale:
 * the connection came (back) up, or the server asked for a reload. While it is down,
 * or when there is no live connection at all, the callback runs every `fallbackDelay`
 * milliseconds as it always did.
 *
 * @param {Function} callback - Loads the data again.
 * @param {number} fallbackDelay - Polling interval used while not connected.
 * @param {object} [options]
 * @param {boolean} [options.enabled=true]
 * @param {boolean} [options.reloadOnConnect=true] - Pass false when the page already
 *   reloads on its own each time it (re)joins a room.
 * @returns {boolean} Whether the live connection is up.
 */
export function useLiveRefresh(callback, fallbackDelay, { enabled = true, reloadOnConnect = true } = {}) {
  const connected = useRealtimeConnected();
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  }, [callback]);

  usePolling(callback, fallbackDelay, [callback, connected], enabled && !connected);

  useEffect(() => {
    if (!enabled) return undefined;
    return onResync(() => saved.current());
  }, [enabled]);

  // Each time the connection comes up, what happened while it was down is unknown.
  // Not so right after the page appeared: it has only just loaded its data.
  const wasConnected = useRef(false);
  const mountedAt = useRef(Date.now());
  useEffect(() => {
    const cameUp = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!cameUp || !enabled || !reloadOnConnect) return;
    if (Date.now() - mountedAt.current > JUST_LOADED_MS) saved.current();
  }, [connected, enabled, reloadOnConnect]);

  return connected;
}
