/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';

// GitHub Pages serves the app under /<repo>/; set BASE_PATH=/ for a custom domain.
const base = process.env.BASE_PATH ?? '/receipt-splitter/';

// Cross-origin isolation lets ONNX Runtime use threads. Pages cannot send headers,
// so the service worker adds them in production (src/sw.ts); the dev server sends them
// here. Preview does not, like Pages, so E2E checks the service worker does it.
const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      manifest: {
        name: 'OnlyFunds',
        short_name: 'OnlyFunds',
        description: 'Split Costco receipts locally on your phone',
        lang: 'zh-Hant-TW',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        background_color: '#f8fafc',
        theme_color: '#0f766e',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      injectManifest: {
        // App shell plus the QR reader and the Tesseract engine and language data, so the first scan works offline.
        // Runtime-cached instead (see sw.ts, warmup.ts): the non-SIMD Tesseract core and PaddleOCR.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}', 'ocr/zxing_reader.wasm', 'ocr/worker.min.js', 'ocr/core/tesseract-core-simd-lstm.wasm.js', 'ocr/tessdata/*.gz', 'ocr/paddle.json'],
        globIgnores: ['ocr/core/tesseract-core-lstm.wasm.js', 'ocr/ort-*/**'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
  ],
  worker: { format: 'es' },
  server: { headers: isolation },
  resolve: {
    // ONNX Runtime without its WASM glue bundled in: it loads that from public/ocr (versioned, cached).
    alias: [{ find: /^onnxruntime-web\/wasm$/, replacement: fileURLToPath(new URL('node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', import.meta.url)) }],
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
