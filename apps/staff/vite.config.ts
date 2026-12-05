import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The fonts are the engine's (packages/engine/design/fonts), as in the company app: styles.css loads them from /fonts/<file>, and the
// build writes them to dist/web/fonts, where the staff server's static handler serves them.
const ENGINE_FONTS = fileURLToPath(new URL('../../packages/engine/design/fonts', import.meta.url));

function engineFonts(): Plugin {
  return {
    name: 'qerr-engine-fonts',
    generateBundle() {
      for (const name of fs.readdirSync(ENGINE_FONTS).filter((f) => f.endsWith('.woff2') || f.endsWith('.txt'))) {
        this.emitFile({ type: 'asset', fileName: `fonts/${name}`, source: fs.readFileSync(path.join(ENGINE_FONTS, name)) });
      }
    },
  };
}

// The staff server serves the built files from dist/web (npm run build, then npm start). There is no separate dev server: the
// staff app's origin check and Better Auth trust STAFF_URL only, so the pages are always served from that origin.
export default defineConfig({
  root: 'web',
  plugins: [react(), engineFonts()],
  // /fonts/* are written beside the bundle (engineFonts), not bundled: Vite leaves the URLs as they are.
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false, rolldownOptions: { external: [/^\/fonts\//] } },
});
