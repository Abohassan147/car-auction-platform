// What an administrator with full access sees, and what one with the daily tools sees.
import { expect, test } from '@playwright/test';
import { ACCOUNTS, signIn } from './helpers.js';

const nav = (page) => page.getByRole('navigation', { name: 'Admin sections' });

test('an owner has every section, including the settings and the logs', async ({ page }) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto('/admin');
  await expect(nav(page)).toBeVisible();
  for (const section of ['Users', 'Verification', 'Auctions', 'Logs', 'Settings']) {
    await expect(nav(page).getByRole('button', { name: section, exact: true }), section).toBeVisible();
  }
  // Roles can be changed, and the other administrator's level can be set.
  await expect(page.getByRole('combobox', { name: /^Role of / }).first()).toBeEnabled();
  await expect(page.getByRole('combobox', { name: 'Level of access of Sara Staff' })).toHaveValue('staff');
});

test('staff see the daily tools and none of the owner-only ones', async ({ page }) => {
  await signIn(page, 'staff@demo.test');
  await page.goto('/admin');
  await expect(nav(page)).toBeVisible();
  for (const section of ['Users', 'Verification', 'Auctions']) {
    await expect(nav(page).getByRole('button', { name: section, exact: true }), section).toBeVisible();
  }
  for (const section of ['Logs', 'Settings', 'Reports']) {
    await expect(nav(page).getByRole('button', { name: section, exact: true }), section).toHaveCount(0);
  }
  // The page loaded its lists without an error, and a role cannot be changed here.
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: /^Role of / }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Delete /i })).toHaveCount(0);
});

test('someone who is not an administrator is sent away from the admin page', async ({ page }) => {
  await signIn(page, ACCOUNTS.buyer);
  await page.goto('/admin');
  await expect(page).not.toHaveURL(/\/admin/);
});
