import mongoose from 'mongoose';

/**
 * TicketMessage represents a single message within a ServiceTicket conversation thread.
 * Key fields: ticketId (parent ticket), senderId, body, and internal (true for
 * staff-only notes not shown to the user).
 */
const ticketMessageSchema = new mongoose.Schema(
  {
    ticketId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceTicket', required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, trim: true },
    internal: { type: Boolean, default: false },
  },
  { timestamps: true }
);

ticketMessageSchema.index({ ticketId: 1, createdAt: 1 });
ticketMessageSchema.index({ ticketId: 1, internal: 1, createdAt: 1 });

const TicketMessage = mongoose.model('TicketMessage', ticketMessageSchema);
export default TicketMessage;
