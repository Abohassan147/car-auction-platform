import mongoose from 'mongoose';
import { AUDIT_LOG_RETENTION_SECONDS } from '../constants/adminPolicy.js';

/**
 * AdminAuditLog captures administrative actions for accountability and review.
 * Key fields: actorId (admin who performed the action), action (what was done),
 * targetType/targetId (the affected entity), metadata (extra context), and ip.
 * Only a creation timestamp is stored (records are immutable). Entries expire
 * after AUDIT_LOG_RETENTION_DAYS so the collection cannot grow without bound.
 */
const adminAuditSchema = new mongoose.Schema(
  {
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    action: { type: String, required: true },
    targetType: { type: String },
    targetId: { type: String },
    metadata: { type: Object, default: {} },
    ip: { type: String },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

adminAuditSchema.index({ createdAt: -1 }, { expireAfterSeconds: AUDIT_LOG_RETENTION_SECONDS });

const AdminAuditLog = mongoose.model('AdminAuditLog', adminAuditSchema);
export default AdminAuditLog;
