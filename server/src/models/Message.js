import mongoose from 'mongoose';

/**
 * Message represents a direct message between two users, typically a buyer and seller,
 * optionally tied to a specific car and/or auction. Key fields: senderId, receiverId,
 * carId, auctionId, and the message text.
 */
const messageSchema = new mongoose.Schema(
  {
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    receiverId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    carId: { type: mongoose.Schema.Types.ObjectId, ref: 'Car' },
    auctionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Auction' },
    text: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

// Every chat query filters by auctionId plus sender/receiver; nothing filters by carId.
messageSchema.index({ senderId: 1, receiverId: 1, createdAt: 1 });
messageSchema.index({ auctionId: 1, createdAt: 1 });

const Message = mongoose.model('Message', messageSchema);
export default Message;
