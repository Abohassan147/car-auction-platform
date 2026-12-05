/**
 * Uploads the local demo car photos (client/public/demo-cars) to the configured CDN bucket under
 * demo-cars/<name>, so seeded listings reference real, presignable media keys — the same
 * path production uploads take. Idempotent: re-running overwrites the same keys.
 *
 * Usage: node server/src/scripts/uploadDemoImages.js
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { uploadToCdn, isCdnConfigured } from '../services/cdn.js';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', '..', '..', 'client', 'public', 'demo-cars');

if (!isCdnConfigured()) {
  console.error('CDN is not configured; nothing to upload.');
  process.exit(1);
}

const files = readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f));
for (const f of files) {
  const buffer = readFileSync(join(dir, f));
  await uploadToCdn({ key: `demo-cars/${f}`, buffer, contentType: 'image/jpeg' });
  console.log('uploaded demo-cars/' + f, `${(buffer.length / 1024).toFixed(0)}KB`);
}
console.log('done:', files.length, 'files');
