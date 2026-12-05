import type { FastifyRequest } from 'fastify';
import type { DbOrTx } from '../db/client.ts';
import { adminAuditLog } from '../db/schema.ts';

export interface AdminAction {
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Records what an administrator did. Pass the transaction of the action itself where
 * there is one, so the record and the change are saved together.
 */
export async function recordAdminAction(db: DbOrTx, request: FastifyRequest, entry: AdminAction): Promise<void> {
  await db.insert(adminAuditLog).values({
    actorId: request.auth?.user.id ?? null,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    metadata: entry.metadata ?? {},
    ip: request.ip,
  });
}
