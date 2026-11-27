import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  // Relative base so Tauri (and the legacy WebView2 host) can load assets from file/custom protocols.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
