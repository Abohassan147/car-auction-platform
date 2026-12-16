// The API starts its PostgreSQL as a separate server process, which outlives the API
// when Playwright stops it. This stops the tests' database as well.
import { spawnSync } from 'node:child_process';
import { SERVER_ENV } from './playwright.config.js';

export default function globalTeardown() {
  spawnSync('npx', ['tsx', 'scripts/dev-local.ts', '--stop'], {
    cwd: new URL('../api/', import.meta.url),
    env: { ...process.env, ...SERVER_ENV },
    shell: true,
    stdio: 'ignore',
    timeout: 60_000,
  });
}
