import { devices } from '@playwright/test';
import { createPlaywrightConfig } from '@rxtx4816/cockpit-plugin-base-react/playwright.config.base';

// Not a test suite: takes the pictures for the README and the wiki. Run it through
// `npm run screenshots` / `npm run screenshots:wiki` (scripts/screenshots.mjs).
export default createPlaywrightConfig('cockpit-compose', [{ name: 'fedora-full', port: 9100 }], {
  testDir: '.',
  testMatch: '*.shots.ts',
  outputDir: '../test-results/screenshots',
  globalSetup: './setup.ts',
  globalTeardown: './teardown.ts',
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: 'list',
  projects: [{
    name: 'fedora-full',
    use: {
      ...devices['Desktop Chrome'],
      baseURL: 'https://localhost:9100',
      viewport: { width: 1120, height: 720 },
      deviceScaleFactor: 2,
    },
  }],
});
