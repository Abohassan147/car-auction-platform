import AdminAuditLog from '../models/AdminAuditLog.js';

/**
 * Records an administrative action to the audit log for traceability. Best-effort: any failure is
 * swallowed so it never blocks the primary admin flow. Writes to the AdminAuditLog collection.
 * @param {Object} entry - The audit entry.
 * @param {string} entry.actorId - Id of the admin performing the action.
 * @param {string} entry.action - The action performed.
 * @param {string} entry.targetType - Type of the entity acted upon.
 * @param {string} entry.targetId - Id of the entity acted upon.
 * @param {Object} entry.metadata - Additional context for the action.
 * @param {string} entry.ip - IP address of the actor.
 * @returns {Promise<void>} Resolves once the write is attempted.
 */
export async function recordAdminAction({ actorId, action, targetType, targetId, metadata, ip }) {
  try {
    await AdminAuditLog.create({
      actorId,
      action,
      targetType,
      targetId,
      metadata,
      ip,
    });
  } catch (_err) {
    // Best effort only; do not block primary flow
  }
}
