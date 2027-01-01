/**
 * vite.config.ts  — REPLACE the existing file with this
 *
 * Adds Cross-Origin headers required by wllama for SharedArrayBuffer
 * (needed when multi-thread mode is available in the browser).
 * Single-thread mode works without these headers, but adding them
 * enables the faster multi-thread path automatically.
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/',
  // The desktop app (npm run desktop:dev) loads the dev server at this port, and shares its terminal.
  clearScreen: false,
  resolve: {
    // The app-desk package is linked from common-packages during development.
    // Without dedupe, its local React copy shadows the app's and hooks break.
    dedupe: ['react', 'react-dom'],
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    watch: { ignored: ['**/src-tauri/**'] },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  // Also set headers for the preview build
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});