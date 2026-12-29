import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const evidence = process.env.BROWSER_EVIDENCE_DIR;

export default defineConfig({
  testDir: '.',
  testMatch: process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' ? '**/action_buttons.spec.ts' : '**/*.spec.ts',
  testIgnore: 'desktop/**',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 5_000 },
  outputDir: process.env.PANELS_E2E_FAILURE_DIR ?? 'test-results',
  reporter: evidence
    ? [['list'], ['junit', { outputFile: join(evidence, 'results.xml') }]]
    : [['list']],
  use: { browserName: 'chromium', headless: true, actionTimeout: 30_000, navigationTimeout: 30_000 },
});
