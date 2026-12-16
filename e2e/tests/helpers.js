import { expect } from '@playwright/test';
import { API_URL } from '../playwright.config.js';

/** The demo accounts the seed creates (api/scripts/seed.ts). Local test data only. */
export const ACCOUNTS = {
  buyer: 'buyer1@demo.test',
  otherBuyer: 'buyer2@demo.test',
  seller: 'seller@demo.test',
  admin: 'admin@demo.test',
};
export const DEMO_PASSWORD = 'Demo!Passw0rd';

/** Signs in through the form, the way a person does. */
export async function signIn(page, email, password = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.locator('main input[type="password"]').fill(password);
  await page.locator('main button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** The auctions the public list shows, straight from the API. */
export async function listAuctions(request, status) {
  const res = await request.get(`${API_URL}/auctions?status=${status}&limit=50`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()).items;
}

/** A running auction with plenty of time left, so a test never races its end. */
export async function liveAuction(request) {
  const items = await listAuctions(request, 'live');
  const withTime = items.filter((item) => new Date(item.endsAt).getTime() - Date.now() > 30 * 60_000);
  expect(withTime.length, 'the seed should leave a long-running live auction').toBeGreaterThan(0);
  return withTime[0];
}
