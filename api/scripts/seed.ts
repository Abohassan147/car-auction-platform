/**
 * Demo data for local development: a few accounts, cars and auctions, so the client
 * has something to show. Never run against production; it refuses to.
 *
 *   npm run db:seed              (uses DATABASE_URL)
 *
 * All demo accounts share DEMO_PASSWORD below, or SEED_PASSWORD if that is set.
 */
import { pathToFileURL } from 'node:url';
import { count, eq } from 'drizzle-orm';
import { DEFAULT_MONEY_SETTINGS, shekelsToAgorot } from '@shared';
import { connectDatabase, type Db } from '../src/db/client.ts';
import {
  auctions,
  bids,
  cars,
  categories,
  dealerProfiles,
  deals,
  depositHolds,
  messages,
  paymentMethods,
  ticketMessages,
  tickets,
  users,
} from '../src/db/schema.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { hashPassword } from '../src/modules/auth/passwords.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { saveMoneySettings } from '../src/modules/money/settings.ts';
import { recordTraces } from '../src/modules/risk/traces.ts';
import { sandboxCardToken, sandboxHoldRef } from '../src/services/payments.ts';

/** Development only. These accounts exist nowhere but on a developer's machine. */
export const DEMO_PASSWORD = 'Demo!Passw0rd';

export const DEMO_ACCOUNTS = [
  { email: 'seller@demo.test', name: 'Dana Seller', phone: '+972500000001', role: 'dealer' },
  { email: 'buyer1@demo.test', name: 'Omar Buyer', phone: '+972500000002', role: 'user' },
  { email: 'buyer2@demo.test', name: 'Noa Buyer', phone: '+972500000003', role: 'user' },
  { email: 'admin@demo.test', name: 'Site Admin', phone: '+972500000004', role: 'admin' },
  // An administrator with the daily tools only, to see what staff see.
  { email: 'staff@demo.test', name: 'Sara Staff', phone: '+972500000007', role: 'admin' },
  // A seller who bids on his own car through a second account, for the admin's risk
  // review to have something in it. See seedShillScenario below.
  { email: 'seller2@demo.test', name: 'Rami Dealer', phone: '+972500000005', role: 'dealer' },
  { email: 'friend@demo.test', name: 'Sami Friend', phone: '+972500000006', role: 'user' },
] as const;

/** The browser both of the scenario's accounts were "used" from. */
const SHARED_DEVICE = 'demo-device-rami-laptop';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface DemoListing {
  plate: string;
  make: string;
  model: string;
  year: number;
  category: string;
  image: string;
  mileage: number;
  startPrice: number;
  /** Minutes from now; negative means already started. */
  startsIn: number;
  endsIn: number;
  reservePrice?: number;
  buyNowPrice?: number;
}

const LISTINGS: DemoListing[] = [
  {
    plate: '10000001',
    make: 'Audi',
    model: 'A5 Sportback',
    year: 2021,
    category: 'sedan',
    image: 'a5-sportback.jpg',
    mileage: 48_000,
    startPrice: 95_000,
    startsIn: -60,
    endsIn: 8,
  },
  {
    plate: '10000002',
    make: 'BMW',
    model: '330i',
    year: 2020,
    category: 'sedan',
    image: 'bmw-330-1.jpg',
    mileage: 72_000,
    startPrice: 88_000,
    startsIn: -120,
    endsIn: 3 * 60,
    reservePrice: 105_000,
    buyNowPrice: 135_000,
  },
  {
    plate: '10000003',
    make: 'Land Rover',
    model: 'Defender 110',
    year: 2022,
    category: 'suv',
    image: 'defender-110.jpg',
    mileage: 31_000,
    startPrice: 240_000,
    startsIn: -30,
    endsIn: 26 * 60,
    buyNowPrice: 330_000,
  },
  {
    plate: '10000004',
    make: 'Ford',
    model: 'Focus ST',
    year: 2019,
    category: 'hatchback',
    image: 'focus-st.jpg',
    mileage: 96_000,
    startPrice: 62_000,
    startsIn: -10,
    endsIn: 45,
  },
  {
    plate: '10000005',
    make: 'Alpine',
    model: 'A110',
    year: 2021,
    category: 'sport',
    image: 'alpine-a110.jpg',
    mileage: 22_000,
    startPrice: 210_000,
    startsIn: 24 * 60,
    endsIn: 48 * 60,
  },
  {
    plate: '10000006',
    make: 'Dodge',
    model: 'Challenger',
    year: 2018,
    category: 'coupe',
    image: 'challenger.jpg',
    mileage: 81_000,
    startPrice: 120_000,
    startsIn: 90,
    endsIn: 6 * 60,
  },
];

/** Inserts the demo data unless there are users already. @returns whether anything was inserted. */
export async function seedDemo(db: Db, password = process.env.SEED_PASSWORD ?? DEMO_PASSWORD): Promise<boolean> {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(users);
  if (total > 0) return false;

  const passwordHash = await hashPassword(password);
  const created = await db
    .insert(users)
    .values(
      DEMO_ACCOUNTS.map((account) => ({
        ...account,
        passwordHash,
        isEmailVerified: true,
        isPhoneVerified: true,
        preferredLanguage: 'ar' as const,
        termsVersion: process.env.TERMS_VERSION ?? '2026-11',
        termsAcceptedAt: new Date(),
      }))
    )
    .returning();
  const seller = created.find((user) => user.email === 'seller@demo.test')!;
  await db.update(users).set({ adminLevel: 'staff' }).where(eq(users.email, 'staff@demo.test'));
  const categoryRows = await db.select().from(categories);
  const categoryId = (slug: string) => (categoryRows.find((row) => row.slug === slug) ?? categoryRows[0]!).id;

  const now = Date.now();
  for (const listing of LISTINGS) {
    const image = `/demo-cars/${listing.image}`;
    const [car] = await db
      .insert(cars)
      .values({
        plateNumber: listing.plate,
        make: listing.make,
        model: listing.model,
        year: listing.year,
        mileage: listing.mileage,
        hand: 1,
        description: `${listing.year} ${listing.make} ${listing.model}. Demo listing.`,
        images: [image],
        categoryId: categoryId(listing.category),
        createdBy: seller.id,
        governmentVerified: true,
        governmentVerifiedAt: new Date(),
        govOwnership: 'Private',
      })
      .returning();
    await db.insert(auctions).values({
      carId: car!.id,
      sellerUserId: seller.id,
      startsAt: new Date(now + listing.startsIn * MINUTE),
      endsAt: new Date(now + listing.endsIn * MINUTE),
      startPriceAgorot: shekelsToAgorot(listing.startPrice),
      reservePriceAgorot: listing.reservePrice ? shekelsToAgorot(listing.reservePrice) : null,
      buyNowPriceAgorot: listing.buyNowPrice ? shekelsToAgorot(listing.buyNowPrice) : null,
      status: listing.startsIn <= 0 ? 'live' : 'upcoming',
      media: [{ type: 'image', key: image, cover: true }],
    });
  }
  // Gives the "ended" tab something: one auction that already finished unsold.
  const [oldCar] = await db
    .insert(cars)
    .values({
      plateNumber: '10000007',
      make: 'Mercedes-Benz',
      model: 'AMG GT',
      year: 2019,
      mileage: 40_000,
      description: 'Demo listing that ended without bids.',
      images: ['/demo-cars/amg-gt.jpg'],
      categoryId: categoryId('sport'),
      createdBy: seller.id,
      governmentVerified: true,
    })
    .returning();
  await db.insert(auctions).values({
    carId: oldCar!.id,
    sellerUserId: seller.id,
    startsAt: new Date(now - 5 * HOUR),
    endsAt: new Date(now - 2 * HOUR),
    startPriceAgorot: shekelsToAgorot(400_000),
    status: 'ended',
  });
  await db.update(users).set({ role: 'dealer' }).where(eq(users.id, seller.id));

  const byEmail = (email: string) => created.find((user) => user.email === email)!;

  // The two dealer accounts as an administrator would have approved them.
  const dealers = [
    { user: seller, businessName: 'Dana Motors', businessNumber: '514000001', licenceNumber: 'TR-10001' },
    {
      user: byEmail('seller2@demo.test'),
      businessName: 'Rami Cars',
      businessNumber: '514000002',
      licenceNumber: 'TR-10002',
    },
  ];
  for (const dealer of dealers) {
    await db.update(users).set({ identityVerifiedAt: new Date() }).where(eq(users.id, dealer.user.id));
    await db.insert(dealerProfiles).values({
      userId: dealer.user.id,
      businessName: dealer.businessName,
      businessNumber: dealer.businessNumber,
      licenceNumber: dealer.licenceNumber,
    });
  }

  // A question waiting for the administrators.
  const asker = byEmail('buyer1@demo.test');
  const question = 'How long does it take to get the deposit back after an auction I did not win?';
  const [ticket] = await db
    .insert(tickets)
    .values({
      userId: asker.id,
      type: 'other',
      reason: question,
      lastMessageAt: new Date(),
      lastMessageBy: asker.id,
      lastMessageSnippet: question,
    })
    .returning();
  await db.insert(ticketMessages).values({ ticketId: ticket!.id, senderId: asker.id, body: question });
  await seedShillScenario(db, {
    seller: byEmail('seller2@demo.test'),
    friend: byEmail('friend@demo.test'),
    buyer: byEmail('buyer1@demo.test'),
    categoryId: categoryId('hatchback'),
  });

  // With the stand-in payment provider the demo runs with deposits and fees on, every
  // demo account has a test card on file, and one sale is waiting in its deal room.
  if ((process.env.PAYMENT_PROVIDER ?? 'none') === 'sandbox') {
    const cardOf = new Map<string, string>();
    for (const user of created.filter((account) => account.role !== 'admin')) {
      const [card] = await db
        .insert(paymentMethods)
        .values({
          userId: user.id,
          provider: 'sandbox',
          token: sandboxCardToken('4242424242424242'),
          brand: 'Visa',
          last4: '4242',
          expMonth: 12,
          expYear: new Date().getFullYear() + 3,
          isDefault: true,
        })
        .returning();
      cardOf.set(user.id, card!.id);
    }
    await seedFinishedSale(db, {
      seller,
      winner: byEmail('buyer2@demo.test'),
      other: byEmail('buyer1@demo.test'),
      categoryId: categoryId('sedan'),
      cardOf,
    });
    await saveMoneySettings(db, { ...DEFAULT_MONEY_SETTINGS, enabled: true }, null);
  }
  return true;
}

/**
 * An auction that has just ended with two bidders, each with a deposit down. Closing
 * it opens the deal between the seller and the winner; the other bidder's deposit is
 * let go by the server's first settlement run.
 */
async function seedFinishedSale(
  db: Db,
  who: {
    seller: { id: string };
    winner: { id: string };
    other: { id: string };
    categoryId: string;
    cardOf: Map<string, string>;
  }
): Promise<void> {
  const [car] = await db
    .insert(cars)
    .values({
      plateNumber: '10000009',
      make: 'BMW',
      model: '320i',
      year: 2019,
      mileage: 88_000,
      hand: 2,
      description: '2019 BMW 320i. Demo listing whose auction has ended; the sale is being completed.',
      images: ['/demo-cars/bmw-330-1.jpg'],
      categoryId: who.categoryId,
      createdBy: who.seller.id,
      governmentVerified: true,
      governmentVerifiedAt: new Date(),
      govOwnership: 'Private',
    })
    .returning();
  const [auction] = await db
    .insert(auctions)
    .values({
      carId: car!.id,
      sellerUserId: who.seller.id,
      startsAt: new Date(Date.now() - 6 * HOUR),
      endsAt: new Date(Date.now() - MINUTE),
      startPriceAgorot: shekelsToAgorot(70_000),
      currentPriceAgorot: shekelsToAgorot(76_000),
      bidsCount: 2,
      status: 'live',
      media: [{ type: 'image', key: '/demo-cars/bmw-330-1.jpg', cover: true }],
    })
    .returning();

  const deposit = shekelsToAgorot(2_500);
  for (const [bidder, amount] of [
    [who.other, 72_000],
    [who.winner, 76_000],
  ] as const) {
    await db.insert(bids).values({
      auctionId: auction!.id,
      userId: bidder.id,
      amountAgorot: shekelsToAgorot(amount),
      createdAt: new Date(Date.now() - (80_000 - amount) * 100),
    });
    const [hold] = await db
      .insert(depositHolds)
      .values({
        auctionId: auction!.id,
        userId: bidder.id,
        paymentMethodId: who.cardOf.get(bidder.id)!,
        amountAgorot: deposit,
        status: 'held',
      })
      .returning();
    await db
      .update(depositHolds)
      .set({ providerRef: sandboxHoldRef(deposit, hold!.id) })
      .where(eq(depositHolds.id, hold!.id));
  }
  await closeDueAuctions(db);

  // The two sides have started talking.
  const [deal] = await db.select().from(deals).where(eq(deals.auctionId, auction!.id));
  if (deal) {
    await db.insert(messages).values([
      {
        dealId: deal.id,
        auctionId: deal.auctionId,
        senderId: who.winner.id,
        receiverId: who.seller.id,
        text: 'Hi, when can I come to see the car?',
        createdAt: new Date(Date.now() - 20 * 60_000),
      },
      {
        dealId: deal.id,
        auctionId: deal.auctionId,
        senderId: who.seller.id,
        receiverId: who.winner.id,
        text: 'Tomorrow after five works for me. I will bring the papers.',
        createdAt: new Date(Date.now() - 12 * 60_000),
      },
    ]);
  }
}

/**
 * One auction where the seller's second account bids against a real buyer from the
 * seller's own browser. The risk engine finds it on its first run after the server
 * starts: both accounts are held for review and the admin dashboard shows why.
 */
async function seedShillScenario(
  db: Db,
  who: { seller: { id: string }; friend: { id: string }; buyer: { id: string }; categoryId: string }
): Promise<void> {
  const [car] = await db
    .insert(cars)
    .values({
      plateNumber: '10000008',
      make: 'Ford',
      model: 'Focus ST',
      year: 2019,
      mileage: 64_000,
      hand: 2,
      description: '2019 Ford Focus ST. Demo listing with suspicious bidding.',
      images: ['/demo-cars/focus-st.jpg'],
      categoryId: who.categoryId,
      createdBy: who.seller.id,
      governmentVerified: true,
      governmentVerifiedAt: new Date(),
      govOwnership: 'Private',
    })
    .returning();
  const [auction] = await db
    .insert(auctions)
    .values({
      carId: car!.id,
      sellerUserId: who.seller.id,
      startsAt: new Date(Date.now() - 2 * HOUR),
      endsAt: new Date(Date.now() + 5 * HOUR),
      startPriceAgorot: shekelsToAgorot(60_000),
      status: 'live',
      media: [{ type: 'image', key: '/demo-cars/focus-st.jpg', cover: true }],
    })
    .returning();

  await recordTraces(db, who.seller.id, { deviceId: SHARED_DEVICE });
  const bids: [{ id: string }, number, string | undefined][] = [
    [who.friend, 61_500, SHARED_DEVICE],
    [who.buyer, 63_000, undefined],
    [who.friend, 64_500, SHARED_DEVICE],
    [who.buyer, 66_000, undefined],
    [who.friend, 67_500, SHARED_DEVICE],
    [who.buyer, 69_000, undefined],
  ];
  for (const [bidder, amount, deviceId] of bids) {
    const result = await placeBid(db, { auctionId: auction!.id, userId: bidder.id, amount, deviceId });
    if (!result.ok) throw new Error(`Demo bid was refused: ${result.code}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const database = connectDatabase(url, { max: 2 });
  try {
    const inserted = await seedDemo(database.db);
    console.log(
      inserted
        ? 'Demo data inserted. Sign-in details are in scripts/seed.ts.'
        : 'Users exist already; nothing inserted.'
    );
  } finally {
    await database.close();
  }
}
