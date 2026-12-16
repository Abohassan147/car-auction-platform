/**
 * The administrators' side of the risk engine: the queue of signals waiting for a
 * decision, a closer look at one account, and what an administrator can do about it.
 * Every decision is written to the admin audit log with the action itself.
 */
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { UserStatus } from '@shared';
import type { Db } from '../../db/client.ts';
import {
  FRAUD_SIGNAL_STATUSES,
  auctions,
  bids,
  cars,
  fraudSignalUsers,
  fraudSignals,
  strikes,
  users,
  type FraudSignal,
} from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { limit, requireRole } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { revokeAllSessions } from '../auth/sessions.ts';
import { voidBidsOf } from '../bids/voidBids.ts';
import { getPagination, paginate } from '../auctions/query.ts';
import { releaseAuctionHold } from './engine.ts';
import { recomputeRisk } from './score.ts';
import { linkedAccounts, tracesOf } from './traces.ts';

const listQuery = z.object({
  status: z
    .enum([...FRAUD_SIGNAL_STATUSES, 'ALL'])
    .default('OPEN')
    .catch('OPEN'),
  page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
});
const idParams = z.object({ id: uuid });
const note = z.string().trim().max(1000).optional();
const resolveBody = z.object({ decision: z.enum(['CONFIRMED', 'DISMISSED', 'OPEN']), note });

/**
 * MARK_SAFE: looked at, nothing wrong; the open signals are dismissed and the account
 * is active again. The others set the account's status.
 */
const USER_ACTIONS = ['MARK_SAFE', 'LIMIT', 'UNDER_REVIEW', 'SUSPEND', 'BAN'] as const;
const statusBody = z.object({ action: z.enum(USER_ACTIONS), note });
const STATUS_FOR: Record<Exclude<(typeof USER_ACTIONS)[number], 'MARK_SAFE'>, UserStatus> = {
  LIMIT: 'LIMITED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  SUSPEND: 'SUSPENDED',
  BAN: 'BANNED',
};

const accountColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
  status: users.status,
  riskScore: users.riskScore,
};

const carTitle = (car: { year: number | null; make: string | null; model: string | null }): string =>
  [car.year, car.make, car.model].filter(Boolean).join(' ') || 'Car';

/** Signals with the accounts and the auction they are about. */
async function presentSignals(db: Db, signals: FraudSignal[]) {
  if (signals.length === 0) return [];
  const ids = signals.map((signal) => signal.id);
  const auctionIds = signals.flatMap((signal) => (signal.auctionId ? [signal.auctionId] : []));
  const [people, lots] = await Promise.all([
    db
      .select({ signalId: fraudSignalUsers.signalId, ...accountColumns })
      .from(fraudSignalUsers)
      .innerJoin(users, eq(users.id, fraudSignalUsers.userId))
      .where(inArray(fraudSignalUsers.signalId, ids)),
    auctionIds.length
      ? db
          .select({
            id: auctions.id,
            status: auctions.status,
            sellerUserId: auctions.sellerUserId,
            year: cars.year,
            make: cars.make,
            model: cars.model,
          })
          .from(auctions)
          .innerJoin(cars, eq(cars.id, auctions.carId))
          .where(inArray(auctions.id, auctionIds))
      : [],
  ]);
  const lotById = new Map(lots.map((lot) => [lot.id, lot]));

  return signals.map((signal) => {
    const lot = signal.auctionId ? lotById.get(signal.auctionId) : undefined;
    return {
      id: signal.id,
      type: signal.type,
      severity: signal.severity,
      status: signal.status,
      details: signal.details,
      createdAt: signal.createdAt,
      resolvedAt: signal.resolvedAt,
      resolutionNote: signal.resolutionNote,
      auction: lot ? { id: lot.id, status: lot.status, title: carTitle(lot) } : null,
      users: people
        .filter((person) => person.signalId === signal.id)
        .map(({ signalId: _signalId, ...person }) => ({ ...person, isSeller: lot?.sellerUserId === person.id })),
    };
  });
}

/** Routes under /api/admin/fraud. */
export function riskRoutes(db: Db) {
  return async function routes(app: FastifyInstance): Promise<void> {
    app.get('/signals', async (request) => {
      requireRole(request, 'admin');
      const query = parse(listQuery, request.query);
      const { page, limit: size, offset } = getPagination(query);
      const where = query.status === 'ALL' ? undefined : eq(fraudSignals.status, query.status);

      const [rows, totals, open] = await Promise.all([
        db
          .select()
          .from(fraudSignals)
          .where(where)
          // The most serious first, and among equals the newest.
          .orderBy(desc(fraudSignals.severity), desc(fraudSignals.createdAt))
          .limit(size)
          .offset(offset),
        db.select({ total: count() }).from(fraudSignals).where(where),
        db
          .select({ severity: fraudSignals.severity, total: count() })
          .from(fraudSignals)
          .where(eq(fraudSignals.status, 'OPEN'))
          .groupBy(fraudSignals.severity),
      ]);
      return {
        ...paginate(await presentSignals(db, rows), totals[0]?.total ?? 0, { page, limit: size }),
        open: Object.fromEntries(open.map((row) => [row.severity, row.total])),
      };
    });

    app.post('/signals/:id/resolve', limit(60), async (request) => {
      const admin = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const input = parse(resolveBody, request.body);
      const resolved = input.decision !== 'OPEN';

      const signal = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(fraudSignals)
          .set({
            status: input.decision,
            resolvedAt: resolved ? new Date() : null,
            resolvedBy: resolved ? admin.id : null,
            resolutionNote: resolved ? (input.note ?? null) : null,
          })
          .where(eq(fraudSignals.id, id))
          .returning();
        if (!updated) throw new AppError(404, 'SIGNAL_NOT_FOUND', 'Signal not found');
        const involved = await tx
          .select({ userId: fraudSignalUsers.userId })
          .from(fraudSignalUsers)
          .where(eq(fraudSignalUsers.signalId, id));
        // A dismissed signal no longer counts against the accounts it named.
        await recomputeRisk(
          tx,
          involved.map((row) => row.userId)
        );
        // If the engine stopped the auction over this, dismissing it lets the auction run again.
        if (input.decision === 'DISMISSED' && updated.auctionId) await releaseAuctionHold(tx, updated.auctionId);
        await recordAdminAction(tx, request, {
          action: `fraud_signal_${input.decision.toLowerCase()}`,
          targetType: 'FraudSignal',
          targetId: id,
          metadata: { type: updated.type, note: input.note },
        });
        return updated;
      });
      return { signal: (await presentSignals(db, [signal]))[0] };
    });

    app.get('/users/:id', async (request) => {
      requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const [user] = await db
        .select({
          ...accountColumns,
          phone: users.phone,
          statusReason: users.statusReason,
          isEmailVerified: users.isEmailVerified,
          isPhoneVerified: users.isPhoneVerified,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, id));
      if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');

      const [signalRows, linked, traces, bidding, listings] = await Promise.all([
        db
          .select({ signal: fraudSignals })
          .from(fraudSignalUsers)
          .innerJoin(fraudSignals, eq(fraudSignals.id, fraudSignalUsers.signalId))
          .where(eq(fraudSignalUsers.userId, id))
          .orderBy(desc(fraudSignals.createdAt))
          .limit(50),
        linkedAccounts(db, id),
        tracesOf(db, id),
        db
          .select({
            auctions: sql<number>`count(distinct ${bids.auctionId})`.mapWith(Number),
            bids: count(),
          })
          .from(bids)
          .where(eq(bids.userId, id)),
        db.select({ listed: count() }).from(auctions).where(eq(auctions.sellerUserId, id)),
      ]);
      const [wins] = await db
        .select({ total: count() })
        .from(auctions)
        .where(and(eq(auctions.winnerUserId, id), eq(auctions.status, 'sold')));
      // Sales that fell through because of this account.
      const strikeRows = await db
        .select({ reason: strikes.reason, dealId: strikes.dealId, createdAt: strikes.createdAt })
        .from(strikes)
        .where(eq(strikes.userId, id))
        .orderBy(desc(strikes.createdAt))
        .limit(20);

      const linkedIds = [...new Set(linked.map((link) => link.userId))];
      const linkedUsers = linkedIds.length
        ? await db.select(accountColumns).from(users).where(inArray(users.id, linkedIds))
        : [];
      const byId = new Map(linkedUsers.map((account) => [account.id, account]));

      return {
        user,
        activity: {
          auctionsBidOn: bidding[0]?.auctions ?? 0,
          bids: bidding[0]?.bids ?? 0,
          auctionsWon: wins?.total ?? 0,
          auctionsListed: listings[0]?.listed ?? 0,
        },
        strikes: strikeRows,
        signals: await presentSignals(
          db,
          signalRows.map((row) => row.signal)
        ),
        // Other accounts seen from the same device or address.
        linked: linked.flatMap((link) => {
          const account = byId.get(link.userId);
          return account ? [{ user: account, kind: link.kind, value: link.value, lastSeenAt: link.lastSeenAt }] : [];
        }),
        traces,
      };
    });

    app.post('/users/:id/status', limit(30), async (request) => {
      const admin = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const input = parse(statusBody, request.body);
      if (id === admin.id) throw new AppError(400, 'CANNOT_CHANGE_SELF', 'You cannot change your own account here');

      const updated = await db.transaction(async (tx) => {
        const [target] = await tx.select().from(users).where(eq(users.id, id)).for('update');
        if (!target || target.deletedAt) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
        if (target.role === 'admin') {
          throw new AppError(403, 'FORBIDDEN', 'Administrator accounts cannot be restricted here');
        }

        if (input.action === 'MARK_SAFE') {
          const open = await tx
            .select({ id: fraudSignals.id })
            .from(fraudSignalUsers)
            .innerJoin(fraudSignals, eq(fraudSignals.id, fraudSignalUsers.signalId))
            .where(and(eq(fraudSignalUsers.userId, id), eq(fraudSignals.status, 'OPEN')));
          const signalIds = open.map((row) => row.id);
          let others: string[] = [];
          if (signalIds.length > 0) {
            await tx
              .update(fraudSignals)
              .set({
                status: 'DISMISSED',
                resolvedAt: new Date(),
                resolvedBy: admin.id,
                resolutionNote: input.note ?? 'Account marked safe',
              })
              .where(inArray(fraudSignals.id, signalIds));
            // Auctions the engine stopped over those signals run again.
            const held = await tx
              .selectDistinct({ auctionId: fraudSignals.auctionId })
              .from(fraudSignals)
              .where(inArray(fraudSignals.id, signalIds));
            for (const row of held) if (row.auctionId) await releaseAuctionHold(tx, row.auctionId);
            const involved = await tx
              .select({ userId: fraudSignalUsers.userId })
              .from(fraudSignalUsers)
              .where(inArray(fraudSignalUsers.signalId, signalIds));
            others = involved.map((row) => row.userId).filter((userId) => userId !== id);
          }
          await tx.update(users).set({ status: 'ACTIVE', statusReason: null }).where(eq(users.id, id));
          // The other accounts those signals named are judged again without them.
          await recomputeRisk(tx, [id, ...others]);
        } else {
          const status = STATUS_FOR[input.action];
          await tx
            .update(users)
            .set({ status, statusReason: input.note ?? 'Set by an administrator' })
            .where(eq(users.id, id));
          // A banned account is signed out everywhere, not just refused from now on.
          if (status === 'BANNED') {
            await revokeAllSessions(tx, id);
            // Their bids come out of the auctions still running.
            await voidBidsOf(tx, id, input.note ?? 'Account banned after a risk review');
          }
        }

        await recordAdminAction(tx, request, {
          action: `fraud_user_${input.action.toLowerCase()}`,
          targetType: 'User',
          targetId: id,
          metadata: { from: target.status, note: input.note },
        });
        const [after] = await tx
          .select({ ...accountColumns, statusReason: users.statusReason })
          .from(users)
          .where(eq(users.id, id));
        return after;
      });
      return { user: updated };
    });
  };
}
