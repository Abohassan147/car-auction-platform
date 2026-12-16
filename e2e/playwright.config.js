// Browser tests. They run the real client against the real API, with a database of
// their own that is wiped and filled with the demo data at the start of every run:
//
//   cd e2e && npm install && npx playwright install chromium && npm test
//
// Nothing here touches a developer's own local database (a different folder and port).
import { defineConfig, devices } from '@playwright/test';

export const API_PORT = 5012;
export const CLIENT_PORT = 3010;
export const API_URL = `http://localhost:${API_PORT}/api`;

/** What the API process needs to be the tests' own server. Shared with the teardown. */
export const SERVER_ENV = {
  LOCAL_DB_NAME: 'e2e',
  LOCAL_DB_PORT: '54339',
  PORT: String(API_PORT),
  CLIENT_URL: `http://localhost:${CLIENT_PORT}`,
};

export default defineConfig({
  testDir: './tests',
  // One database, so one test at a time: a bid placed by one test is seen by the next.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  globalTeardown: './global-teardown.js',
  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, grepInvert: /@phone/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone/ },
  ],
  webServer: [
    {
      command: 'npm --prefix ../api run e2e:server',
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: SERVER_ENV,
      timeout: 240_000,
      reuseExistingServer: false,
    },
    {
      command: `npm --prefix ../client run start -- --port ${CLIENT_PORT} --strictPort`,
      url: `http://localhost:${CLIENT_PORT}`,
      env: { VITE_API_URL: API_URL, VITE_SOCKET_URL: `http://localhost:${API_PORT}` },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
