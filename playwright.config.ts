import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 240_000,
  use: { ...devices['Pixel 7'], baseURL: 'http://localhost:4173', acceptDownloads: true },
  webServer: { command: 'npm run preview -- --port 4173 --strictPort', port: 4173, reuseExistingServer: false },
});
