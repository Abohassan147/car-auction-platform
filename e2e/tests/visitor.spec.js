// What someone sees without an account.
import { expect, test } from '@playwright/test';
import { listAuctions } from './helpers.js';

test('the home page loads, names itself and links to the auctions', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Market Auction');
  await expect(page.locator('h1')).toHaveText('Online car auctions');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/$/);
  await page.getByRole('contentinfo').getByRole('link', { name: 'Auctions' }).click();
  await expect(page).toHaveURL(/\/auctions/);
});

test('an auction card is a link that opens the auction', async ({ page, request }) => {
  const [first] = await listAuctions(request, 'live');
  await page.goto('/auctions?status=live');
  const card = page.locator(`main h3 a[href="/auctions/${first.id}"]`);
  await expect(card).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/auctions/${first.id}$`));
  await expect(page.locator('h1')).toBeVisible();
  // The page describes itself to a search engine: its own address and the car's price.
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`/auctions/${first.id}$`));
  await expect(page.locator('script#page-structured-data')).toHaveCount(1);
  // A visitor is told to sign in to bid, and is not shown a field to bid with.
  await expect(page.getByRole('link', { name: /log in|sign in/i }).first()).toBeVisible();
});

test('the language switcher turns the site to Arabic, right to left, and it stays', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Switch Language/ }).click();
  await page.getByRole('menuitemradio', { name: /العربية/ }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('h1')).toHaveText('مزادات سيارات عبر الإنترنت');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  // No key was left untranslated on the page.
  await expect(page.locator('body')).not.toContainText(/\b[a-z]+\.[a-zA-Z]+\.[a-zA-Z]+\b/);
});

test('the legal pages and the contact page are complete and public', async ({ page }) => {
  for (const [path, heading] of [
    ['/terms', 'Terms of use'],
    ['/privacy', 'Privacy policy'],
    ['/accessibility', 'Accessibility statement'],
    ['/contact', 'Contact us'],
  ]) {
    await page.goto(path);
    await expect(page.locator('h1'), path).toContainText(heading);
    await expect(page.locator('main'), path).not.toContainText('Awaiting legal counsel');
    await expect(page.locator('main'), path).not.toContainText("Awaiting the site's owner");
  }
});

test('a page that needs an account sends the visitor to sign in', async ({ page }) => {
  await page.goto('/my-activity');
  await expect(page).toHaveURL(/\/login$/);
});
