/**
 * Takes the screenshots shown in the README, from the site running on seeded demo
 * data (the same servers the browser tests use; start them first):
 *
 *   node screenshots.mjs            from e2e/, writes to ../docs/screens
 *
 * The identity card in the camera shots is drawn here, marked SPECIMEN, with a made-up
 * number: no real document is involved.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const SITE = 'http://localhost:3010';
const API = 'http://localhost:5012/api';
const PASSWORD = 'Demo!Passw0rd';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'screens');
const shot = (page, name, options = {}) => page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 86, ...options });

async function signIn(page, email) {
  await page.goto(`${SITE}/login`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.locator('main input[type="password"]').fill(PASSWORD);
  await page.locator('main button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

/** Replaces the camera with a drawing of a card on a desk; `window.__card.scale` moves it nearer or farther. */
const fakeCamera = () => {
  window.__card = { scale: 0.68 };
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const c = canvas.getContext('2d');
  const draw = () => {
    c.fillStyle = '#5b5347';
    c.fillRect(0, 0, 1080, 1920);
    const w = 930 * window.__card.scale;
    const h = w / (85.6 / 54);
    const x = (1080 - w) / 2;
    const y = (1920 - h) / 2;
    const u = w / 1010;
    c.fillStyle = '#d6e3f1';
    c.beginPath();
    c.roundRect(x, y, w, h, 36 * u);
    c.fill();
    c.fillStyle = '#9fb3c8';
    c.fillRect(x + 40 * u, y + 150 * u, 270 * u, 340 * u);
    c.fillStyle = '#1b2a41';
    c.font = `${30 * u}px Arial`;
    c.textAlign = 'left';
    c.fillText('SPECIMEN - NOT A REAL DOCUMENT', x + 40 * u, y + 80 * u);
    c.textAlign = 'right';
    c.font = `${28 * u}px Arial`;
    c.fillStyle = '#33475b';
    c.fillText('ID Number', x + 970 * u, y + 190 * u);
    c.fillText('Date of birth', x + 970 * u, y + 430 * u);
    c.fillStyle = '#0b1524';
    c.font = `bold ${56 * u}px Arial`;
    c.fillText('0 3456712 3', x + 970 * u, y + 250 * u);
    c.font = `${40 * u}px Arial`;
    c.fillText('14.03.1988', x + 970 * u, y + 475 * u);
  };
  setInterval(draw, 60);
  draw();
  const stream = canvas.captureStream(15);
  navigator.mediaDevices.getUserMedia = async () => stream;
};

await mkdir(out, { recursive: true });
const browser = await chromium.launch();

// Desktop, as a visitor and as a buyer.
const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, locale: 'en-US' });
const page = await desktop.newPage();
await page.goto(SITE);
await page.waitForSelector('main h3 a');
await page.waitForTimeout(1500);
await shot(page, 'home');
await page.goto(`${SITE}/login`);
await page.waitForTimeout(1500);
await shot(page, 'sign-in');
await signIn(page, 'buyer1@demo.test');
const live = await (await page.request.get(`${API}/auctions?status=live&limit=20`)).json();
const lot = live.items.find((item) => new Date(item.endsAt) - Date.now() > 30 * 60_000) ?? live.items[0];
await page.goto(`${SITE}/auctions/${lot.id}`);
await page.waitForSelector('#bid-form');
await page.waitForTimeout(1500);
await shot(page, 'auction');
await desktop.close();

// A phone: the document camera, far away and then right.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-US' });
await phone.addInitScript(fakeCamera);
const mobile = await phone.newPage();
await signIn(mobile, 'buyer2@demo.test');
await mobile.goto(`${SITE}/verification`);
await mobile.getByRole('button', { name: /camera/i }).first().click();
await mobile.getByText('Move closer').waitFor();
await mobile.waitForTimeout(400);
await shot(mobile, 'camera-too-far');
await mobile.evaluate(() => {
  window.__card.scale = 1;
});
await mobile.getByText('Good. Hold it there').waitFor();
await shot(mobile, 'camera-ready');
await mobile.getByRole('button', { name: 'Use this picture' }).waitFor();
await mobile.waitForTimeout(300);
await shot(mobile, 'camera-taken');
// Send the request, so the administrator has something to decide.
await mobile.getByRole('button', { name: 'Use this picture' }).click();
await mobile.locator('main form input:not([type="file"])').first().fill('Lina Buyer');
await mobile.locator('main form input:not([type="file"])').first().press('Enter');
await mobile.waitForTimeout(6000);
await phone.close();

// The administrator: the request, with what the server read off the document.
const office = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1.5, locale: 'en-US' });
const admin = await office.newPage();
await signIn(admin, 'admin@demo.test');
await admin.goto(`${SITE}/admin`);
const reading = admin.getByText('Read from the documents, on this server').first();
await reading.waitFor({ timeout: 20_000 });
await reading.scrollIntoViewIfNeeded();
const card = reading.locator('xpath=ancestor::*[contains(@class,"rounded")][3]');
await admin.waitForTimeout(1200);
await shot(admin, 'admin-reading', (await card.count()) ? { clip: await card.boundingBox() } : {});
await office.close();

await browser.close();
console.log('written to', out);
