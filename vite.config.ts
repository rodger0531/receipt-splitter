/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the app under /<repo>/; set BASE_PATH=/ for a custom domain.
const base = process.env.BASE_PATH ?? '/receipt-splitter/';

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: '分帳 Receipt Splitter',
        short_name: '分帳',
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
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell plus the OCR engine and language data, so the first scan works offline.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}', 'ocr/worker.min.js', 'ocr/core/tesseract-core-simd-lstm.wasm.js', 'ocr/tessdata/*.gz'],
        globIgnores: ['ocr/core/tesseract-core-lstm.wasm.js'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            // Non-SIMD fallback core: cached on first use only.
            urlPattern: ({ url }) => url.pathname.endsWith('/ocr/core/tesseract-core-lstm.wasm.js'),
            handler: 'CacheFirst',
            options: { cacheName: 'ocr-core-fallback' },
          },
        ],
      },
    }),
  ],
  worker: { format: 'es' },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
