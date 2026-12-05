/**
 * Backfill script for the auction seller field.
 *
 * The `sellerUserId` field was added after the first auctions were created, so legacy
 * rows carry no seller. Bidding now fails closed on such auctions (409), which is safe
 * but blocks them entirely. This script resolves the seller from the auction's car
 * (`car.createdBy`) and writes it back, then reports the auctions that stay unresolved
 * (car deleted, or car saved without a creator) so they can be cancelled or fixed by hand.
 *
 * Read-only by default. Pass --apply to write.
 *
 * Usage:
 *   node server/src/scripts/backfillAuctionSellers.js            # dry run, prints what would change
 *   node server/src/scripts/backfillAuctionSellers.js --apply    # writes sellerUserId
 */
import mongoose from 'mongoose';
import { connectDb } from '../config/db.js';
import Auction from '../models/Auction.js';
import Car from '../models/Car.js';

async function main() {
  const apply = process.argv.includes('--apply');
  await connectDb();

  const orphans = await Auction.find({
    $or: [{ sellerUserId: { $exists: false } }, { sellerUserId: null }],
  }).select('_id carId status endsAt');

  if (!orphans.length) {
    console.log('No auctions are missing sellerUserId. Nothing to do.');
    await mongoose.disconnect();
    return;
  }

  const resolved = [];
  const unresolved = [];

  for (const auction of orphans) {
    const car = auction.carId ? await Car.findById(auction.carId).select('createdBy make model') : null;
    if (car?.createdBy) {
      resolved.push({ auction, sellerUserId: car.createdBy, car });
    } else {
      unresolved.push({ auction, reason: car ? 'car has no createdBy' : 'car missing or deleted' });
    }
  }

  if (apply) {
    for (const { auction, sellerUserId } of resolved) {
      await Auction.updateOne({ _id: auction._id }, { $set: { sellerUserId } });
    }
  }

  console.log(`${orphans.length} auction(s) without a seller.`);
  console.log(`${resolved.length} resolvable from car.createdBy${apply ? ' — written.' : ' — run with --apply to write.'}`);

  if (unresolved.length) {
    console.log(`\n${unresolved.length} auction(s) still unresolved — bidding stays blocked on these:`);
    for (const { auction, reason } of unresolved) {
      console.log(`  ${auction._id}  status=${auction.status}  ${reason}`);
    }
    console.log('Cancel these auctions or restore the missing car before they can accept bids.');
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Seller backfill failed:', err);
  mongoose.disconnect();
  process.exit(1);
});
