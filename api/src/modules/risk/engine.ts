/**
 * Runs the risk rules over auctions that changed since they were last looked at.
 *
 * It works from the database, not from a queue of events: an auction is due when it
 * has more bids than the engine has seen, or has closed since. That makes a run safe
 * to repeat, to interrupt, and to run on several instances at once (a finding is
 * recorded once whoever finds it), and twenty bids in a few seconds cost one look.
 * Bidding never waits for it.
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { AUCTION_FINAL_STATUSES, type AuctionStatus } from '@shared';
import type { Db, DbOrTx } from '../../db/client.ts';
import { auctionRiskChecks, auctions, bidEvents, bids, fraudSignalUsers, fraudSignals } from '../../db/schema.ts';
import { DEVICE_MIN_ACCOUNTS, evaluateAuction, evaluateDevice, type BidderHistory, type Finding } from './rules.ts';
import { recomputeRisk, type RiskChange } from './score.ts';
import { deviceClusters, linksAmong, recordTraces } from './traces.ts';

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];
/** Auctions looked at per run; the rest wait for the next one. */
const BATCH_SIZE = 25;
/** How far back a run looks for devices that gained an account. */
const DEVICE_LOOKBACK_MS = 60 * 60 * 1000;
/** Accounts attached to one signal at most (a device shared by hundreds is still one signal). */
const MAX_USERS_PER_SIGNAL = 25;

/**
 * Records findings that are new. A finding recorded before is left as it is, except
 * that an open one learns about accounts it did not know yet.
 * @returns the accounts whose signals changed.
 */
export async function saveFindings(db: DbOrTx, findings: Finding[], auctionId: string | null): Promise<string[]> {
  const affected = new Set<string>();
  for (const finding of findings) {
    const userIds = [...new Set(finding.userIds)].slice(0, MAX_USERS_PER_SIGNAL);
    const [created] = await db
      .insert(fraudSignals)
      .values({
        type: finding.type,
        severity: finding.severity,
        auctionId,
        dedupeKey: finding.dedupeKey,
        details: finding.details,
      })
      .onConflictDoNothing({ target: fraudSignals.dedupeKey })
      .returning({ id: fraudSignals.id });

    let signalId = created?.id;
    if (!signalId) {
      const [existing] = await db
        .select({ id: fraudSignals.id, status: fraudSignals.status })
        .from(fraudSignals)
        .where(eq(fraudSignals.dedupeKey, finding.dedupeKey));
      // Decided already: an administrator's answer stands.
      if (!existing || existing.status !== 'OPEN') continue;
      signalId = existing.id;
    }
    const added = await db
      .insert(fraudSignalUsers)
      .values(userIds.map((userId) => ({ signalId, userId })))
      .onConflictDoNothing()
      .returning({ userId: fraudSignalUsers.userId });
    for (const row of added) affected.add(row.userId);
  }
  return [...affected];
}

/** For each bidder: how many of the seller's auctions they bid on, out of how many in all, and how many they won. */
async function bidderHistories(db: DbOrTx, sellerId: string, bidderIds: string[]): Promise<BidderHistory[]> {
  if (bidderIds.length === 0) return [];
  const rows = await db
    .select({
      userId: bids.userId,
      auctionsTotal: sql<number>`count(distinct ${bids.auctionId})`.mapWith(Number),
      auctionsWithSeller:
        sql<number>`count(distinct ${bids.auctionId}) filter (where ${auctions.sellerUserId} = ${sellerId})`.mapWith(
          Number
        ),
      winsWithSeller:
        sql<number>`count(distinct ${bids.auctionId}) filter (where ${auctions.sellerUserId} = ${sellerId} and ${auctions.status} = 'sold' and ${auctions.winnerUserId} = ${bids.userId})`.mapWith(
          Number
        ),
    })
    .from(bids)
    .innerJoin(auctions, eq(auctions.id, bids.auctionId))
    .where(inArray(bids.userId, bidderIds))
    .groupBy(bids.userId);
  return rows;
}

export interface AnalysisResult {
  /** Accounts that gained a signal. */
  flagged: string[];
  changes: RiskChange[];
}

/** Looks at one auction and records what the rules find. */
export async function analyzeAuction(db: Db, auctionId: string): Promise<AnalysisResult> {
  const [auction] = await db.select().from(auctions).where(eq(auctions.id, auctionId));
  if (!auction) return { flagged: [], changes: [] };

  const bidRows = await db
    .select({ userId: bids.userId })
    .from(bids)
    .where(eq(bids.auctionId, auctionId))
    .orderBy(asc(bids.amountAgorot));

  // Every attempt on this auction, refused ones included, says where its account was.
  const seen = await db
    .selectDistinct({ userId: bidEvents.userId, ip: bidEvents.ip, deviceId: bidEvents.deviceId })
    .from(bidEvents)
    .where(and(eq(bidEvents.auctionId, auctionId), isNotNull(bidEvents.userId)));
  for (const row of seen) {
    if (row.userId) await recordTraces(db, row.userId, { ip: row.ip, deviceId: row.deviceId });
  }

  const bidderIds = [...new Set(bidRows.map((bid) => bid.userId))];
  const findings = evaluateAuction({
    auctionId,
    sellerId: auction.sellerUserId,
    bids: bidRows,
    links: await linksAmong(db, [auction.sellerUserId, ...bidderIds]),
    histories: await bidderHistories(db, auction.sellerUserId, bidderIds),
  });

  const flagged = await saveFindings(db, findings, auctionId);
  const changes = await recomputeRisk(db, flagged);

  // The count read at the start: bids that arrived meanwhile make the auction due again.
  const checked = {
    bidsCount: auction.bidsCount,
    closed: finalStatuses.includes(auction.status),
    checkedAt: new Date(),
  };
  await db
    .insert(auctionRiskChecks)
    .values({ auctionId, ...checked })
    .onConflictDoUpdate({ target: auctionRiskChecks.auctionId, set: checked });
  return { flagged, changes };
}

/** Auctions with bids the engine has not seen, or that closed since it last looked. */
export async function dueAuctions(db: DbOrTx, limit = BATCH_SIZE): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select a.id
    from auctions a
    left join auction_risk_checks c on c.auction_id = a.id
    where a.bids_count > coalesce(c.bids_count, 0)
       or (a.bids_count > 0 and a.status in ('sold', 'ended', 'cancelled') and not coalesce(c.closed, false))
    order by a.updated_at
    limit ${limit}
  `);
  return rows.map((row) => row.id);
}

/** Reports devices that several accounts were used from. */
export async function analyzeDevices(db: Db, now: Date = new Date()): Promise<AnalysisResult> {
  const clusters = await deviceClusters(db, new Date(now.getTime() - DEVICE_LOOKBACK_MS), DEVICE_MIN_ACCOUNTS);
  const findings = clusters.flatMap((cluster) => evaluateDevice(cluster.deviceId, cluster.userIds) ?? []);
  const flagged = await saveFindings(db, findings, null);
  return { flagged, changes: await recomputeRisk(db, flagged) };
}

/** One run: every auction that is due, then the devices. */
export async function runRiskScan(db: Db, now: Date = new Date()): Promise<AnalysisResult> {
  const result: AnalysisResult = { flagged: [], changes: [] };
  for (const auctionId of await dueAuctions(db)) {
    const one = await analyzeAuction(db, auctionId);
    result.flagged.push(...one.flagged);
    result.changes.push(...one.changes);
  }
  const devices = await analyzeDevices(db, now);
  result.flagged.push(...devices.flagged);
  result.changes.push(...devices.changes);
  return result;
}
