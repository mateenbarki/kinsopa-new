import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    // Single-origin in development: the browser only ever talks to port 3000.
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  // Module workers can load code on demand: the conversion library stays a separate
  // file that is only fetched for a video that has to be converted.
  worker: { format: 'es' },
  // Only reached from the worker, on demand. Found at that moment, the dev server would
  // bundle them and reload the page in the middle of a publish.
  optimizeDeps: {
    include: [
      'mediabunny',
      '@mediabunny/aac-encoder',
      '@mediabunny/ac3',
      '@mediabunny/prores',
      '@hevcjs/mediabunny-plugin',
      'libheif-js/libheif-wasm/libheif.js',
    ],
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
