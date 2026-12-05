import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UPLOAD_PURPOSES, uploads, users } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { limit, requireUser } from '../../http/security.ts';
import { parse, uuid } from '../../http/validation.ts';
import { isStorageKey } from '../../services/storage.ts';
import {
  MAX_UPLOAD_BYTES,
  deleteUploads,
  isPublicPurpose,
  isValidFileLink,
  privateFileLink,
  requireStorage,
  saveUpload,
  type UploadsContext,
} from './uploads.ts';

const uploadQuery = z.object({ purpose: z.enum(UPLOAD_PURPOSES).exclude(['avatar']).default('car_image') });
const fileParams = z.object({ id: uuid });
const fileQuery = z.object({ exp: z.coerce.number().int(), sig: z.string().min(10).max(100) });

/** A file is its bytes: what the request calls it is ignored, and so is its name. */
const BODY_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/octet-stream'];

const NOT_FOUND = () => new AppError(404, 'FILE_NOT_FOUND', 'File not found');

/** Headers for a response that is a file, not JSON. */
function sendFile(reply: FastifyReply, body: Buffer, contentType: string, cacheControl: string) {
  return (
    reply
      .header('content-type', contentType)
      .header('cache-control', cacheControl)
      // Pages on the client's origin show these in <img>; the API's default would forbid that.
      .header('cross-origin-resource-policy', 'cross-origin')
      // A PDF is offered for download rather than opened inside the API's own origin.
      .header('content-disposition', contentType === 'application/pdf' ? 'attachment' : 'inline')
      .send(body)
  );
}

/** Routes under /api: /media/... and /account/profile-picture. */
export function mediaRoutes(ctx: UploadsContext) {
  return async function routes(app: FastifyInstance): Promise<void> {
    // A visitor is turned away before a single byte of the file is taken in: megabytes
    // are not held in memory for someone who was never going to be allowed to upload.
    const signedInOnly = async (request: FastifyRequest): Promise<void> => {
      requireUser(request);
    };

    app.addContentTypeParser(BODY_TYPES, { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES }, (_request, body, done) =>
      done(null, body)
    );

    app.post(
      '/media/upload',
      { ...limit(40), bodyLimit: MAX_UPLOAD_BYTES, onRequest: signedInOnly },
      async (request, reply) => {
        const user = requireUser(request);
        const { purpose } = parse(uploadQuery, request.query);
        const upload = await saveUpload(ctx, user, purpose, request.body as Buffer);
        const link = isPublicPurpose(purpose)
          ? { url: `${ctx.baseUrl}/${upload.key}`, expiresAt: null }
          : privateFileLink(ctx, upload);
        return reply.status(201).send({
          id: upload.id,
          // What the caller sends back to attach the file. A private file is named by
          // its id; where it is kept is nobody's business.
          key: isPublicPurpose(purpose) ? upload.key : upload.id,
          url: link.url,
          expiresAt: link.expiresAt,
          contentType: upload.contentType,
        });
      }
    );

    app.get('/media/public/*', async (request, reply) => {
      const key = `public/${(request.params as { '*': string })['*']}`;
      if (!isStorageKey(key)) throw NOT_FOUND();
      const found = await requireStorage(ctx).get(key);
      if (!found) throw NOT_FOUND();
      // A key is never reused, so what is behind an address never changes.
      return sendFile(reply, found.body, found.contentType, 'public, max-age=31536000, immutable');
    });

    app.get('/media/file/:id', limit(300), async (request, reply) => {
      const { id } = parse(fileParams, request.params);
      const { exp, sig } = parse(fileQuery, request.query);
      // A wrong or expired link looks the same as a file that does not exist.
      if (!isValidFileLink(ctx, id, exp, sig)) throw NOT_FOUND();
      const [upload] = await ctx.db.select().from(uploads).where(eq(uploads.id, id));
      if (!upload || isPublicPurpose(upload.purpose)) throw NOT_FOUND();
      const found = await requireStorage(ctx).get(upload.key);
      if (!found) throw NOT_FOUND();
      return sendFile(reply, found.body, upload.contentType, 'private, no-store');
    });

    app.put(
      '/account/profile-picture',
      { ...limit(10), bodyLimit: MAX_UPLOAD_BYTES, onRequest: signedInOnly },
      async (request) => {
        const user = requireUser(request);
        const upload = await saveUpload(ctx, user, 'avatar', request.body as Buffer);
        const [previous] = user.profilePictureKey
          ? await ctx.db.select().from(uploads).where(eq(uploads.key, user.profilePictureKey))
          : [];
        await ctx.db.transaction(async (tx) => {
          await tx.update(users).set({ profilePictureKey: upload.key }).where(eq(users.id, user.id));
          await tx.update(uploads).set({ attachedAt: new Date() }).where(eq(uploads.id, upload.id));
        });
        if (previous) await deleteUploads(ctx, [previous]);
        const url = `${ctx.baseUrl}/${upload.key}`;
        return { message: 'Profile picture updated successfully', profilePicture: { url }, url };
      }
    );

    app.delete('/account/profile-picture', limit(10), async (request) => {
      const user = requireUser(request);
      if (!user.profilePictureKey) return { ok: true };
      const [previous] = await ctx.db.select().from(uploads).where(eq(uploads.key, user.profilePictureKey));
      await ctx.db.update(users).set({ profilePictureKey: null }).where(eq(users.id, user.id));
      if (previous) await deleteUploads(ctx, [previous]);
      return { ok: true };
    });
  };
}
