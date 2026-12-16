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
import { AUCTION_FINAL_STATUSES, RISK_HOLD_REASON, type AuctionStatus } from '@shared';
import type { Db, DbOrTx, Tx } from '../../db/client.ts';
import {
  auctionRiskChecks,
  auctions,
  bidEvents,
  bids,
  fraudSignalUsers,
  fraudSignals,
  outbox,
} from '../../db/schema.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import {
  DEVICE_MIN_ACCOUNTS,
  evaluateAuction,
  evaluateDevice,
  evaluateIdentity,
  type BidderHistory,
  type Finding,
} from './rules.ts';
import { recomputeRisk, type RiskChange } from './score.ts';
import { deviceClusters, identityClusters, linksAmong, recordIdentityTraces, recordTraces } from './traces.ts';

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
 * @param created - when given, the findings recorded for the first time are added to it.
 * @returns the accounts whose signals changed.
 */
export async function saveFindings(
  db: DbOrTx,
  findings: Finding[],
  auctionId: string | null,
  created?: Finding[]
): Promise<string[]> {
  const affected = new Set<string>();
  for (const finding of findings) {
    const userIds = [...new Set(finding.userIds)].slice(0, MAX_USERS_PER_SIGNAL);
    const [inserted] = await db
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
    if (inserted) created?.push(finding);

    let signalId = inserted?.id;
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

/**
 * Suspends a running auction on the engine's own authority. Nothing happens to one
 * that is over, or that someone suspended already.
 * @returns whether the auction was stopped by this call.
 */
export async function holdAuction(db: Db, auctionId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const auction = await lockAuction(tx, auctionId);
    if (!auction || auction.isSuspended || finalStatuses.includes(auction.status)) return false;
    await tx
      .update(auctions)
      .set({ isSuspended: true, status: 'paused', suspensionReason: RISK_HOLD_REASON })
      .where(eq(auctions.id, auctionId));
    await tx.insert(outbox).values({ topic: 'auction.paused', payload: { auctionId } });
    return true;
  });
}

/**
 * Lets an auction the engine stopped run again, once nothing serious is still open
 * against it. The time it stood still is given back, as when an administrator resumes
 * a suspended auction. An auction an administrator suspended is not the engine's to
 * release, and is left alone.
 * @returns whether the auction was released by this call.
 */
export async function releaseAuctionHold(tx: Tx, auctionId: string, now: Date = new Date()): Promise<boolean> {
  const auction = await lockAuction(tx, auctionId);
  if (!auction || !auction.isSuspended || auction.suspensionReason !== RISK_HOLD_REASON) return false;
  const [stillOpen] = await tx
    .select({ id: fraudSignals.id })
    .from(fraudSignals)
    .where(
      and(eq(fraudSignals.auctionId, auctionId), eq(fraudSignals.status, 'OPEN'), eq(fraudSignals.severity, 'CRITICAL'))
    )
    .limit(1);
  if (stillOpen) return false;

  // Holding it was the last thing written to the row, so that is when it stopped.
  const lostMs = Math.max(0, now.getTime() - auction.updatedAt.getTime());
  const wasRunning = auction.startsAt <= auction.updatedAt;
  const endsAt = wasRunning ? new Date(auction.endsAt.getTime() + lostMs) : auction.endsAt;
  const status = auction.startsAt > now ? 'upcoming' : 'live';
  await tx
    .update(auctions)
    .set({ isSuspended: false, suspensionReason: null, status, endsAt })
    .where(eq(auctions.id, auctionId));
  await tx
    .insert(outbox)
    .values(
      status === 'live'
        ? { topic: 'auction.live', payload: { auctionId, endsAt: endsAt.toISOString() } }
        : { topic: 'auction.created', payload: { auctionId, status } }
    );
  return true;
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

  const fresh: Finding[] = [];
  const flagged = await saveFindings(db, findings, auctionId, fresh);
  const changes = await recomputeRisk(db, flagged);
  // As close to proof as it gets: stop the auction before it closes on a price that a
  // bidder tied to the seller pushed up. Once, when the finding is new: an
  // administrator who looked and resumed it is not overruled by the next scan.
  if (fresh.some((finding) => finding.severity === 'CRITICAL')) await holdAuction(db, auctionId);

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

/** Reports business numbers and identity documents that more than one account gave. */
export async function analyzeIdentities(db: Db): Promise<AnalysisResult> {
  const clusters = await identityClusters(db);
  const findings = clusters.flatMap((cluster) => evaluateIdentity(cluster.kind, cluster.value, cluster.userIds) ?? []);
  const flagged = await saveFindings(db, findings, null);
  return { flagged, changes: await recomputeRisk(db, flagged) };
}

/** One run: who each account says it is, every auction that is due, then the devices and the identities. */
export async function runRiskScan(db: Db, now: Date = new Date()): Promise<AnalysisResult> {
  const result: AnalysisResult = { flagged: [], changes: [] };
  // First, so the auctions below already see two accounts of one firm as linked.
  await recordIdentityTraces(db, now);
  for (const auctionId of await dueAuctions(db)) {
    const one = await analyzeAuction(db, auctionId);
    result.flagged.push(...one.flagged);
    result.changes.push(...one.changes);
  }
  for (const part of [await analyzeDevices(db, now), await analyzeIdentities(db)]) {
    result.flagged.push(...part.flagged);
    result.changes.push(...part.changes);
  }
  return result;
}
