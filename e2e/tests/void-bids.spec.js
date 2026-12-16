// Runs last (files run in name order): it bans one of the demo accounts.
//
// A visitor has an auction open. An account pushes the price up, an administrator bans
// it, and the visitor's page goes back to the real price by itself, without a reload.
import { expect, request as playwrightRequest, test } from '@playwright/test';
import { API_URL, CLIENT_PORT } from '../playwright.config.js';
import { ACCOUNTS, DEMO_PASSWORD, listAuctions } from './helpers.js';

/** A signed-in API client, the way the site's own pages call the API. */
async function apiAs(email) {
  const context = await playwrightRequest.newContext({
    extraHTTPHeaders: { origin: `http://localhost:${CLIENT_PORT}` },
  });
  const res = await context.post(`${API_URL}/auth/login`, { data: { email, password: DEMO_PASSWORD } });
  expect(res.ok(), `sign in as ${email}`).toBeTruthy();
  return { context, user: (await res.json()).user };
}

const shown = (amount) => `₪${amount.toLocaleString('en-US')}`;

test('banning an account takes its bids out, and an open page shows the real price again', async ({ page, request }) => {
  // The running auction that ends last: the other tests bid on the first one, and this
  // one should start from a price nobody in these tests has touched.
  const running = (await listAuctions(request, 'live')).sort((a, b) => new Date(b.endsAt) - new Date(a.endsAt));
  const auction = running[0];
  const realPrice = auction.currentPrice || auction.startPrice;
  const pushedPrice = Math.ceil(realPrice * 1.5);

  await page.goto(`/auctions/${auction.id}`);
  await expect(page.locator('main')).toContainText(shown(realPrice));

  // The demo data has fees switched on, so a bidder puts a deposit down first. This
  // account has a card on file; the sandbox provider moves no money.
  const pusher = await apiAs(ACCOUNTS.buyer);
  await pusher.context.post(`${API_URL}/auctions/${auction.id}/deposit`);
  const bid = await pusher.context.post(`${API_URL}/bids`, { data: { auctionId: auction.id, amount: pushedPrice } });
  expect(bid.status(), await bid.text()).toBe(201);
  // The page takes the higher price live.
  await expect(page.locator('main')).toContainText(shown(pushedPrice));

  const admin = await apiAs(ACCOUNTS.admin);
  const banned = await admin.context.put(`${API_URL}/admin/users/${pusher.user.id}`, {
    data: { status: 'BANNED', statusReason: 'Browser test' },
  });
  expect(banned.status()).toBe(200);

  // Without a reload: the pushed price is gone and the real one is back.
  await expect(page.locator('main')).not.toContainText(shown(pushedPrice));
  await expect(page.locator('main')).toContainText(shown(realPrice));
  // And it is what the server says to anyone who asks.
  const after = await (await request.get(`${API_URL}/auctions/${auction.id}`)).json();
  expect(after.auction.currentPrice ?? after.auction.startPrice).toBe(realPrice);

  await pusher.context.dispose();
  await admin.context.dispose();
});
