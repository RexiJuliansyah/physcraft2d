import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    // rapier2d-compat embeds its WASM as base64 inside the JS chunk.
    chunkSizeWarningLimit: 4500,
  },
  optimizeDeps: {
    // Avoid esbuild/rolldown pre-bundling the embedded WASM blob.
    exclude: ['@dimforge/rapier2d-compat'],
  },
});
