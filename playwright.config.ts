import { defineConfig, devices } from '@playwright/test';

// E2E runs against the production build (service worker included) under the Pages base path.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://localhost:4173/receipt-splitter/',
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'bun run build && bunx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173/receipt-splitter/',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
