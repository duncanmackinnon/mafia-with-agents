import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.pw.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://127.0.0.1:8791', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: 'node --import tsx server/local.ts',
    url: 'http://127.0.0.1:8791/api/ready',
    reuseExistingServer: false,
    env: { PORT: '8791', NODE_ENV: 'test', DATABASE_URL: '', MULTIPLAYER_ENABLED: 'true', SHARED_VOICE_ENABLED: 'false', ADVANCED_AGENTS_ENABLED: 'false', PROVIDER_RATES_VERIFIED: 'false', ROOM_PUBLIC_WS_URL: '', ROOM_ALLOWED_ORIGINS: '' },
  },
})
