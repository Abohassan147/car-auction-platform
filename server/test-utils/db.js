/**
 * Shared plumbing for the database-backed tests: an isolated MongoDB (in-memory by
 * default, or the server named by MONGO_TEST_URI), fixtures for the documents the
 * auction flows need, and a way to call an Express handler without Express.
 *
 * Lives outside test/ so `node --test` does not treat it as a test file.
 */
import mongoose from 'mongoose';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const Auction = (await import('../src/models/Auction.js')).default;
const Bid = (await import('../src/models/Bid.js')).default;
const Car = (await import('../src/models/Car.js')).default;
const Category = (await import('../src/models/Category.js')).default;
const User = (await import('../src/models/User.js')).default;

/**
 * Connects mongoose to a throwaway database. MONGO_TEST_URI (any reachable server)
 * skips the in-memory binary; everything is dropped again on stop().
 * @returns {Promise<{stop: () => Promise<void>, reset: () => Promise<void>}>}
 */
export async function startTestDb() {
  let mongod = null;
  if (process.env.MONGO_TEST_URI) {
    await mongoose.connect(process.env.MONGO_TEST_URI);
  } else {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('car_auction_test'));
  }
  return {
    reset: async () => {
      await mongoose.connection.db.dropDatabase();
    },
    stop: async () => {
      await mongoose.connection.db.dropDatabase();
      await mongoose.disconnect();
      if (mongod) await mongod.stop();
    },
  };
}

/**
 * Runs an Express handler with a fake request and captures what it answered or threw.
 * Controllers throw http-errors for failures (express-async-errors forwards them in
 * the app), so a thrown error is reported as its status and message.
 * @param {Function} handler - (req, res) => Promise
 * @param {object} req - Partial request: body, user, params, query, ip.
 * @returns {Promise<{status: number, body: *}>}
 */
export async function call(handler, req) {
  const res = {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  try {
    await handler({ params: {}, query: {}, body: {}, ip: '127.0.0.1', ...req }, res);
    return { status: res.statusCode, body: res.body };
  } catch (err) {
    return { status: err.status || err.statusCode || 500, body: { message: err.message }, error: err };
  }
}

let seq = 0;

/** Creates a verified, active user. */
export async function makeUser(overrides = {}) {
  seq += 1;
  return User.create({
    name: `User ${seq}`,
    email: `user${seq}-${Date.now()}@example.com`,
    role: 'user',
    status: 'ACTIVE',
    isEmailVerified: true,
    isPhoneVerified: true,
    ...overrides,
  });
}

/** Creates a government-verified car owned by `owner`. */
export async function makeCar(owner, overrides = {}) {
  seq += 1;
  const category = await Category.findOne() || await Category.create({ name: 'Test', slug: `test-${Date.now()}` });
  return Car.create({
    plateNumber: `${10000000 + seq}`,
    make: 'SEAT',
    model: 'Arona',
    year: 2021,
    categoryId: category._id,
    governmentVerified: true,
    createdBy: owner._id,
    ...overrides,
  });
}

/**
 * Creates an auction for `car`. Defaults to a live auction that started an hour ago
 * and ends in an hour at a start price of 1000.
 */
export async function makeAuction(car, overrides = {}) {
  const now = Date.now();
  return Auction.create({
    carId: car._id,
    sellerUserId: car.createdBy,
    startsAt: new Date(now - 60 * 60_000),
    endsAt: new Date(now + 60 * 60_000),
    startPrice: 1000,
    currentPrice: 1000,
    status: 'live',
    ...overrides,
  });
}

/** Records a bid directly (no controller), keeping the auction's price in step. */
export async function recordBid(auction, user, amount) {
  const bid = await Bid.create({ auctionId: auction._id, userId: user._id, amount });
  await Auction.updateOne({ _id: auction._id }, { $set: { currentPrice: amount }, $inc: { bidsCount: 1 } });
  return bid;
}

export { Auction, Bid, Car, Category, User, mongoose };
