import mongoose from 'mongoose';
import { API_LOG_RETENTION_SECONDS } from '../constants/adminPolicy.js';

/**
 * ApiLog records outbound calls to external services for monitoring and debugging.
 * Key fields: service (which integration was called), request (request payload/details),
 * status ('success' or 'error'), responseCode, errorMessage, and metadata. Only a
 * creation timestamp is stored. Entries expire after API_LOG_RETENTION_DAYS.
 */
const apiLogSchema = new mongoose.Schema(
  {
    service: { type: String, required: true },
    request: { type: Object, default: {} },
    status: { type: String, enum: ['success', 'error'], default: 'success' },
    responseCode: { type: Number },
    errorMessage: { type: String },
    metadata: { type: Object, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

apiLogSchema.index({ createdAt: -1 }, { expireAfterSeconds: API_LOG_RETENTION_SECONDS });

const ApiLog = mongoose.model('ApiLog', apiLogSchema);
export default ApiLog;
