import mongoose from 'mongoose';
import { TICKET_ACTIVE_STATUSES, TICKET_STATUSES, TICKET_TYPES } from '../constants/enums.js';

/**
 * ServiceTicket represents a support or complaint ticket raised by a user. Key fields:
 * userId (reporter), related auctionId/carId and optional targetUserId, reason and type
 * (e.g. fraud, incorrect details, request to stop an auction), workflow status, the
 * resolution note and resolver, plus denormalized last-message tracking that the admin
 * ticket list reads instead of aggregating every thread.
 * `attachments` holds CDN object keys (never signed URLs, which expire); the API signs
 * them on every read.
 */
const serviceTicketSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    auctionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Auction' },
    carId: { type: mongoose.Schema.Types.ObjectId, ref: 'Car' },
    reason: { type: String, required: true, trim: true },
    attachments: { type: [String], default: [] },
    type: {
      type: String,
      enum: TICKET_TYPES,
      required: true,
    },
    targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    status: {
      type: String,
      enum: TICKET_STATUSES,
      default: 'open',
    },
    resolutionNote: { type: String },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    lastMessageAt: { type: Date },
    lastMessageBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    lastMessageSnippet: { type: String },
    lastMessageInternal: { type: Boolean, default: false },
  },
  { timestamps: true }
);

serviceTicketSchema.index(
  { userId: 1, auctionId: 1, type: 1, status: 1 },
  { partialFilterExpression: { status: { $in: TICKET_ACTIVE_STATUSES } }, unique: true }
);
serviceTicketSchema.index({ lastMessageAt: -1, updatedAt: -1 });
serviceTicketSchema.index({ userId: 1, status: 1 }); // For user ticket queries

const ServiceTicket = mongoose.model('ServiceTicket', serviceTicketSchema);
export default ServiceTicket;
