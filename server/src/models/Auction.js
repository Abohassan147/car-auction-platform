import mongoose from 'mongoose';
import { AUCTION_STATUSES, DEAL_STATUSES } from '../constants/enums.js';

/**
 * Auction represents a single car auction and its full lifecycle. Key fields:
 * carId (the listed vehicle), startsAt/endsAt, startPrice/currentPrice, status
 * (upcoming, live, paused, ended, sold, etc.), suspension flags, bidsCount, the
 * winning bid/user and seller, anti-sniping extension tracking, the post-auction
 * deal outcome, and attached media.
 */
const auctionSchema = new mongoose.Schema(
  {
    carId: { type: mongoose.Schema.Types.ObjectId, ref: 'Car', required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    startPrice: { type: Number, required: true },
    currentPrice: { type: Number, required: true },
    status: {
      type: String,
      enum: AUCTION_STATUSES,
      default: 'upcoming',
    },
    isSuspended: { type: Boolean, default: false },
    suspensionReason: { type: String },
    bidsCount: { type: Number, default: 0 },
    winnerBidId: { type: mongoose.Schema.Types.ObjectId, ref: 'Bid' },
    winnerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    sellerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Audit trail of late-bid extensions, written by placeBid. Not shown in the UI
    // yet; kept because it is the only record of why endsAt moved.
    antiSnipingExtensions: { type: Number, default: 0 },
    antiSnipingLastTriggeredAt: { type: Date },
    // Set to 'failed' when a no-completion ticket is resolved. There is no
    // confirmation flow any more, so 'completed' is never written today.
    dealStatus: {
      type: String,
      enum: DEAL_STATUSES,
      default: 'pending',
    },
    media: [
      {
        type: { type: String, default: 'image' },
        key: { type: String },
        url: { type: String },
        expiresAt: { type: Date },
        cover: { type: Boolean, default: false },
      },
    ],
  },
  { timestamps: true }
);

// Public list filters: live/upcoming/ended by status and time.
auctionSchema.index({ status: 1, endsAt: 1 });
auctionSchema.index({ status: 1, startsAt: 1 });
// List sorts.
auctionSchema.index({ currentPrice: -1 });
auctionSchema.index({ createdAt: -1 });
// Plate reuse and "car already has an active auction" checks.
auctionSchema.index({ carId: 1, status: 1 });
// A user's purchases and sales.
auctionSchema.index({ winnerUserId: 1, endsAt: -1 });
auctionSchema.index({ sellerUserId: 1, endsAt: -1 });
auctionSchema.index({ sellerUserId: 1, status: 1 });

const Auction = mongoose.model('Auction', auctionSchema);
export default Auction;
