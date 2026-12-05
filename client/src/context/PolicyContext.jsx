import React, { createContext, useContext, useEffect, useState } from 'react';
import { backend } from '../services/backend';
import { DEFAULT_POLICY, mergePolicy } from '../constants/auctionPolicy';

const PolicyContext = createContext(DEFAULT_POLICY);

/**
 * Loads the policy numbers (bid increment, cancel window, image limits...) from the
 * API once per page load and serves them to every hint and button check. Until the
 * answer arrives, and if it never does, the defaults in constants/auctionPolicy.js
 * apply; they match the server's current values.
 */
export function PolicyProvider({ children }) {
  const [policy, setPolicy] = useState(DEFAULT_POLICY);

  useEffect(() => {
    let cancelled = false;
    backend.policy()
      .then((remote) => {
        if (!cancelled) setPolicy(mergePolicy(remote));
      })
      .catch(() => {
        // Defaults stay in force; the server enforces the real limits anyway.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return <PolicyContext.Provider value={policy}>{children}</PolicyContext.Provider>;
}

/**
 * The current policy numbers (see DEFAULT_POLICY for the keys).
 * @returns {typeof DEFAULT_POLICY}
 */
export function usePolicy() {
  return useContext(PolicyContext);
}
