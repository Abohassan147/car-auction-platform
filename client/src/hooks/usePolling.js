import { useEffect, useRef, useState } from 'react';

/**
 * Hook that repeatedly invokes a callback on a fixed interval, automatically
 * pausing while the document tab is hidden and resuming when it becomes visible.
 * @param {Function} callback - The function to run on each tick.
 * @param {number|null} delay - Interval in milliseconds; polling is disabled when null.
 * @param {Array} [deps=[]] - Additional dependencies that restart the interval when changed.
 * @param {boolean} [enabled=true] - Whether polling is active.
 * @returns {void}
 */
export default function usePolling(callback, delay, deps = [], enabled = true) {
  const savedCallback = useRef(callback);
  const [visible, setVisible] = useState(() => {
    if (typeof document === 'undefined') return true;
    return document.visibilityState !== 'hidden';
  });

  useEffect(() => {
    savedCallback.current = callback;
  }, [callback]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleVisibility = () => {
      setVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  useEffect(() => {
    if (!enabled || delay == null || !visible) return undefined;
    const id = setInterval(() => savedCallback.current(), delay);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [delay, enabled, visible, ...deps]);
}
