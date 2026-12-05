/**
 * Who a seller is. A private seller sends in an identity document; a dealer sends in
 * their trade licence and what they trade as. An administrator looks at the documents
 * and decides.
 *
 * The documents are the most sensitive thing the marketplace holds, so they are kept
 * no longer than needed: thirty days after the decision the files are deleted and only
 * the decision remains.
 */
import { and, count, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbOrTx } from '../../db/client.ts';
import {
  VERIFICATION_STATUSES,
  dealerProfiles,
  deals,
  outbox,
  systemConfig,
  uploads,
  users,
  verificationRequests,
  type User,
  type VerificationRequest,
} from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { limit, requireRole, requireUser } from '../../http/security.ts';
import { parse, personName, uuid } from '../../http/validation.ts';
import { recordAdminAction } from '../../services/audit.ts';
import type { MarketContext } from '../context.ts';
import { claimUploads, deleteUploads, presentAttachments, type UploadsContext } from '../media/uploads.ts';

export const MAX_VERIFICATION_DOCUMENTS = 4;
/** How long the documents are kept after an administrator has decided. */
export const DOCUMENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface VerificationSettings {
  /** When on, a private seller must have an approved identity document before listing a car. */
  sellerIdentityRequired: boolean;
}
export const DEFAULT_VERIFICATION_SETTINGS: VerificationSettings = { sellerIdentityRequired: false };
const settingsSchema = z.object({ sellerIdentityRequired: z.boolean() });

export async function loadVerificationSettings(db: DbOrTx): Promise<VerificationSettings> {
  const [row] = await db.select({ settings: systemConfig.settings }).from(systemConfig).where(eq(systemConfig.id, 1));
  const parsed = settingsSchema.safeParse(row?.settings?.verification);
  return parsed.success ? parsed.data : DEFAULT_VERIFICATION_SETTINGS;
}

/**
 * Refuses a listing from a private seller whose identity was not checked, when the
 * marketplace asks for that. Dealers were checked to become dealers.
 */
export async function assertMayList(db: DbOrTx, user: User): Promise<void> {
  if (user.role !== 'user' || user.identityVerifiedAt) return;
  if (!(await loadVerificationSettings(db)).sellerIdentityRequired) return;
  throw new AppError(403, 'IDENTITY_REQUIRED', 'Verify your identity before listing a car.');
}

/** What a dealer trades as, for the page of one of their auctions. Null for anyone else. */
export async function dealerBadge(db: DbOrTx, userId: string) {
  const [profile] = await db
    .select({
      id: dealerProfiles.userId,
      businessName: dealerProfiles.businessName,
      verifiedAt: dealerProfiles.verifiedAt,
    })
    .from(dealerProfiles)
    .innerJoin(users, eq(users.id, dealerProfiles.userId))
    .where(and(eq(dealerProfiles.userId, userId), eq(users.role, 'dealer')));
  return profile ?? null;
}

/**
 * What a buyer may know about a seller before bidding: whether an administrator
 * checked who they are, how many sales they completed here, and since when they have
 * an account. Nothing that identifies a private person.
 */
export async function sellerTrust(db: DbOrTx, userId: string) {
  const [[seller], [sales]] = await Promise.all([
    db
      .select({ identityVerifiedAt: users.identityVerifiedAt, createdAt: users.createdAt })
      .from(users)
      .where(eq(users.id, userId)),
    db
      .select({ n: count() })
      .from(deals)
      .where(and(eq(deals.sellerUserId, userId), eq(deals.state, 'completed'))),
  ]);
  return {
    identityVerified: Boolean(seller?.identityVerifiedAt),
    completedSales: sales?.n ?? 0,
    memberSince: seller?.createdAt ?? null,
  };
}

/** Deletes the documents of requests decided long enough ago; the decisions stay. */
export async function deleteReviewedDocuments(ctx: UploadsContext, now: Date = new Date()): Promise<number> {
  const due = await ctx.db
    .select({ id: verificationRequests.id, documents: verificationRequests.documents })
    .from(verificationRequests)
    .where(
      and(
        isNotNull(verificationRequests.reviewedAt),
        lt(verificationRequests.reviewedAt, new Date(now.getTime() - DOCUMENT_RETENTION_MS)),
        sql`jsonb_array_length(${verificationRequests.documents}) > 0`
      )
    )
    .limit(200);
  for (const request of due) {
    const files = request.documents.length
      ? await ctx.db
          .select({ id: uploads.id, key: uploads.key })
          .from(uploads)
          .where(inArray(uploads.id, request.documents))
      : [];
    await ctx.db.update(verificationRequests).set({ documents: [] }).where(eq(verificationRequests.id, request.id));
    await deleteUploads(ctx, files);
  }
  return due.length;
}

const idNumber = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[0-9A-Za-z/-]{4,}$/, 'Use digits and letters only');
const businessName = z
  .string()
  .max(200)
  .transform((value) => value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2, 'Business name is required').max(120));
const documents = z
  .array(uuid)
  .min(1, 'Attach at least one document')
  .max(MAX_VERIFICATION_DOCUMENTS, `At most ${MAX_VERIFICATION_DOCUMENTS} documents`);

const requestBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('identity'), fullName: personName, documents }),
  z.object({
    kind: z.literal('dealer'),
    businessName,
    /** The company or licensed-dealer number the business is registered under. */
    businessNumber: idNumber(20),
    /** The number on the vehicle trade licence. */
    licenceNumber: idNumber(30),
    documents,
  }),
]);
const decisionBody = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    note: z
      .string()
      .max(1000)
      .transform((value) => value.replace(/[<>]/g, '').trim())
      .default(''),
  })
  .refine((body) => body.decision === 'approved' || body.note.length >= 3, 'Say why the request is rejected');
const listQuery = z.object({ status: z.enum([...VERIFICATION_STATUSES, 'all']).default('pending') });
const idParams = z.object({ id: uuid });

/** Routes under /api: /verification and /admin/verification. */
export function verificationRoutes(ctx: MarketContext) {
  const { db } = ctx;

  const present = (request: VerificationRequest) => ({
    id: request.id,
    kind: request.kind,
    status: request.status,
    details: request.details,
    reviewNote: request.reviewNote,
    createdAt: request.createdAt,
    reviewedAt: request.reviewedAt,
  });

  async function decide(admin: User, requestId: string, decision: 'approved' | 'rejected', note: string) {
    return db.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(verificationRequests)
        .where(eq(verificationRequests.id, requestId))
        .for('update');
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found');
      if (request.status !== 'pending') {
        throw new AppError(409, 'ALREADY_DECIDED', `This request was already ${request.status}.`);
      }
      const now = new Date();
      const [decided] = await tx
        .update(verificationRequests)
        .set({ status: decision, reviewNote: note || null, reviewedBy: admin.id, reviewedAt: now })
        .where(eq(verificationRequests.id, request.id))
        .returning();

      if (decision === 'approved') {
        const [user] = await tx.select().from(users).where(eq(users.id, request.userId)).for('update');
        if (!user || user.deletedAt) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
        const dealer = request.kind === 'dealer';
        await tx
          .update(users)
          .set({
            identityVerifiedAt: user.identityVerifiedAt ?? now,
            // An administrator stays one.
            ...(dealer && user.role === 'user' ? { role: 'dealer' as const } : {}),
          })
          .where(eq(users.id, user.id));
        if (dealer) {
          const profile = {
            businessName: request.details.businessName ?? user.name,
            businessNumber: request.details.businessNumber ?? '',
            licenceNumber: request.details.licenceNumber ?? '',
            verifiedAt: now,
          };
          await tx
            .insert(dealerProfiles)
            .values({ userId: user.id, ...profile })
            .onConflictDoUpdate({ target: dealerProfiles.userId, set: profile });
        }
      }
      await tx.insert(outbox).values({
        topic: 'verification.decided',
        payload: { requestId: request.id, userId: request.userId, kind: request.kind, status: decision },
      });
      return decided!;
    });
  }

  return async function routes(app: FastifyInstance): Promise<void> {
    /* ---------- the user's side ---------- */

    app.get('/verification', async (request) => {
      const user = requireUser(request);
      const [requests, [profile], settings] = await Promise.all([
        db
          .select()
          .from(verificationRequests)
          .where(eq(verificationRequests.userId, user.id))
          .orderBy(desc(verificationRequests.createdAt))
          .limit(20),
        db.select().from(dealerProfiles).where(eq(dealerProfiles.userId, user.id)),
        loadVerificationSettings(db),
      ]);
      return {
        identityVerified: user.identityVerifiedAt !== null,
        role: user.role,
        dealer:
          profile && user.role === 'dealer'
            ? {
                businessName: profile.businessName,
                licenceNumber: profile.licenceNumber,
                verifiedAt: profile.verifiedAt,
              }
            : null,
        /** True when this user cannot list a car until their identity is approved. */
        requiredToList: settings.sellerIdentityRequired && user.role === 'user' && !user.identityVerifiedAt,
        uploadsAvailable: ctx.uploads.storage !== null,
        requests: requests.map(present),
      };
    });

    app.post('/verification', limit(5, 10), async (request, reply) => {
      const user = requireUser(request);
      if (!user.isEmailVerified || !user.isPhoneVerified) {
        throw new AppError(403, 'ACCOUNT_NOT_VERIFIED', 'Verify your email and phone number first.');
      }
      const body = parse(requestBody, request.body);
      if (body.kind === 'identity' && user.identityVerifiedAt) {
        throw new AppError(409, 'ALREADY_VERIFIED', 'Your identity is already verified.');
      }
      if (body.kind === 'dealer' && user.role !== 'user') {
        throw new AppError(409, 'ALREADY_VERIFIED', 'This account is already a dealer account.');
      }
      const { kind, documents: files, ...details } = body;
      try {
        const created = await db.transaction(async (tx) => {
          const claimed = await claimUploads(tx, user, 'verification_document', files);
          const [row] = await tx
            .insert(verificationRequests)
            .values({ userId: user.id, kind, details, documents: claimed.map((file) => file.id) })
            .returning();
          return row!;
        });
        return await reply.status(201).send(present(created));
      } catch (error) {
        if (isUniqueViolation(error, 'verification_requests_one_pending')) {
          throw new AppError(409, 'REQUEST_PENDING', 'You already have a request waiting for review.');
        }
        throw error;
      }
    });

    /* ---------- administrators ---------- */

    app.get('/admin/verification', async (request) => {
      requireRole(request, 'admin');
      const { status } = parse(listQuery, request.query);
      const filter = status === 'all' ? undefined : eq(verificationRequests.status, status);
      const [rows, [pending]] = await Promise.all([
        db
          .select({
            request: verificationRequests,
            user: {
              id: users.id,
              name: users.name,
              email: users.email,
              phone: users.phone,
              role: users.role,
              createdAt: users.createdAt,
            },
          })
          .from(verificationRequests)
          .innerJoin(users, eq(users.id, verificationRequests.userId))
          .where(filter)
          // Waiting requests oldest first: first come, first served.
          .orderBy(status === 'pending' ? verificationRequests.createdAt : desc(verificationRequests.createdAt))
          .limit(100),
        db.select({ n: count() }).from(verificationRequests).where(eq(verificationRequests.status, 'pending')),
      ]);
      const items = await Promise.all(
        rows.map(async ({ request: row, user }) => ({
          ...present(row),
          user,
          documents: await presentAttachments(ctx.uploads, row.documents),
        }))
      );
      return { items, pending: pending?.n ?? 0, settings: await loadVerificationSettings(db) };
    });

    app.post('/admin/verification/:id/decide', limit(60), async (request) => {
      const admin = requireRole(request, 'admin');
      const { id } = parse(idParams, request.params);
      const body = parse(decisionBody, request.body);
      const decided = await decide(admin, id, body.decision, body.note);
      await recordAdminAction(db, request, {
        action: `verification_${body.decision}`,
        targetType: 'User',
        targetId: decided.userId,
        metadata: { requestId: decided.id, kind: decided.kind },
      });
      return present(decided);
    });

    app.put('/admin/verification/settings', limit(30), async (request) => {
      const admin = requireRole(request, 'admin');
      const settings = parse(settingsSchema, request.body);
      if (settings.sellerIdentityRequired && !ctx.uploads.storage) {
        throw new AppError(409, 'MEDIA_UNAVAILABLE', 'File uploads are off, so nobody could send in a document.');
      }
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(systemConfig).where(eq(systemConfig.id, 1)).for('update');
        await tx
          .update(systemConfig)
          .set({ settings: { ...(row?.settings ?? {}), verification: settings }, updatedBy: admin.id })
          .where(eq(systemConfig.id, 1));
        await recordAdminAction(tx, request, {
          action: 'update_verification_settings',
          targetType: 'SystemConfig',
          targetId: '1',
          metadata: { ...settings },
        });
      });
      return settings;
    });
  };
}
