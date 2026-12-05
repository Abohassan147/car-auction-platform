/**
 * Development data-reset script. Wipes operational collections (auctions, bids,
 * messages, logs, cars, watchlists) and re-seeds a realistic demo dataset of
 * categories, cars, auctions, bids, and deal lifecycle states. Refuses to run in
 * production.
 *
 * Usage:
 *   node server/src/scripts/resetData.js
 */
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { connectDb } from '../config/db.js';
import Auction from '../models/Auction.js';
import Bid from '../models/Bid.js';
import Car from '../models/Car.js';
import Category from '../models/Category.js';
import Message from '../models/Message.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import ApiLog from '../models/ApiLog.js';
import User from '../models/User.js';
import SystemConfig from '../models/SystemConfig.js';

const BASE_CATEGORIES = [
  { name: 'Performance', slug: 'performance', description: 'High-output sports cars and super sedans' },
  { name: 'SUV & Overland', slug: 'suv-overland', description: '4x4 rigs, overlanders, and daily SUVs' },
  { name: 'Luxury', slug: 'luxury', description: 'Executive and premium builds' },
  { name: 'Classics', slug: 'classics', description: 'Iconic collector and heritage models' },
  { name: 'Electric', slug: 'electric', description: 'EVs and plug-in hybrids' },
];

/**
 * Returns a new Date offset from the given date by the specified number of minutes.
 * @param {Date} date - The base date.
 * @param {number} minutes - Minutes to add (may be negative).
 * @returns {Date} The shifted date.
 */
function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

/**
 * Returns a new Date offset from the given date by the specified number of hours.
 * @param {Date} date - The base date.
 * @param {number} hours - Hours to add (may be negative).
 * @returns {Date} The shifted date.
 */
function addHours(date, hours) {
  return addMinutes(date, hours * 60);
}

/**
 * Picks a user from an array by index, wrapping around the array length.
 * @param {Array} users - The users to choose from.
 * @param {number} [index=0] - The index (modulo array length) to select.
 * @returns {object|null} The selected user, or null if the array is empty.
 */
function pick(users, index = 0) {
  if (!users.length) return null;
  return users[index % users.length];
}

/**
 * Returns the users allowed to bid on an auction: everyone except its seller.
 * The bid endpoint rejects self-bidding at runtime, so seeded data that ignored
 * this rule would show states the live system can never produce.
 * @param {Array} bidders - Candidate bidders.
 * @param {object|string} sellerId - The auction's seller id.
 * @returns {Array} The bidders excluding the seller.
 */
function eligibleBidders(bidders, sellerId) {
  if (!sellerId) return bidders;
  const seller = String(sellerId);
  return bidders.filter((user) => String(user._id) !== seller);
}

/**
 * Deterministic pseudo-random generator (mulberry32). Used instead of Math.random
 * so a reset produces the same dataset every run, which keeps demos and screenshots
 * reproducible.
 * @param {number} seed - The seed value.
 * @returns {() => number} A function returning floats in [0, 1).
 */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Extra inventory layered on top of the hand-written demo cars. The curated cars
 * above each illustrate one lifecycle state; these exist purely to make the
 * listings, pagination, and category filters look populated.
 */
const EXTRA_CAR_CATALOG = [
  { make: 'Audi', model: 'RS 6 Avant', year: 2022, mileage: 24100, slug: 'performance', basePrice: 735000,
    images: ['/demo-cars/rs6-avant-1.jpg', '/demo-cars/rs6-avant-2.jpg'],
    blurb: 'First hand, full Audi Israel service history. Mythos black, carbon optics package.' },
  { make: 'Mercedes-AMG', model: 'GT', year: 2021, mileage: 18800, slug: 'performance', basePrice: 820000,
    images: ['/demo-cars/amg-gt.jpg'],
    blurb: 'Selenite grey over black nappa. Burmester audio, garage kept, no accidents.' },
  { make: 'Lamborghini', model: 'Huracan EVO', year: 2021, mileage: 9600, slug: 'performance', basePrice: 1250000,
    images: ['/demo-cars/huracan-evo.jpg'],
    blurb: 'Verde Mantis, lifting system, transparent engine cover. Serviced this year.' },
  { make: 'Hyundai', model: 'Santa Fe', year: 2023, mileage: 12400, slug: 'suv-overland', basePrice: 215000,
    images: ['/demo-cars/santa-fe.jpg'],
    blurb: 'One owner, still under importer warranty. 7 seats, panoramic roof.' },
  { make: 'Range Rover', model: 'Evoque R-Dynamic', year: 2022, mileage: 21700, slug: 'luxury', basePrice: 345000,
    images: ['/demo-cars/evoque.jpg'],
    blurb: 'Fuji white with black pack. Meridian audio, 360 cameras, kept in covered parking.' },
  { make: 'Jeep', model: 'Wrangler Rubicon', year: 2021, mileage: 38900, slug: 'suv-overland', basePrice: 339000,
    images: ['/demo-cars/wrangler.jpg'],
    blurb: 'Firecracker red, steel bumpers, never off-road. All books and both keys.' },
  { make: 'BMW', model: '330i M Sport', year: 2022, mileage: 25600, slug: 'luxury', basePrice: 265000,
    images: ['/demo-cars/bmw-330-1.jpg', '/demo-cars/bmw-330-2.jpg'],
    blurb: 'Portimao blue, cockpit professional, HUD. Full BMW service history.' },
  { make: 'Audi', model: 'A5 Sportback', year: 2021, mileage: 33500, slug: 'luxury', basePrice: 249000,
    images: ['/demo-cars/a5-sportback.jpg'],
    blurb: 'S-line exterior, matrix LED, virtual cockpit. Second hand, private owner.' },
  { make: 'Alpine', model: 'A110 1600 S', year: 1973, mileage: 84000, slug: 'classics', basePrice: 420000,
    images: ['/demo-cars/alpine-a110.jpg'],
    blurb: 'Collector-grade restoration, matching numbers. Eligible for classic plates.' },
  { make: 'Audi', model: 'TT Coupe 45 TFSI', year: 2020, mileage: 41200, slug: 'performance', basePrice: 230000,
    images: ['/demo-cars/tt-coupe.jpg'],
    blurb: 'Vegas yellow, S-line, B&O audio. Timing service done at 40k.' },
  { make: 'Mercedes-AMG', model: 'G 63', year: 2022, mileage: 15300, slug: 'luxury', basePrice: 1190000,
    images: ['/demo-cars/g63.jpg'],
    blurb: 'Night package, 22-inch AMG wheels, rear entertainment. VAT invoice available.' },
  { make: 'Audi', model: 'R8 V10 Performance', year: 2021, mileage: 12800, slug: 'performance', basePrice: 779000,
    images: ['/demo-cars/r8-v10.jpg', '/demo-cars/r8-night.jpg'],
    blurb: 'Tango red, laser lights, sport exhaust. Two keys, clean title, no track use.' },
  { make: 'Alfa Romeo', model: 'Giulia Quadrifoglio', year: 2021, mileage: 29700, slug: 'performance', basePrice: 455000,
    images: ['/demo-cars/giulia-qf.jpg'],
    blurb: 'Rosso competizione, carbon Sparco seats, Akrapovic exhaust. Fully stock engine.' },
  { make: 'Lexus', model: 'LC 500', year: 2021, mileage: 22100, slug: 'luxury', basePrice: 520000,
    images: ['/demo-cars/lc500.jpg'],
    blurb: 'Flare yellow, Mark Levinson audio. Importer maintained, pristine interior.' },
  { make: 'Mercedes-AMG', model: 'GT R', year: 2020, mileage: 16400, slug: 'performance', basePrice: 930000,
    images: ['/demo-cars/gtr-yellow.jpg'],
    blurb: 'Solarbeam yellow, track package, roll cage delete. Recent PPF wrap.' },
  { make: 'Mercedes-AMG', model: 'GT R Pro', year: 2021, mileage: 8900, slug: 'performance', basePrice: 1050000,
    images: ['/demo-cars/gtr-pro.jpg'],
    blurb: 'One of the few Pro cars in the country. Carbon aero, full service file.' },
  { make: 'Chevrolet', model: 'Corvette ZR1', year: 2019, mileage: 19800, slug: 'performance', basePrice: 655000,
    images: ['/demo-cars/zr1.jpg'],
    blurb: 'Sebring orange, ZTK track package. Imported 2020, all duties paid.' },
  { make: 'Dodge', model: 'Challenger R/T Scat Pack', year: 2020, mileage: 34600, slug: 'performance', basePrice: 295000,
    images: ['/demo-cars/challenger.jpg'],
    blurb: '392 HEMI, torred red, shaker hood. Straight-piped but original system included.' },
  { make: 'Alfa Romeo', model: '4C Coupe', year: 2017, mileage: 27500, slug: 'performance', basePrice: 310000,
    images: ['/demo-cars/alfa-4c.jpg'],
    blurb: 'Carbon monocoque lightweight. Rare in Israel, enthusiast owned.' },
  { make: 'Audi', model: 'RS 5 Coupe', year: 2020, mileage: 31900, slug: 'performance', basePrice: 410000,
    images: ['/demo-cars/rs5-coupe.jpg'],
    blurb: 'Mythos black, RS sport exhaust, dynamic package. Dealer maintained.' },
  { make: 'Ford', model: 'Focus ST-Line', year: 2019, mileage: 58200, slug: 'luxury', basePrice: 92000,
    images: ['/demo-cars/focus-st.jpg'],
    blurb: 'Great first car. New brakes and tyres, passed inspection this month.' },
  { make: 'Lamborghini', model: 'Huracan Spyder', year: 2022, mileage: 6400, slug: 'performance', basePrice: 1390000,
    images: ['/demo-cars/huracan-spyder-1.jpg', '/demo-cars/huracan-spyder-2.jpg'],
    blurb: 'Grigio Lynx on black, front lift, sport seats. Kept under cover year-round.' },
];

/**
 * Lifecycle status assigned to each generated auction, index-aligned with
 * EXTRA_CAR_CATALOG. Weighted toward 'live' so the home page has something to show,
 * while still covering every other state the UI renders.
 */
const EXTRA_AUCTION_STATUSES = [
  'live', 'live', 'upcoming', 'sold', 'live', 'ended',
  'live', 'upcoming', 'live', 'sold', 'live', 'cancelled',
  'live', 'upcoming', 'sold', 'live', 'ended', 'cancelled',
  'live', 'upcoming', 'sold', 'live',
];

/**
 * Deterministic Israeli-format registration number (current 8-digit XXX-XX-XXX format)
 * for demo listings, so the marketplace reads as the local market it targets.
 * @param {number} index - Stable per-car index.
 * @returns {string} A formatted plate number.
 */
function israeliPlate(index) {
  const n = String(21400000 + ((index * 393119 + 74093) % 78000000)).padStart(8, '0');
  return `${n.slice(0, 3)}-${n.slice(3, 5)}-${n.slice(5, 8)}`;
}

/**
 * Guards against destructive runs by throwing if the MongoDB URI is missing or points
 * at a non-local database without an explicit opt-in.
 * @returns {Promise<void>}
 * @throws {Error} When MONGO_URI is missing or the database is remote.
 */
async function ensureSafeEnv() {
  if (!config.mongoUri) {
    throw new Error('MONGO_URI is not configured.');
  }
  // This script wipes data: a dev shell can still point MONGO_URI at a remote
  // cluster, so destructive runs against a non-local database need an opt-in.
  const isLocal = /localhost|127\.0\.0\.1/i.test(config.mongoUri);
  if (!isLocal && process.env.ALLOW_REMOTE_RESET !== 'true') {
    throw new Error(
      'Refusing to reset data on a non-local MongoDB. Set ALLOW_REMOTE_RESET=true only if you are certain this is not a production database.'
    );
  }
}

/**
 * Ensures a baseline set of categories exists, inserting any missing BASE_CATEGORIES.
 * @returns {Promise<Array>} The full list of category documents.
 */
async function ensureCategories() {
  let categories = await Category.find();
  if (categories.length < 3) {
    const existingSlugs = new Set(categories.map((c) => c.slug));
    const missing = BASE_CATEGORIES.filter((c) => !existingSlugs.has(c.slug));
    if (missing.length) {
      const created = await Category.insertMany(missing);
      categories = [...categories, ...created];
      console.log(`Created ${created.length} categories`);
    }
  }
  return categories;
}

/**
 * Cleanup phase: removes all operational data (auctions, bids, messages, audit/API
 * logs, cars) and clears every user's watchlist.
 * @returns {Promise<void>}
 */
async function cleanupPhase() {
  console.log('--- Cleanup phase: removing operational data ---');
  const results = {};
  results.auctions = await Auction.deleteMany({});
  results.bids = await Bid.deleteMany({});
  results.messages = await Message.deleteMany({});
  results.auditLogs = await AdminAuditLog.deleteMany({});
  results.apiLogs = await ApiLog.deleteMany({});
  results.cars = await Car.deleteMany({});
  await User.updateMany({}, { $set: { watchlist: [] } });
  console.log('Removed collections:', {
    auctions: results.auctions.deletedCount,
    bids: results.bids.deletedCount,
    messages: results.messages.deletedCount,
    adminAuditLogs: results.auditLogs.deletedCount,
    apiLogs: results.apiLogs.deletedCount,
    cars: results.cars.deletedCount,
    watchlistsReset: true,
  });
}

/**
 * Generates the bulk inventory: one car and one auction per EXTRA_CAR_CATALOG entry,
 * plus bids for the states that should have them. Deliberately mirrors the runtime
 * rules — 'ended' means nobody bid, 'sold' always has a winner, and no seller ever
 * bids on their own auction — so the seeded database only contains states the live
 * system could actually reach.
 * @param {{ now: Date, users: Array, bidders: Array, categoryBySlug: Map, categoryFallback: object }} ctx
 * @returns {Promise<{ cars: number, auctions: number, bids: number }>} Counts of what was created.
 */
async function seedExtraInventory({ now, users, bidders, categoryBySlug, categoryFallback }) {
  if (!users.length) return { cars: 0, auctions: 0, bids: 0 };

  const random = makeRandom(20260910);
  const between = (min, max) => min + Math.floor(random() * (max - min + 1));

  const cars = await Car.insertMany(
    EXTRA_CAR_CATALOG.map((entry, index) => ({
      make: entry.make,
      model: entry.model,
      year: entry.year,
      plateNumber: israeliPlate(index + 40),
      mileage: entry.mileage,
      categoryId: categoryBySlug.get(entry.slug)?._id || categoryFallback?._id,
      // Sellers start at an offset so generated listings don't all pile onto the
      // same accounts the curated cars already use.
      createdBy: pick(users, index + 3)?._id,
      status: EXTRA_AUCTION_STATUSES[index] === 'sold' ? 'sold' : 'available',
      images: entry.images,
      description: `${entry.year} ${entry.make} ${entry.model}. ${entry.blurb}`,
    }))
  );

  const auctionDocs = cars.map((car, index) => {
    const status = EXTRA_AUCTION_STATUSES[index];
    const startPrice = EXTRA_CAR_CATALOG[index].basePrice;
    let startsAt;
    let endsAt;

    if (status === 'live') {
      startsAt = addMinutes(now, -between(30, 900));
      endsAt = addMinutes(now, between(20, 4320));
    } else if (status === 'upcoming') {
      startsAt = addMinutes(now, between(90, 7200));
      endsAt = addMinutes(startsAt, between(180, 2880));
    } else if (status === 'cancelled') {
      startsAt = addMinutes(now, -between(60, 7200));
      endsAt = addMinutes(startsAt, between(240, 1440));
    } else {
      // sold / ended: the whole window is in the past.
      endsAt = addMinutes(now, -between(60, 28800));
      startsAt = addMinutes(endsAt, -between(180, 1440));
    }

    return {
      carId: car._id,
      sellerUserId: car.createdBy,
      startsAt,
      endsAt,
      startPrice,
      currentPrice: startPrice,
      status,
      bidsCount: 0,
      media: [],
    };
  });

  const auctions = await Auction.insertMany(auctionDocs);

  const bidDocs = [];
  auctions.forEach((auction, index) => {
    const status = EXTRA_AUCTION_STATUSES[index];
    // 'ended' means the auction closed with no bids at all; 'upcoming' has not
    // opened yet, and cancelled auctions are pulled before attracting interest.
    const bidCount = status === 'live' ? between(0, 5) : status === 'sold' ? between(1, 6) : 0;
    if (!bidCount) return;

    const candidates = eligibleBidders(bidders, auction.sellerUserId);
    if (!candidates.length) return;

    const windowStart = auction.startsAt.getTime();
    const windowEnd = Math.min(auction.endsAt.getTime(), now.getTime());
    const span = Math.max(windowEnd - windowStart, 60 * 1000);

    let amount = auction.startPrice;
    for (let step = 0; step < bidCount; step += 1) {
      amount = Math.round((amount * (1 + between(2, 6) / 100)) / 100) * 100;
      const placedAt = new Date(windowStart + Math.round((span * (step + 1)) / (bidCount + 1)));
      bidDocs.push({
        auctionId: auction._id,
        userId: pick(candidates, index + step)._id,
        amount,
        createdAt: placedAt,
        updatedAt: placedAt,
      });
    }
  });

  const bids = bidDocs.length ? await Bid.insertMany(bidDocs, { ordered: true }) : [];

  const statsByAuction = new Map();
  bids.forEach((bid) => {
    const key = bid.auctionId.toString();
    const entry = statsByAuction.get(key) || { count: 0, topBid: null };
    entry.count += 1;
    if (!entry.topBid || bid.amount > entry.topBid.amount) entry.topBid = bid;
    statsByAuction.set(key, entry);
  });

  for (const auction of auctions) {
    const stats = statsByAuction.get(auction._id.toString());
    if (!stats) continue;
    auction.bidsCount = stats.count;
    auction.currentPrice = stats.topBid.amount;
    if (auction.status === 'sold') {
      auction.winnerBidId = stats.topBid._id;
      auction.winnerUserId = stats.topBid.userId;
      // Spread sold auctions across the deal states the UI renders.
      const dealStates = ['pending', 'completed', 'failed'];
      const dealStatus = dealStates[stats.count % dealStates.length];
      auction.dealStatus = dealStatus;
    }
    await auction.save();
  }

  return { cars: cars.length, auctions: auctions.length, bids: bids.length };
}

/**
 * Seed phase: creates demo cars, auctions across all lifecycle states, bids, computed
 * bid stats/winners, deal lifecycle examples, sample watchlists, and the generated
 * bulk inventory.
 * @returns {Promise<void>}
 * @throws {Error} When no users exist to associate the seeded data with.
 */
async function seedPhase() {
  console.log('--- Seed phase: creating auction-ready data ---');
  const users = await User.find().sort({ createdAt: 1 });
  if (!users.length) throw new Error('No users found. Cannot seed auctions without users.');

  await SystemConfig.loadSingleton();
  const categories = await ensureCategories();
  const categoryBySlug = new Map(categories.map((c) => [c.slug, c]));
  const categoryFallback = categories[0];

  const sellerA = pick(users, 0);
  const sellerB = pick(users, 1) || sellerA;
  const sellerC = pick(users, 2) || sellerB;
  // Everyone with the plain 'user' role can bid; the per-auction seller is filtered
  // out later by eligibleBidders. Admin accounts are left out so demo bid histories
  // read as ordinary buyers.
  const bidders = users.filter((user) => user.role !== 'admin');

  const now = new Date();
  const cars = await Car.insertMany([
    {
      make: 'Tesla',
      model: 'Model S Plaid',
      year: 2023,
      plateNumber: '743-52-861',
      mileage: 8200,
      categoryId: categoryBySlug.get('electric')?._id || categoryFallback?._id,
      createdBy: sellerA?._id,
      status: 'available',
      images: ['/demo-cars/tesla-plaid.jpg'],
      description: 'Tri-motor Plaid with carbon package and Track Mode.',
    },
    {
      make: 'Porsche',
      model: '911 GT3',
      year: 2022,
      plateNumber: '318-70-254',
      mileage: 6100,
      categoryId: categoryBySlug.get('performance')?._id || categoryFallback?._id,
      createdBy: sellerB?._id,
      status: 'available',
      images: ['/demo-cars/porsche-911-gt3.jpg'],
      description: 'Paint-to-sample GT3 with Clubsport package and PCCB.',
    },
    {
      make: 'Land Rover',
      model: 'Defender 110 XS',
      year: 2021,
      plateNumber: '529-14-307',
      mileage: 24150,
      categoryId: categoryBySlug.get('suv-overland')?._id || categoryFallback?._id,
      createdBy: sellerB?._id,
      status: 'sold',
      images: ['/demo-cars/defender-110.jpg'],
      description: 'Adventure-spec build with factory lockers and expedition rack.',
    },
    {
      make: 'Lexus',
      model: 'LX 600 F Sport',
      year: 2023,
      plateNumber: '861-93-542',
      mileage: 5400,
      categoryId: categoryBySlug.get('luxury')?._id || categoryFallback?._id,
      createdBy: sellerC?._id,
      status: 'available',
      images: ['/demo-cars/lx600.jpg'],
      description: 'One-owner luxury SUV with full service history.',
    },
    {
      make: 'BMW',
      model: 'M2 Competition',
      year: 2024,
      plateNumber: '214-86-179',
      mileage: 1800,
      categoryId: categoryBySlug.get('performance')?._id || categoryFallback?._id,
      createdBy: sellerA?._id,
      status: 'available',
      images: ['/demo-cars/m2-night.jpg'],
      description: '6MT, carbon roof, and factory shadowline package.',
    },
    {
      make: 'Ford',
      model: 'Mustang Mach 1',
      year: 2021,
      plateNumber: '697-25-438',
      mileage: 15800,
      categoryId: categoryBySlug.get('classics')?._id || categoryFallback?._id,
      createdBy: sellerC?._id,
      status: 'sold',
      images: ['/demo-cars/mustang-mach1.jpg'],
      description: 'Track Handling Pack, Recaros, and recent track inspection.',
    },
  ]);

  const auctions = await Auction.insertMany([
    {
      carId: cars[0]._id,
      sellerUserId: sellerA?._id,
      startsAt: addMinutes(now, -90),
      endsAt: addMinutes(now, 135),
      startPrice: 95000,
      currentPrice: 95000,
      status: 'live',
      bidsCount: 0,
      media: [],
    },
    {
      carId: cars[1]._id,
      sellerUserId: sellerB?._id,
      startsAt: addHours(now, -2),
      endsAt: addMinutes(now, 12),
      startPrice: 175000,
      currentPrice: 175000,
      status: 'live',
      bidsCount: 0,
      media: [],
    },
    {
      carId: cars[2]._id,
      sellerUserId: sellerB?._id,
      startsAt: addHours(now, -54),
      endsAt: addHours(now, -50),
      startPrice: 75000,
      currentPrice: 75000,
      status: 'sold',
      bidsCount: 0,
      media: [],
    },
    {
      carId: cars[3]._id,
      sellerUserId: sellerC?._id,
      startsAt: addHours(now, 6),
      endsAt: addHours(now, 9),
      startPrice: 110000,
      currentPrice: 110000,
      status: 'upcoming',
      bidsCount: 0,
      media: [],
    },
    {
      carId: cars[4]._id,
      sellerUserId: sellerA?._id,
      startsAt: addHours(now, 22),
      endsAt: addHours(now, 27),
      startPrice: 72000,
      currentPrice: 72000,
      status: 'upcoming',
      bidsCount: 0,
      media: [],
    },
    {
      carId: cars[5]._id,
      sellerUserId: sellerC?._id,
      startsAt: addHours(now, -74),
      endsAt: addHours(now, -70),
      startPrice: 48000,
      currentPrice: 48000,
      status: 'ended',
      bidsCount: 0,
      media: [],
    },
  ]);

  const bidPlans = [
    { auctionIndex: 0, userIndex: 1, amount: 98000, createdAt: addMinutes(now, -60) },
    { auctionIndex: 0, userIndex: 2, amount: 100500, createdAt: addMinutes(now, -40) },
    { auctionIndex: 0, userIndex: 0, amount: 102000, createdAt: addMinutes(now, -15) },
    { auctionIndex: 1, userIndex: 2, amount: 180000, createdAt: addMinutes(now, -75) },
    { auctionIndex: 1, userIndex: 1, amount: 182000, createdAt: addMinutes(now, -50) },
    { auctionIndex: 1, userIndex: 0, amount: 185000, createdAt: addMinutes(now, -22) },
    { auctionIndex: 1, userIndex: 2, amount: 189500, createdAt: addMinutes(now, -7) },
    { auctionIndex: 2, userIndex: 0, amount: 76000, createdAt: addHours(now, -53) },
    { auctionIndex: 2, userIndex: 1, amount: 79200, createdAt: addHours(now, -52.5) },
    { auctionIndex: 5, userIndex: 1, amount: 52000, createdAt: addHours(now, -73) },
    { auctionIndex: 5, userIndex: 2, amount: 54800, createdAt: addHours(now, -72.5) },
    { auctionIndex: 5, userIndex: 0, amount: 56000, createdAt: addHours(now, -71.8) },
  ].filter((plan) => bidders.length);

  const bidDocs = await Bid.insertMany(
    bidPlans.map((plan) => {
      const auction = auctions[plan.auctionIndex];
      // A seller cannot bid on their own auction, so pick from the eligible subset
      // rather than the full bidder pool.
      const candidates = eligibleBidders(bidders, auction.sellerUserId);
      return {
        auctionId: auction._id,
        userId: pick(candidates.length ? candidates : bidders, plan.userIndex)?._id,
        amount: plan.amount,
        createdAt: plan.createdAt,
        updatedAt: plan.createdAt,
      };
    }),
    { ordered: true }
  );

  const bidsByAuction = new Map();
  bidDocs.forEach((bid, idx) => {
    const plan = bidPlans[idx];
    const auctionId = plan ? auctions[plan.auctionIndex]._id.toString() : bid.auctionId.toString();
    const entry = bidsByAuction.get(auctionId) || { count: 0, topBid: null };
    entry.count += 1;
    if (!entry.topBid || bid.amount > entry.topBid.amount) {
      entry.topBid = bid;
    }
    bidsByAuction.set(auctionId, entry);
  });

  let watchlistsUpdated = 0;
  for (const auction of auctions) {
    const stats = bidsByAuction.get(auction._id.toString());
    if (stats) {
      auction.bidsCount = stats.count;
      auction.currentPrice = stats.topBid.amount;
      if ((auction.status === 'ended' || auction.status === 'sold') && stats.topBid) {
        auction.winnerBidId = stats.topBid._id;
        auction.winnerUserId = stats.topBid.userId;
      }
    } else {
      auction.currentPrice = auction.startPrice;
      auction.bidsCount = 0;
    }
    await auction.save();
  }

  // Enrich deal lifecycle for demo data:
  // - One sold auction with fully completed deal (both sides confirmed)
  // - One sold auction where deal is still pending confirmation
  // - One sold auction whose deal failed after the hammer fell
  //
  // 'sold' is the only status these can carry: finalizeAuctionFromBids reserves
  // 'ended' for auctions that closed with no bids, and refreshAuctionLifecycle
  // rewrites any 'ended' auction that has a winner back to 'sold' on first read.
  // Seeding the other combination would produce a state that silently changes
  // the moment someone opens the page.
  if (auctions[2]) {
    auctions[2].dealStatus = 'completed';
    await auctions[2].save();
  }

  if (auctions[0]) {
    const topBid = bidsByAuction.get(auctions[0]._id.toString())?.topBid;
    auctions[0].status = 'sold';
    auctions[0].endsAt = addMinutes(now, -10);
    // The stats pass above only assigns a winner to auctions that were already
    // closed, so an auction promoted to 'sold' here has to claim its own.
    if (topBid) {
      auctions[0].winnerBidId = topBid._id;
      auctions[0].winnerUserId = topBid.userId;
      auctions[0].currentPrice = topBid.amount;
    }
    auctions[0].dealStatus = 'pending';
    await auctions[0].save();
  }

  if (auctions[5]) {
    auctions[5].status = 'sold';
    auctions[5].dealStatus = 'failed';
    await auctions[5].save();
  }

  // Bulk inventory on top of the curated set, so listings and filters look populated.
  const extra = await seedExtraInventory({ now, users, bidders, categoryBySlug, categoryFallback });

  const sampleWatchlistIds = [auctions[0], auctions[1], auctions[3]].filter(Boolean).map((a) => a._id);
  if (sampleWatchlistIds.length) {
    const res = await User.updateMany({}, { $addToSet: { watchlist: { $each: sampleWatchlistIds } } });
    watchlistsUpdated = res.modifiedCount || res.matchedCount || 0;
  }

  console.log('Seeded:', {
    categories: categories.length,
    cars: cars.length + extra.cars,
    auctions: auctions.length + extra.auctions,
    bids: bidDocs.length + extra.bids,
    bidders: bidders.length,
    watchlistsUpdated,
  });
}

/**
 * Entry point: validates the environment, connects to the database, runs the cleanup
 * and seed phases, then disconnects.
 * @returns {Promise<void>}
 */
async function main() {
  await ensureSafeEnv();
  await connectDb();
  await cleanupPhase();
  await seedPhase();
  console.log('Reset completed successfully.');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Reset failed:', err);
  mongoose.disconnect();
  process.exit(1);
});
