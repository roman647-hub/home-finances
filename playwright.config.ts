import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 240_000,
  use: { ...devices['Pixel 7'], baseURL: process.env.PWA_TEST_BASE || 'http://localhost:4173', acceptDownloads: true,
    launchOptions: { downloadsPath: join(tmpdir(), 'home-finances-playwright-downloads') },
  },
  webServer: { command: process.env.PWA_TEST_SERVER_COMMAND || 'node scripts/serve-test.mjs', port: 4173, reuseExistingServer: false },
});
