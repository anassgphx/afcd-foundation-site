// Builds the website popup that announces an open call (src/public/announce.ts → ../assets/announce.js). One IIFE file,
// no dependencies; build.mjs adds it to every page while Studio has a call to announce.
import { defineConfig } from 'vite';
export default defineConfig({
  publicDir: false,
  build: {
    lib: { entry: 'src/public/announce.ts', name: 'AfcdAnnounce', formats: ['iife'], fileName: () => 'announce.js' },
    outDir: '../assets', emptyOutDir: false, target: 'es2019', minify: true, sourcemap: false,
  },
});
