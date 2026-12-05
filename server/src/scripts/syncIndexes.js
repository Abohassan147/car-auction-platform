/**
 * Brings every collection's indexes in line with the schemas: creates the ones the
 * models declare (including the TTL options) and drops the ones they no longer
 * declare. Mongoose only creates missing indexes at start-up; it never changes an
 * existing index's options or removes an index a schema dropped, so after an index
 * change this script (or an equivalent migration) has to run once per database.
 *
 * Usage:
 *   node server/src/scripts/syncIndexes.js
 */
import mongoose from 'mongoose';
import { connectDb } from '../config/db.js';
import '../models/User.js';
import '../models/Auction.js';
import '../models/Car.js';
import '../models/Bid.js';
import '../models/Category.js';
import '../models/Message.js';
import '../models/ServiceTicket.js';
import '../models/TicketMessage.js';
import '../models/AdminAuditLog.js';
import '../models/ApiLog.js';
import '../models/SystemConfig.js';

async function main() {
  await connectDb();
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    const dropped = await model.syncIndexes();
    const indexes = await model.collection.indexes();
    console.log(
      `${model.collection.collectionName}: dropped [${dropped.join(', ')}]; now ${indexes
        .map((i) => i.name + (i.expireAfterSeconds !== undefined ? ` (ttl ${i.expireAfterSeconds}s)` : ''))
        .join(', ')}`
    );
  }
}

main()
  .catch((err) => {
    console.error('syncIndexes failed', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
