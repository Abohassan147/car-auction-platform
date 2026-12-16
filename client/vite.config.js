import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The demo car photos in public/demo-cars are for the demo data a developer's own
 * database is filled with; a production database has none of it. Left in the build
 * they add 34 MB to every release, and most of them have no documented licence
 * (see CREDITS.md there). A production build keeps only the "no photo" picture.
 * Set VITE_KEEP_DEMO_IMAGES=true to build a demo site that shows them.
 */
function dropDemoPhotos() {
  let outDir = 'dist';
  return {
    name: 'drop-demo-photos',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (process.env.VITE_KEEP_DEMO_IMAGES === 'true') return;
      const folder = path.join(outDir, 'demo-cars');
      if (!fs.existsSync(folder)) return;
      for (const name of fs.readdirSync(folder)) {
        if (/\.(jpe?g|png|webp)$/i.test(name)) fs.rmSync(path.join(folder, name));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), dropDemoPhotos()],
  server: {
    port: 3000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{js,jsx}'],
  },
});
