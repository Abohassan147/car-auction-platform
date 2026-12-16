import { useEffect, useRef, useState } from 'react';
import {
  EXTENDED_NOTE_MS,
  FLASH_MS,
  announcementDelay,
  endTimeExtended,
  highestBid,
  newBidIds,
} from './liveSignals';

const NONE = new Set();

/**
 * What changed on the auction since the page first showed it, for the parts of the
 * page that make a change noticeable: the rows to flash, a counter that moves when
 * the price should bump, the price to say aloud, and whether the end just moved.
 *
 * Nothing is reported for the first list of bids, nor when the page shows a
 * different auction, nor when it merely re-renders: only bids that were not on the
 * page before count. They may come pushed by the server or from a refresh.
 *
 * @param {object|null} auction
 * @param {object[]} bids
 * @param {string|null} state - The derived state of the auction.
 * @returns {{
 *   freshBidIds: Set<string>, priceBump: number, announcedPrice: number|null,
 *   timeExtended: boolean,
 * }}
 */
export default function useLiveSignals(auction, bids, state) {
  const [freshBidIds, setFreshBidIds] = useState(NONE);
  const [priceBump, setPriceBump] = useState(0);
  const [announcedPrice, setAnnouncedPrice] = useState(null);
  const [timeExtended, setTimeExtended] = useState(false);

  // What the page has already shown of the auction it is on.
  const shown = useRef({ auctionId: null, seen: null, endsAt: null });
  const lastAnnouncedAt = useRef(null);
  const timers = useRef({ flash: null, announce: null, extended: null });
  // The price to say when a delayed announcement comes due: the latest one.
  const price = useRef(null);
  price.current = highestBid(bids)?.amount ?? auction?.currentPrice ?? null;

  const auctionId = auction ? String(auction._id ?? auction.id ?? '') : '';
  const endsAt = auction?.endsAt ?? null;

  useEffect(() => {
    if (!auctionId) return;
    const known = shown.current;
    const pending = timers.current;

    if (known.auctionId !== auctionId) {
      // First load, or the route moved to another auction: this is the starting point.
      shown.current = { auctionId, seen: new Set(bids.map((bid) => String(bid._id ?? bid.id))), endsAt };
      for (const name of Object.keys(pending)) {
        clearTimeout(pending[name]);
        pending[name] = null;
      }
      lastAnnouncedAt.current = null;
      setFreshBidIds(NONE);
      setAnnouncedPrice(null);
      setTimeExtended(false);
      return;
    }

    const fresh = newBidIds(known.seen, bids);
    if (fresh.length > 0) {
      for (const id of fresh) known.seen.add(id);
      setFreshBidIds((previous) => new Set([...previous, ...fresh]));
      clearTimeout(pending.flash);
      pending.flash = setTimeout(() => setFreshBidIds(NONE), FLASH_MS);
      setPriceBump((count) => count + 1);

      const announce = () => {
        pending.announce = null;
        lastAnnouncedAt.current = Date.now();
        setAnnouncedPrice(price.current);
      };
      const wait = announcementDelay(lastAnnouncedAt.current, Date.now());
      if (wait === 0) announce();
      else if (!pending.announce) pending.announce = setTimeout(announce, wait);
    }

    if (endTimeExtended(known.endsAt, endsAt, state)) {
      setTimeExtended(true);
      clearTimeout(pending.extended);
      pending.extended = setTimeout(() => setTimeExtended(false), EXTENDED_NOTE_MS);
    }
    known.endsAt = endsAt;
  }, [auctionId, bids, endsAt, state]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const name of Object.keys(pending)) {
        clearTimeout(pending[name]);
        pending[name] = null;
      }
    };
  }, []);

  // A price that went down means bids were taken out of the auction. The price that
  // was read out is no longer the highest bid, so it stops being announced.
  const currentPrice = auction?.currentPrice ?? null;
  useEffect(() => {
    if (announcedPrice !== null && currentPrice !== null && currentPrice < announcedPrice) setAnnouncedPrice(null);
  }, [announcedPrice, currentPrice]);

  return { freshBidIds, priceBump, announcedPrice, timeExtended };
}
