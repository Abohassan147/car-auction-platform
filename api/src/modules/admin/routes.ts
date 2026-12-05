/**
 * The administrators' dashboard: figures, accounts, auctions, the marketplace
 * switches and the logs. Ported from server/src/controllers/adminController.js.
 *
 * What changed on purpose:
 * - Time an auction spends suspended, or the marketplace spends paused, is given back
 *   when it resumes. Nobody could bid during it, so it must not eat into the auction.
 * - Removing an account keeps its records and wipes what identifies the person, and
 *   is refused while the account still has business in progress.
 * - The settings screen cannot overwrite the fee schedule, which has its own
 *   validated route.
 */
import { and, count, desc, eq, gt, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AUCTION_FINAL_STATUSES, USER_ROLES, USER_STATUSES, agorotToShekels, type AuctionStatus } from '@shared';
import type { DbOrTx } from '../../db/client.ts';
import {
  adminAuditLog,
  apiLogs,
  auctions,
  bids,
  cars,
  categories,
  deals,
  fees,
  outbox,
  paymentMethods,
  proxyBids,
  systemConfig,
  uploads,
  users,
  verificationCodes,
  watchlistItems,
  type User,
} from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { limit, requireRole } from '../../http/security.ts';
import { parse, personName, phone, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import { lockAuction } from '../auctions/lifecycle.ts';
import { issueCode } from '../auth/codes.ts';
import { revokeAllSessions } from '../auth/sessions.ts';
import type { MarketContext } from '../context.ts';
import { deleteUploads } from '../media/uploads.ts';

export const ADMIN_LIST_LIMIT = 200;

/** Settings that have their own validated routes; the general settings screen leaves them alone. */
const PROTECTED_SETTINGS = ['money', 'verification', 'auctionsPausedAt'];

const finalStatuses: AuctionStatus[] = [...AUCTION_FINAL_STATUSES];
const idParams = z.object({ id: uuid });
const shortNote = z
  .string()
  .max(1000)
  .transform((value) => value.replace(/[<>]/g, '').trim().slice(0, 500));

const userBody = z.object({
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(USER_STATUSES).optional(),
  statusReason: shortNote.optional(),
  name: personName.optional(),
  // A number can be corrected, not removed: an account without one cannot sign in.
  phone: phone.optional(),
});
const suspendBody = z.object({ isSuspended: z.boolean(), reason: shortNote.optional() });
const configBody = z.object({
  auctionsPaused: z.boolean().optional(),
  maintenanceMode: z.boolean().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const presentUser = (user: User) => ({
  _id: user.id,
  id: user.id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  status: user.status,
  statusReason: user.statusReason,
  isEmailVerified: user.isEmailVerified,
  isPhoneVerified: user.isPhoneVerified,
  identityVerified: user.identityVerifiedAt !== null,
  riskScore: user.riskScore,
  createdAt: user.createdAt,
});

/**
 * Stops or restarts the whole marketplace. When it restarts, every auction that was
 * running when it stopped gets the stopped time back.
 */
export async function setMarketplacePaused(tx: DbOrTx, paused: boolean, actorId: string | null, now = new Date()) {
  const [config] = await tx.select().from(systemConfig).where(eq(systemConfig.id, 1)).for('update');
  if (!config) throw new Error('system_config row is missing');
  if (config.auctionsPaused === paused) return { changed: false, extended: 0 };

  const settings = { ...config.settings };
  let extended = 0;
  if (paused) {
    settings.auctionsPausedAt = now.toISOString();
  } else {
    const since = typeof settings.auctionsPausedAt === 'string' ? new Date(settings.auctionsPausedAt) : null;
    delete settings.auctionsPausedAt;
    if (since && !Number.isNaN(since.getTime()) && since < now) {
      const lostMs = now.getTime() - since.getTime();
      const resumed = await tx
        .update(auctions)
        .set({ endsAt: sql`${auctions.endsAt} + ${`${lostMs} milliseconds`}::interval` })
        .where(and(eq(auctions.status, 'live'), eq(auctions.isSuspended, false), gt(auctions.endsAt, since)))
        .returning({ id: auctions.id, endsAt: auctions.endsAt });
      extended = resumed.length;
      if (resumed.length > 0) {
        await tx.insert(outbox).values(
          resumed.map((auction) => ({
            topic: 'auction.live',
            payload: { auctionId: auction.id, endsAt: auction.endsAt.toISOString() },
          }))
        );
      }
    }
  }
  await tx
    .update(systemConfig)
    .set({ auctionsPaused: paused, settings, updatedBy: actorId })
    .where(eq(systemConfig.id, 1));
  return { changed: true, extended };
}

/** Routes under /api/admin. Administrators only. */
export function adminRoutes(ctx: MarketContext) {
  const { db } = ctx;

  /** Nobody restricts themselves out of the system, and administrators do not restrict each other. */
  function assertModeratable(actor: User, target: User): void {
    if (actor.id === target.id) {
      throw new AppError(400, 'CANNOT_CHANGE_SELF', 'You cannot change the role or status of your own account.');
    }
    if (target.role === 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'An administrator account cannot be moderated by another administrator.');
    }
  }

  async function loadUser(tx: DbOrTx, id: string): Promise<User> {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!user || user.deletedAt) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    return user;
  }

  /** What an account still has going on that removing it would leave hanging. */
  async function openBusiness(tx: DbOrTx, userId: string): Promise<string[]> {
    const [[selling], [dealing], [owing], [bidding]] = await Promise.all([
      tx
        .select({ n: count() })
        .from(auctions)
        .where(and(eq(auctions.sellerUserId, userId), sql`${auctions.status} not in ('ended', 'sold', 'cancelled')`)),
      tx
        .select({ n: count() })
        .from(deals)
        .where(
          and(
            inArray(deals.state, ['offered', 'pending', 'disputed']),
            or(eq(deals.buyerUserId, userId), eq(deals.sellerUserId, userId))
          )
        ),
      tx
        .select({ n: count() })
        .from(fees)
        .where(and(eq(fees.userId, userId), inArray(fees.status, ['pending', 'failed']))),
      tx
        .select({ n: count() })
        .from(bids)
        .innerJoin(auctions, eq(auctions.id, bids.auctionId))
        .where(and(eq(bids.userId, userId), sql`${auctions.status} not in ('ended', 'sold', 'cancelled')`)),
    ]);
    return [
      ...(selling!.n > 0 ? ['auctions that are still open'] : []),
      ...(dealing!.n > 0 ? ['a sale in progress'] : []),
      ...(owing!.n > 0 ? ['fees that are not settled'] : []),
      ...(bidding!.n > 0 ? ['bids on auctions that are still open'] : []),
    ];
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    app.addHook('onRequest', async (request) => {
      requireRole(request, 'admin');
    });

    /* ---------- figures ---------- */

    app.get('/stats', async () => {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const [[carsTotal], [auctionsTotal], [usersTotal], [bidsTotal], [categoriesTotal], [live], [today], [config]] =
        await Promise.all([
          db.select({ n: count() }).from(cars).where(isNull(cars.deletedAt)),
          db.select({ n: count() }).from(auctions),
          db.select({ n: count() }).from(users).where(isNull(users.deletedAt)),
          db.select({ n: count() }).from(bids),
          db.select({ n: count() }).from(categories),
          db
            .select({ n: count() })
            .from(auctions)
            .where(and(eq(auctions.status, 'live'), gt(auctions.endsAt, new Date()))),
          db
            .select({ n: count() })
            .from(users)
            .where(and(gte(users.createdAt, startOfDay), isNull(users.deletedAt))),
          db.select({ paused: systemConfig.auctionsPaused }).from(systemConfig),
        ]);
      return {
        totals: {
          cars: carsTotal!.n,
          auctions: auctionsTotal!.n,
          users: usersTotal!.n,
          bids: bidsTotal!.n,
          categories: categoriesTotal!.n,
        },
        liveAuctions: live!.n,
        newUsersToday: today!.n,
        auctionsPaused: config?.paused ?? false,
      };
    });

    // Each status comes from something real: a query that ran, a switch, a setting.
    app.get('/server-status', async () => {
      const [config] = await db.select().from(systemConfig);
      const paused = config?.auctionsPaused ?? false;
      const email = Boolean(ctx.env.SENDGRID_API_KEY);
      const sms = Boolean(ctx.env.TWILIO_ACCOUNT_SID && ctx.env.TWILIO_AUTH_TOKEN && ctx.env.TWILIO_FROM_NUMBER);
      const storage = ctx.uploads.storage;
      return {
        services: [
          { key: 'database', name: 'Database', status: 'healthy', detail: 'Connected' },
          {
            key: 'auctionEngine',
            name: 'Auction Engine',
            status: paused ? 'paused' : 'running',
            detail: paused
              ? 'Globally paused'
              : ctx.env.RUN_JOBS
                ? 'Timed jobs and bidding active'
                : 'Bidding active; timed jobs run on another instance',
          },
          { key: 'chat', name: 'Chat', status: 'online', detail: 'Messages between buyer and seller' },
          {
            key: 'email',
            name: 'Email',
            status: email ? 'online' : 'offline',
            detail: email
              ? `SendGrid, sending as ${ctx.env.EMAIL_FROM_EMAIL}`
              : 'No provider: messages are written to the log',
          },
          {
            key: 'sms',
            name: 'SMS',
            status: sms ? 'online' : 'offline',
            detail: sms
              ? `Twilio, sending from ${ctx.env.TWILIO_FROM_NUMBER}`
              : 'No provider: messages are written to the log',
          },
          {
            key: 'payments',
            name: 'Payments',
            status: ctx.payments ? (ctx.payments.name === 'sandbox' ? 'warning' : 'online') : 'offline',
            detail: ctx.payments
              ? `Provider: ${ctx.payments.name}`
              : 'No provider: deposits and fees cannot be switched on',
          },
          {
            key: 'media',
            name: 'File storage',
            status: storage ? 'online' : 'offline',
            detail: storage ? `Storage: ${storage.kind}` : 'Uploads are switched off',
          },
        ],
        auctionsPaused: paused,
        maintenanceMode: config?.maintenanceMode ?? false,
        checkedAt: new Date().toISOString(),
      };
    });

    /* ---------- accounts ---------- */

    app.get('/users', async () => {
      const [rows, [total]] = await Promise.all([
        db.select().from(users).where(isNull(users.deletedAt)).orderBy(desc(users.createdAt)).limit(ADMIN_LIST_LIMIT),
        db.select({ n: count() }).from(users).where(isNull(users.deletedAt)),
      ]);
      return { items: rows.map(presentUser), total: total!.n };
    });

    app.put('/users/:id', limit(60), async (request) => {
      const actor = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const body = parse(userBody, request.body);
      return db.transaction(async (tx) => {
        const target = await loadUser(tx, id);
        // Checked before anything is changed: a request carrying both a new role and a
        // new status must not lower the role first and then pass the check.
        const moderates = (body.status && body.status !== target.status) || (body.role && body.role !== target.role);
        if (moderates) assertModeratable(actor, target);
        // The name and the phone are how an account is recognised and signs in: another
        // administrator's are not this one's to change, and one's own phone is changed
        // from the account page, where the new number has to be confirmed.
        const phoneChange = body.phone !== undefined && body.phone !== target.phone;
        const nameChange = body.name !== undefined && body.name !== target.name;
        if ((phoneChange || nameChange) && target.role === 'admin' && actor.id !== target.id) {
          throw new AppError(403, 'FORBIDDEN', 'An administrator account cannot be edited by another administrator.');
        }
        if (phoneChange && actor.id === target.id) {
          throw new AppError(400, 'CANNOT_CHANGE_SELF', 'Change your own phone number from your account page.');
        }
        // Nobody becomes an administrator on a password alone: the second step has to
        // be on already, or whoever knows that password could set it up themselves.
        if (
          body.role === 'admin' &&
          target.role !== 'admin' &&
          request.server.adminTwoFactorRequired &&
          !target.totpEnabledAt
        ) {
          throw new AppError(
            409,
            'TWO_FACTOR_REQUIRED',
            'This account must turn on two-step sign-in before it can be made an administrator.'
          );
        }

        const change: Partial<typeof users.$inferInsert> = {};
        if (body.role) change.role = body.role;
        if (body.status && body.status !== target.status) {
          change.status = body.status;
          // A restriction always says why; lifting one clears the reason.
          change.statusReason = body.status === 'ACTIVE' ? null : body.statusReason || 'Set by an administrator';
        } else if (body.statusReason !== undefined) {
          change.statusReason = body.statusReason || null;
        }
        if (body.name) change.name = body.name;
        if (phoneChange) {
          // A number typed by an administrator was never confirmed by its owner. The
          // owner confirms it with a code the next time they sign in.
          change.phone = body.phone;
          change.isPhoneVerified = false;
        }

        let updated = target;
        if (Object.keys(change).length > 0) {
          try {
            [updated] = (await tx.update(users).set(change).where(eq(users.id, id)).returning()) as [User];
          } catch (error) {
            if (isUniqueViolation(error, 'users_phone_key')) {
              throw new AppError(409, 'PHONE_IN_USE', 'Phone number is already in use');
            }
            throw error;
          }
        }
        // A banned account is signed out everywhere, not just refused from now on.
        if (change.status === 'BANNED') await revokeAllSessions(tx, id);
        if (phoneChange) {
          // The pending code is what "send me the code again" works from. With the
          // number unconfirmed the open sessions end: the owner signs in and confirms.
          await issueCode(tx, { userId: id, purpose: 'phone_verify', target: body.phone, secret: ctx.env.AUTH_SECRET });
          await revokeAllSessions(tx, id);
        }
        await recordAdminAction(tx, request, {
          action: 'update_user',
          targetType: 'User',
          targetId: id,
          metadata: {
            ...(change.role ? { role: change.role, roleBefore: target.role } : {}),
            ...(change.status ? { status: change.status, statusBefore: target.status } : {}),
            ...(change.phone !== undefined ? { phoneChanged: true } : {}),
            ...(change.name ? { nameChanged: true } : {}),
          },
        });
        return presentUser(updated);
      });
    });

    app.delete('/users/:id', limit(30), async (request) => {
      const actor = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const picture = await db.transaction(async (tx) => {
        const target = await loadUser(tx, id);
        assertModeratable(actor, target);
        const open = await openBusiness(tx, id);
        if (open.length > 0) {
          throw new AppError(409, 'USER_HAS_OPEN_BUSINESS', `This account still has ${open.join(', ')}.`, { open });
        }
        // Bids, sales and fees refer to the account, so the row stays; what says who
        // the person is goes, and so does every way of signing in.
        await tx
          .update(users)
          .set({
            name: 'Deleted user',
            email: `deleted-${id}@deleted.invalid`,
            phone: null,
            passwordHash: null,
            isEmailVerified: false,
            isPhoneVerified: false,
            profilePictureKey: null,
            tokenVersion: target.tokenVersion + 1,
            deletedAt: new Date(),
          })
          .where(eq(users.id, id));
        await revokeAllSessions(tx, id);
        await tx.delete(verificationCodes).where(eq(verificationCodes.userId, id));
        await tx.delete(watchlistItems).where(eq(watchlistItems.userId, id));
        await tx.delete(proxyBids).where(eq(proxyBids.userId, id));
        await tx
          .update(paymentMethods)
          .set({ removedAt: new Date(), isDefault: false })
          .where(and(eq(paymentMethods.userId, id), isNull(paymentMethods.removedAt)));
        await recordAdminAction(tx, request, { action: 'delete_user', targetType: 'User', targetId: id });
        return target.profilePictureKey;
      });
      if (picture) {
        const rows = await db
          .select({ id: uploads.id, key: uploads.key })
          .from(uploads)
          .where(eq(uploads.key, picture));
        await deleteUploads(ctx.uploads, rows);
      }
      return { ok: true };
    });

    /* ---------- auctions ---------- */

    app.get('/auctions', async () => {
      const [rows, [total]] = await Promise.all([
        db
          .select({ auction: auctions, car: cars, category: categories })
          .from(auctions)
          .innerJoin(cars, eq(cars.id, auctions.carId))
          .leftJoin(categories, eq(categories.id, cars.categoryId))
          .orderBy(desc(auctions.createdAt))
          .limit(ADMIN_LIST_LIMIT),
        db.select({ n: count() }).from(auctions),
      ]);
      return {
        items: rows.map(({ auction, car, category }) => ({
          _id: auction.id,
          id: auction.id,
          carId: {
            _id: car.id,
            id: car.id,
            make: car.make,
            model: car.model,
            year: car.year,
            plateNumber: car.plateNumber,
            createdBy: car.createdBy,
            categoryId: category ? { _id: category.id, name: category.name, slug: category.slug } : null,
          },
          status: auction.status,
          isSuspended: auction.isSuspended,
          suspensionReason: auction.suspensionReason,
          startPrice: agorotToShekels(auction.startPriceAgorot),
          currentPrice: auction.currentPriceAgorot === null ? null : agorotToShekels(auction.currentPriceAgorot),
          bidsCount: auction.bidsCount,
          sellerUserId: auction.sellerUserId,
          winnerUserId: auction.winnerUserId,
          featured: auction.featuredAt !== null,
          startsAt: auction.startsAt,
          endsAt: auction.endsAt,
          createdAt: auction.createdAt,
        })),
        total: total!.n,
      };
    });

    app.post('/auctions/:id/suspend', limit(60), async (request) => {
      const { id } = parse(idParams, request.params);
      const body = parse(suspendBody, request.body);
      const now = new Date();
      return db.transaction(async (tx) => {
        const auction = await lockAuction(tx, id);
        if (!auction) throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
        if (finalStatuses.includes(auction.status)) {
          throw new AppError(400, 'AUCTION_NOT_AVAILABLE', `This auction is already over (${auction.status}).`);
        }
        if (auction.isSuspended === body.isSuspended) {
          return {
            ok: true,
            _id: auction.id,
            id: auction.id,
            status: auction.status,
            isSuspended: auction.isSuspended,
            endsAt: auction.endsAt,
          };
        }

        let change: Partial<typeof auctions.$inferInsert>;
        if (body.isSuspended) {
          change = { isSuspended: true, status: 'paused', suspensionReason: body.reason || null };
        } else {
          // Suspending was the last thing written to the row, so that is when it stopped.
          const lostMs = Math.max(0, now.getTime() - auction.updatedAt.getTime());
          const wasRunning = auction.startsAt <= auction.updatedAt;
          const endsAt = wasRunning ? new Date(auction.endsAt.getTime() + lostMs) : auction.endsAt;
          change = {
            isSuspended: false,
            suspensionReason: null,
            status: auction.startsAt > now ? 'upcoming' : 'live',
            endsAt,
          };
        }
        const [updated] = await tx.update(auctions).set(change).where(eq(auctions.id, id)).returning();
        await tx
          .insert(outbox)
          .values(
            body.isSuspended
              ? { topic: 'auction.paused', payload: { auctionId: id } }
              : updated!.status === 'live'
                ? { topic: 'auction.live', payload: { auctionId: id, endsAt: updated!.endsAt.toISOString() } }
                : { topic: 'auction.created', payload: { auctionId: id, status: updated!.status } }
          );
        await recordAdminAction(tx, request, {
          action: body.isSuspended ? 'suspend_auction' : 'resume_auction',
          targetType: 'Auction',
          targetId: id,
          metadata: { reason: body.reason ?? null },
        });
        return {
          ok: true,
          _id: updated!.id,
          id: updated!.id,
          status: updated!.status,
          isSuspended: updated!.isSuspended,
          endsAt: updated!.endsAt,
        };
      });
    });

    for (const [path, paused] of [
      ['/auctions/pause-all', true],
      ['/auctions/resume-all', false],
    ] as const) {
      app.post(path, limit(30), async (request) => {
        const actor = requireRole(request, 'admin');
        const result = await db.transaction(async (tx) => {
          const outcome = await setMarketplacePaused(tx, paused, actor.id);
          if (outcome.changed) {
            await recordAdminAction(tx, request, {
              action: paused ? 'pause_all_auctions' : 'resume_all_auctions',
              targetType: 'SystemConfig',
              targetId: '1',
              metadata: paused ? {} : { auctionsExtended: outcome.extended },
            });
          }
          return outcome;
        });
        return { ok: true, auctionsPaused: paused, extended: result.extended };
      });
    }

    /* ---------- logs ---------- */

    app.get('/logs/audit', async () => {
      const [rows, [total]] = await Promise.all([
        db
          .select({
            log: adminAuditLog,
            actor: { id: users.id, name: users.name, email: users.email, role: users.role },
          })
          .from(adminAuditLog)
          .leftJoin(users, eq(users.id, adminAuditLog.actorId))
          .orderBy(desc(adminAuditLog.id))
          .limit(ADMIN_LIST_LIMIT),
        db.select({ n: count() }).from(adminAuditLog),
      ]);
      return {
        items: rows.map(({ log, actor }) => ({
          _id: String(log.id),
          id: log.id,
          action: log.action,
          actorId: actor ? { _id: actor.id, ...actor } : null,
          targetType: log.targetType,
          targetId: log.targetId,
          metadata: log.metadata,
          ip: log.ip,
          createdAt: log.createdAt,
        })),
        total: total!.n,
      };
    });

    app.get('/logs/api', async () => {
      const [rows, [total]] = await Promise.all([
        db.select().from(apiLogs).orderBy(desc(apiLogs.id)).limit(ADMIN_LIST_LIMIT),
        db.select({ n: count() }).from(apiLogs),
      ]);
      return { items: rows.map((row) => ({ _id: String(row.id), ...row })), total: total!.n };
    });

    /* ---------- switches and settings ---------- */

    const presentConfig = (config: typeof systemConfig.$inferSelect) => ({
      _id: String(config.id),
      auctionsPaused: config.auctionsPaused,
      maintenanceMode: config.maintenanceMode,
      settings: config.settings,
      updatedBy: config.updatedBy,
      updatedAt: config.updatedAt,
    });

    app.get('/config', async () => {
      const [config] = await db.select().from(systemConfig);
      return presentConfig(config!);
    });

    app.put('/config', limit(30), async (request) => {
      const actor = requireRole(request, 'admin');
      const body = parse(configBody, request.body);
      return db.transaction(async (tx) => {
        if (body.auctionsPaused !== undefined) await setMarketplacePaused(tx, body.auctionsPaused, actor.id);
        const [config] = await tx.select().from(systemConfig).where(eq(systemConfig.id, 1)).for('update');
        const settings = { ...config!.settings };
        for (const [key, value] of Object.entries(body.settings ?? {})) {
          // The page sends back everything it was given; these it may not change.
          if (!PROTECTED_SETTINGS.includes(key)) settings[key] = value;
        }
        const [updated] = await tx
          .update(systemConfig)
          .set({
            ...(body.maintenanceMode === undefined ? {} : { maintenanceMode: body.maintenanceMode }),
            settings,
            updatedBy: actor.id,
          })
          .where(eq(systemConfig.id, 1))
          .returning();
        await recordAdminAction(tx, request, {
          action: 'update_system_config',
          targetType: 'SystemConfig',
          targetId: '1',
          metadata: {
            auctionsPaused: body.auctionsPaused,
            maintenanceMode: body.maintenanceMode,
            settingsKeys: Object.keys(body.settings ?? {}).filter((key) => !PROTECTED_SETTINGS.includes(key)),
          },
        });
        return presentConfig(updated!);
      });
    });
  };
}
