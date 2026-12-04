import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The staff server serves the built files from dist/web (npm run build, then npm start). There is no separate dev server: the
// staff app's origin check and Better Auth trust STAFF_URL only, so the pages are always served from that origin.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: false },
});
