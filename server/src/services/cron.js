import cron from 'node-cron';
import Auction from '../models/Auction.js';
import { loadSystemConfig } from './systemConfig.js';
import { finalizeAuctionFromBids } from './auctionFinalization.js';

/**
 * One scheduler tick over the auction lifecycle: promotes due draft/upcoming auctions to 'live'
 * and finalizes live auctions whose end time has passed. No-ops when auctions are globally paused.
 * Reads SystemConfig/Auction and writes Auction documents (and triggers finalization side effects).
 * Exported for the lifecycle tests; the scheduler calls it through safeTick.
 * @returns {Promise<void>} Resolves when the tick completes.
 */
export async function tickAuctions() {
  const config = await loadSystemConfig();
  if (config.auctionsPaused) return;
  const now = new Date();
  // Suspended auctions are frozen by an administrator: they neither go live nor get
  // sold while isSuspended is set, exactly as the public list and the bid path treat them.
  const notSuspended = { isSuspended: { $ne: true } };
  // Promote drafts to live
  await Auction.updateMany(
    { status: { $in: ['draft', 'upcoming'] }, startsAt: { $lte: now }, ...notSuspended },
    { status: 'live' }
  );
  // Close ended auctions. Each failure is isolated so one bad auction cannot
  // block finalization of the rest of the batch.
  const toClose = await Auction.find({ status: 'live', endsAt: { $lte: now }, ...notSuspended });
  for (const auction of toClose) {
    try {
      await finalizeAuctionFromBids(auction);
    } catch (err) {
      console.error(`cron: failed to finalize auction ${auction._id}`, err);
    }
  }
}

// Prevents overlapping ticks: node-cron does not skip a run while the previous
// one is still executing.
let tickInProgress = false;

/**
 * Runs one guarded scheduler tick: skips if a tick is already running and never
 * lets an error escape (an unhandled rejection inside node-cron could bring the
 * process down under Node's default policy).
 * @returns {Promise<void>} Resolves when the tick completes or is skipped.
 */
async function safeTick() {
  if (tickInProgress) return;
  tickInProgress = true;
  try {
    await tickAuctions();
  } catch (err) {
    console.error('cron tick error', err);
  } finally {
    tickInProgress = false;
  }
}

/**
 * Starts the auction lifecycle scheduler: runs one tick immediately and then every minute via cron.
 * Side effect: registers a recurring node-cron job.
 * @returns {void}
 */
export function scheduleAuctionCron() {
  // run at start and then every minute
  safeTick();
  cron.schedule('*/1 * * * *', safeTick);
}
