import mongoose from 'mongoose';

/**
 * Bid represents a single bid placed by a user on an auction. Key fields:
 * auctionId (the auction bid on), userId (the bidder), and amount (the bid value).
 */
const bidSchema = new mongoose.Schema(
  {
    auctionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Auction', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true },
  },
  { timestamps: true }
);

bidSchema.index({ auctionId: 1, createdAt: -1 });
bidSchema.index({ auctionId: 1, amount: -1 });
bidSchema.index({ userId: 1, createdAt: -1 });

const Bid = mongoose.model('Bid', bidSchema);
export default Bid;
