/**
 * From findings to what happens to an account.
 *
 * An account's risk score adds up the kinds of evidence against it: each kind of
 * signal counts once, at the weight of its most serious open or confirmed instance.
 * Counting kinds and not instances matters: a keen bidder who gets into ten bidding
 * contests is not ten times as suspicious as one who got into one.
 *
 * The engine restricts on its own only as far as "cannot bid or list until someone
 * looks": LIMITED from 40 points, UNDER_REVIEW from 80. It never bans, and it never
 * touches an account an administrator suspended or banned. A restriction it applied
 * itself is lifted again when the signals behind it are dismissed.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { UserStatus } from '@shared';
import type { DbOrTx } from '../../db/client.ts';
import {
  adminAuditLog,
  fraudSignalUsers,
  fraudSignals,
  users,
  type FraudSeverity,
  type FraudSignalType,
} from '../../db/schema.ts';

export const SEVERITY_WEIGHT: Record<FraudSeverity, number> = { LOW: 10, MEDIUM: 20, HIGH: 40, CRITICAL: 80 };
export const LIMITED_FROM = 40;
export const UNDER_REVIEW_FROM = 80;

/** Written to `users.status_reason` when the engine, not a person, restricted the account. */
export const ENGINE_REASON = 'RISK_ENGINE';

export function riskScore(signals: { type: FraudSignalType; severity: FraudSeverity }[]): number {
  const heaviest = new Map<FraudSignalType, number>();
  for (const signal of signals) {
    heaviest.set(signal.type, Math.max(heaviest.get(signal.type) ?? 0, SEVERITY_WEIGHT[signal.severity]));
  }
  return [...heaviest.values()].reduce((sum, weight) => sum + weight, 0);
}

export function statusForScore(score: number): 'ACTIVE' | 'LIMITED' | 'UNDER_REVIEW' {
  if (score >= UNDER_REVIEW_FROM) return 'UNDER_REVIEW';
  if (score >= LIMITED_FROM) return 'LIMITED';
  return 'ACTIVE';
}

const RANK: Partial<Record<UserStatus, number>> = { ACTIVE: 0, LIMITED: 1, UNDER_REVIEW: 2 };

/**
 * The status the engine moves an account to, or null to leave it alone.
 * @param current - The account's status and who set it.
 */
export function nextStatus(
  current: { status: UserStatus; statusReason: string | null },
  score: number
): 'ACTIVE' | 'LIMITED' | 'UNDER_REVIEW' | null {
  const currentRank = RANK[current.status];
  // Suspended and banned accounts are an administrator's decision.
  if (currentRank === undefined) return null;
  const target = statusForScore(score);
  const targetRank = RANK[target] ?? 0;
  if (targetRank > currentRank) return target;
  // Only undo what the engine itself did.
  if (targetRank < currentRank && current.statusReason === ENGINE_REASON) return target;
  return null;
}

export interface RiskChange {
  userId: string;
  score: number;
  from: UserStatus;
  to: UserStatus;
}

/**
 * Recalculates the score of each account from its signals and applies the status that
 * follows. Administrators are never scored.
 * @returns the accounts whose status changed.
 */
export async function recomputeRisk(db: DbOrTx, userIds: string[]): Promise<RiskChange[]> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];

  const [accounts, rows] = await Promise.all([
    db
      .select({ id: users.id, role: users.role, status: users.status, statusReason: users.statusReason })
      .from(users)
      .where(inArray(users.id, ids)),
    db
      .select({ userId: fraudSignalUsers.userId, type: fraudSignals.type, severity: fraudSignals.severity })
      .from(fraudSignalUsers)
      .innerJoin(fraudSignals, eq(fraudSignals.id, fraudSignalUsers.signalId))
      .where(and(inArray(fraudSignalUsers.userId, ids), inArray(fraudSignals.status, ['OPEN', 'CONFIRMED']))),
  ]);

  const changes: RiskChange[] = [];
  for (const account of accounts) {
    if (account.role === 'admin') continue;
    const score = riskScore(rows.filter((row) => row.userId === account.id));
    const to = nextStatus(account, score);
    await db
      .update(users)
      .set({
        riskScore: score,
        ...(to === null ? {} : { status: to, statusReason: to === 'ACTIVE' ? null : ENGINE_REASON }),
      })
      .where(eq(users.id, account.id));
    if (to === null) continue;
    changes.push({ userId: account.id, score, from: account.status, to });
    // No administrator did this, so the actor is empty; the record is there all the same.
    await db.insert(adminAuditLog).values({
      actorId: null,
      action: 'risk_status_changed',
      targetType: 'User',
      targetId: account.id,
      metadata: { from: account.status, to, score },
    });
  }
  return changes;
}
