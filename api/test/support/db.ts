import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { inject } from 'vitest';
import { shekelsToAgorot } from '@shared';
import { connectDatabase, type Database, type Db } from '../../src/db/client.ts';
import { auctions, bids, cars, categories, systemConfig, users } from '../../src/db/schema.ts';
import type { Auction, Car, Category, User } from '../../src/db/schema.ts';

/** Opens a pool on the test database. Close it in afterAll. */
export function openTestDatabase(max = 20): Database {
  return connectDatabase(inject('databaseUrl'), { max });
}

/** Empties every table and restores the single system_config row. */
export async function resetDatabase(db: Db): Promise<void> {
  await db.execute(
    sql`truncate table totp_recovery_codes, notifications, subscriptions, deal_documents, dealer_profiles, verification_requests, api_logs, ticket_messages, tickets, messages, uploads, strikes, invoices, fees, deals, deposit_holds, payment_methods, admin_audit_log, watchlist_items, proxy_bids, bid_events, outbox, bids, auctions, cars, categories, system_config, throttles, sessions, verification_codes, users restart identity cascade`
  );
  await db.insert(systemConfig).values({ id: 1 });
}

export async function makeUser(db: Db, overrides: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  const tag = randomUUID().slice(0, 8);
  const [user] = await db
    .insert(users)
    .values({
      name: `User ${tag}`,
      email: `user-${tag}@example.test`,
      isEmailVerified: true,
      isPhoneVerified: true,
      // The default TERMS_VERSION: an account made for a test has accepted the terms.
      termsVersion: '2026-11',
      termsAcceptedAt: new Date(),
      ...overrides,
    })
    .returning();
  return user!;
}

export async function makeCategory(db: Db, name?: string): Promise<Category> {
  const tag = randomUUID().slice(0, 8);
  const [category] = await db
    .insert(categories)
    .values({
      name: name ?? `Category ${tag}`,
      slug: (name ?? `category-${tag}`).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    })
    .returning();
  return category!;
}

/** A registry-verified car in a category of its own, unless overridden. */
export async function makeCar(db: Db, owner: User, overrides: Partial<typeof cars.$inferInsert> = {}): Promise<Car> {
  const [car] = await db
    .insert(cars)
    .values({
      plateNumber: String(Math.floor(10_000_000 + Math.random() * 89_999_999)),
      make: 'Toyota',
      model: 'Corolla',
      year: 2020,
      categoryId: overrides.categoryId ?? (await makeCategory(db)).id,
      createdBy: owner.id,
      governmentVerified: true,
      images: ['/demo-cars/1.jpg'],
      ...overrides,
    })
    .returning();
  return car!;
}

export interface AuctionOverrides extends Partial<typeof auctions.$inferInsert> {
  /** Start price in shekels; default 1000. */
  startPrice?: number;
  /** Reserve price in shekels. */
  reservePrice?: number;
  /** Buy-now price in shekels. */
  buyNowPrice?: number;
}

/** A live auction that started an hour ago and ends in an hour, unless overridden. */
export async function makeAuction(db: Db, car: Car, overrides: AuctionOverrides = {}): Promise<Auction> {
  const { startPrice = 1000, reservePrice, buyNowPrice, ...rest } = overrides;
  const [auction] = await db
    .insert(auctions)
    .values({
      carId: car.id,
      sellerUserId: car.createdBy,
      startsAt: new Date(Date.now() - 60 * 60 * 1000),
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
      startPriceAgorot: shekelsToAgorot(startPrice),
      reservePriceAgorot: reservePrice === undefined ? null : shekelsToAgorot(reservePrice),
      buyNowPriceAgorot: buyNowPrice === undefined ? null : shekelsToAgorot(buyNowPrice),
      status: 'live',
      ...rest,
    })
    .returning();
  return auction!;
}

/** Writes a bid straight to the tables, bypassing the rules, to set up a scenario. */
export async function recordBid(db: Db, auction: Auction, user: User, amount: number): Promise<void> {
  const amountAgorot = shekelsToAgorot(amount);
  await db.insert(bids).values({ auctionId: auction.id, userId: user.id, amountAgorot });
  await db.execute(
    sql`update auctions set current_price_agorot = ${amountAgorot}, bids_count = bids_count + 1 where id = ${auction.id}`
  );
}

export async function getAuction(db: Db, id: string): Promise<Auction> {
  const [row] = await db
    .select()
    .from(auctions)
    .where(sql`${auctions.id} = ${id}`);
  return row!;
}
