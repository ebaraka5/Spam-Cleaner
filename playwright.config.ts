import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests. Gmail and Microsoft APIs (and Microsoft's sign-in pages) are
 * simulated inside the browser; Yahoo/IMAP runs the real server code against a fake
 * IMAP server. Nothing here talks to a real mailbox.
 *
 *   npm run build && npm run test:e2e
 */
const APP_PORT = 4173;
const STATIC_PORT = 4174;
const IMAP_PORT = 9143;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    trace: 'off',
    viewport: { width: 1366, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } }],
  webServer: [
    {
      command: `node tests/e2e/fixtures/imap-server.cjs ${IMAP_PORT}`,
      port: IMAP_PORT,
      reuseExistingServer: false,
    },
    {
      // The real server serving the built app; IMAP pointed at the fake server (test mode only).
      command: 'node server.js',
      url: `http://localhost:${APP_PORT}/api/health`,
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'test',
        SERVE_BUILT_APP: '1',
        PORT: String(APP_PORT),
        EMAIL_CLEANER_TEST_IMAP_SERVER: `127.0.0.1:${IMAP_PORT}`,
      },
    },
    {
      // A static copy of the site, like Netlify: no /api server behind it.
      command: `node tests/e2e/fixtures/static-server.cjs ${STATIC_PORT}`,
      url: `http://localhost:${STATIC_PORT}/`,
      reuseExistingServer: false,
    },
  ],
});
