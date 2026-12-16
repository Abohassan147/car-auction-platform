// What a signed-in buyer and a seller can and cannot do.
import { expect, test } from '@playwright/test';
import { ACCOUNTS, liveAuction, signIn } from './helpers.js';

test('signing in returns to the page that asked for it', async ({ page }) => {
  await page.goto('/my-activity');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill(ACCOUNTS.buyer);
  await page.locator('main input[type="password"]').fill('Demo!Passw0rd');
  await page.locator('main button[type="submit"]').click();
  await expect(page).toHaveURL(/\/my-activity$/);
  await expect(page.locator('h1')).toHaveText('My activity');
});

test('a wrong password is refused with a message and signs nobody in', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(ACCOUNTS.buyer);
  await page.locator('main input[type="password"]').fill('Wrong!Passw0rd');
  await page.locator('main button[type="submit"]').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test('a buyer bids on a running auction and becomes the highest bidder', async ({ page, request }) => {
  const auction = await liveAuction(request);
  const price = auction.currentPrice || auction.startPrice;
  const bid = Math.ceil(price * 1.05);

  await signIn(page, ACCOUNTS.buyer);
  await page.goto(`/auctions/${auction.id}`);
  const form = page.locator('#bid-form');
  await expect(form).toBeVisible();
  await form.locator('input[type="number"]').first().fill(String(bid));
  await form.locator('button[type="submit"]').click();

  await expect(page.getByText('You are the highest bidder', { exact: false })).toBeVisible();
  // The price everyone sees is the bid that was just placed.
  await expect(page.locator('main')).toContainText(bid.toLocaleString('en-US'));
});

test('a bid below the minimum is refused and changes nothing', async ({ page, request }) => {
  const auction = await liveAuction(request);
  const price = auction.currentPrice || auction.startPrice;

  await signIn(page, ACCOUNTS.otherBuyer);
  await page.goto(`/auctions/${auction.id}`);
  const form = page.locator('#bid-form');
  await form.locator('input[type="number"]').first().fill(String(price));
  await form.locator('button[type="submit"]').click();
  await expect(page.getByText('You are the highest bidder', { exact: false })).toHaveCount(0);
  await expect(form).toBeVisible();
});

test('a seller is not offered a way to bid on their own auction', async ({ page, request }) => {
  const auction = await liveAuction(request);
  await signIn(page, ACCOUNTS.seller);
  await page.goto(`/auctions/${auction.id}`);
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('#bid-form')).toHaveCount(0);
});

test('the account page offers the data download and refuses to close on a wrong password', async ({ page }) => {
  await signIn(page, ACCOUNTS.otherBuyer);
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'My information' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download my information' })).toBeVisible();

  await page.getByRole('button', { name: 'Close my account', exact: true }).click();
  await page.getByLabel('Current password').last().fill('Wrong!Passw0rd');
  await page.getByRole('button', { name: 'Close my account for good' }).click();
  await expect(page.getByText('Current password is incorrect')).toBeVisible();
  // Still signed in, still on the page.
  await expect(page).toHaveURL(/\/account$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'My information' })).toBeVisible();
});

test('on a phone the price stays on screen and leads to the bid form @phone', async ({ page, request }) => {
  const auction = await liveAuction(request);
  await signIn(page, ACCOUNTS.otherBuyer);
  await page.goto(`/auctions/${auction.id}`);
  const bar = page.locator('div.fixed.bottom-0');
  await expect(bar).toBeVisible();
  await bar.getByRole('button').click();
  await expect(page.locator('#bid-form')).toBeInViewport();
  // With the form on screen the bar is not needed and goes away.
  await expect(bar).toHaveCount(0);
});
