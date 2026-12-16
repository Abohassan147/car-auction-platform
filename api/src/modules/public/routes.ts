/**
 * Pages of the marketplace that anyone can open without signing in, beyond the
 * auctions themselves: a dealer's page, the fee schedule, the link preview that
 * messaging apps and social networks show for a shared auction, and the sitemap.
 */
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AUCTION_STATUSES, PENDING_REVIEW_REASON, agorotToShekels, type Language } from '@shared';
import { allowedOrigins } from '../../config/env.ts';
import { auctions, cars, dealerProfiles, deals, users } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { limit } from '../../http/security.ts';
import { language, parse, uuid } from '../../http/validation.ts';
import { resolveImages } from '../../services/media.ts';
import { listAuctions, toViewer } from '../auctions/service.ts';
import type { MarketContext } from '../context.ts';
import { presentTerms } from '../money/routes.ts';
import { loadMoneySettings } from '../money/settings.ts';

const idParams = z.object({ id: uuid });
const dealerQuery = z.object({
  status: z.preprocess((value) => (value === '' ? undefined : value), z.enum(AUCTION_STATUSES).optional()),
  page: z.coerce.number().int().min(1).max(100_000).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(50).optional().catch(undefined),
});
const shareQuery = z.object({ lang: language.optional().catch(undefined) });

/** How many auctions the sitemap lists. Search engines take up to 50,000 addresses per file. */
export const SITEMAP_AUCTION_LIMIT = 5000;

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const SHARE_TEXT: Record<Language, { live: string; upcoming: string; over: string; open: string }> = {
  en: {
    live: 'Auction running now. Current price {price}.',
    upcoming: 'Auction opening soon. Starting at {price}.',
    over: 'This auction has ended.',
    open: 'Open the auction',
  },
  he: {
    live: 'המכרז פעיל עכשיו. המחיר הנוכחי {price}.',
    upcoming: 'המכרז ייפתח בקרוב. מחיר פתיחה {price}.',
    over: 'המכרז הסתיים.',
    open: 'לפתיחת המכרז',
  },
  ar: {
    live: 'المزاد جارٍ الآن. السعر الحالي {price}.',
    upcoming: 'المزاد يبدأ قريباً. سعر البداية {price}.',
    over: 'انتهى هذا المزاد.',
    open: 'فتح المزاد',
  },
};
const SITE_NAME = 'Market Auction';

/** Routes under /api and, for the link preview and the sitemap, at the root. */
export function publicRoutes(ctx: MarketContext) {
  const { db } = ctx;
  const clientUrl = allowedOrigins(ctx.env)[0] ?? '';
  /** An address a crawler can load: the app's own paths are made absolute. */
  const absolute = (address: string): string => (address.startsWith('/') ? `${clientUrl}${address}` : address);

  return async function routes(app: FastifyInstance): Promise<void> {
    // The fee schedule, for the "how it works" page: what a visitor is told before
    // they register is what they are charged afterwards.
    app.get('/api/fees', async (_request, reply) => {
      void reply.header('cache-control', 'public, max-age=300');
      const settings = await loadMoneySettings(db);
      return { ...presentTerms(settings), vatBps: settings.vatBps };
    });

    // A verified dealer's page: who they are and what they have on sale.
    app.get('/api/dealers/:id', limit(120), async (request) => {
      const { id } = parse(idParams, request.params);
      const query = parse(dealerQuery, request.query);
      const [dealer] = await db
        .select({ profile: dealerProfiles, memberSince: users.createdAt })
        .from(dealerProfiles)
        .innerJoin(users, eq(users.id, dealerProfiles.userId))
        .where(
          and(
            eq(dealerProfiles.userId, id),
            eq(users.role, 'dealer'),
            isNull(users.deletedAt),
            // An account an administrator stopped has no shop window.
            inArray(users.status, ['ACTIVE', 'LIMITED', 'UNDER_REVIEW'])
          )
        );
      if (!dealer) throw new AppError(404, 'DEALER_NOT_FOUND', 'Dealer not found');
      const [[sales], listed] = await Promise.all([
        db
          .select({ n: count() })
          .from(deals)
          .where(and(eq(deals.sellerUserId, id), eq(deals.state, 'completed'))),
        listAuctions(ctx, { ...query, sort: 'ending' }, toViewer(request.auth?.user), new Date(), { sellerUserId: id }),
      ]);
      return {
        dealer: {
          id,
          businessName: dealer.profile.businessName,
          verifiedAt: dealer.profile.verifiedAt,
          memberSince: dealer.memberSince,
          completedSales: sales?.n ?? 0,
        },
        auctions: listed,
      };
    });

    // What a messaging app or a social network fetches to draw the preview of a
    // shared auction. A person who opens it is sent on to the auction's own page.
    app.get('/share/auctions/:id', limit(300), async (request, reply) => {
      const { id } = parse(idParams, request.params);
      const lang = parse(shareQuery, request.query).lang ?? 'he';
      const [row] = await db
        .select({ auction: auctions, car: cars })
        .from(auctions)
        .innerJoin(cars, eq(cars.id, auctions.carId))
        .where(and(eq(auctions.id, id), isNull(cars.deletedAt)));
      if (!row || row.auction.status === 'draft' || row.auction.suspensionReason === PENDING_REVIEW_REASON) {
        throw new AppError(404, 'AUCTION_NOT_FOUND', 'Auction not found');
      }

      const { auction, car } = row;
      const text = SHARE_TEXT[lang];
      const price = `₪${agorotToShekels(auction.currentPriceAgorot ?? auction.startPriceAgorot).toLocaleString('en-US')}`;
      const title = `${[car.year, car.make, car.model].filter(Boolean).join(' ')} | ${SITE_NAME}`;
      const line = auction.status === 'live' ? text.live : auction.status === 'upcoming' ? text.upcoming : text.over;
      const description = line.replace('{price}', price);
      const page = `${clientUrl}/auctions/${auction.id}`;
      const image = resolveImages(car.images, ctx.media).map(absolute)[0];
      const meta = (name: string, content: string, attribute = 'property') =>
        `<meta ${attribute}="${name}" content="${escapeHtml(content)}">`;

      void reply
        .header('content-type', 'text/html; charset=utf-8')
        // The price moves while an auction runs; a preview may be a few minutes old, not a day.
        .header('cache-control', 'public, max-age=120');
      return [
        '<!doctype html>',
        `<html lang="${lang}" dir="${lang === 'en' ? 'ltr' : 'rtl'}">`,
        '<head>',
        '<meta charset="utf-8">',
        `<title>${escapeHtml(title)}</title>`,
        meta('description', description, 'name'),
        meta('og:type', 'website'),
        meta('og:site_name', SITE_NAME),
        meta('og:title', title),
        meta('og:description', description),
        meta('og:url', page),
        ...(image ? [meta('og:image', image), meta('twitter:image', image, 'name')] : []),
        meta('twitter:card', image ? 'summary_large_image' : 'summary', 'name'),
        meta('twitter:title', title, 'name'),
        meta('twitter:description', description, 'name'),
        `<link rel="canonical" href="${escapeHtml(page)}">`,
        `<meta http-equiv="refresh" content="0; url=${escapeHtml(page)}">`,
        '</head>',
        `<body><p>${escapeHtml(description)}</p><p><a href="${escapeHtml(page)}">${escapeHtml(text.open)}</a></p></body>`,
        '</html>',
      ].join('\n');
    });

    // The addresses a search engine should know about: the fixed pages, the auctions
    // that are running or about to, and the dealers' pages.
    app.get('/sitemap.xml', limit(30), async (_request, reply) => {
      const [listed, dealers] = await Promise.all([
        db
          .select({ id: auctions.id, updatedAt: auctions.updatedAt })
          .from(auctions)
          .innerJoin(cars, eq(cars.id, auctions.carId))
          .where(
            and(inArray(auctions.status, ['live', 'upcoming']), eq(auctions.isSuspended, false), isNull(cars.deletedAt))
          )
          .orderBy(desc(auctions.updatedAt))
          .limit(SITEMAP_AUCTION_LIMIT),
        db
          .select({ id: dealerProfiles.userId })
          .from(dealerProfiles)
          .innerJoin(users, eq(users.id, dealerProfiles.userId))
          .where(and(eq(users.role, 'dealer'), isNull(users.deletedAt), eq(users.status, 'ACTIVE'))),
      ]);
      const entry = (path: string, lastmod?: Date) =>
        `<url><loc>${escapeHtml(`${clientUrl}${path}`)}</loc>${lastmod ? `<lastmod>${lastmod.toISOString()}</lastmod>` : ''}</url>`;
      void reply
        .header('content-type', 'application/xml; charset=utf-8')
        .header('cache-control', 'public, max-age=600');
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        entry('/'),
        entry('/auctions'),
        entry('/how-it-works'),
        ...listed.map((auction) => entry(`/auctions/${auction.id}`, auction.updatedAt)),
        ...dealers.map((dealer) => entry(`/dealers/${dealer.id}`)),
        '</urlset>',
      ].join('\n');
    });
  };
}
