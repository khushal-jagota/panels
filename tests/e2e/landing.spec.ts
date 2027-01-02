import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';

test('the published landing page opens Review in the top computer', async ({ page }, info) => {
  const site = info.outputPath('site');
  try {
    execFileSync(process.execPath, ['web/site/build.mjs', '--publish', site], {
      cwd: new URL('../../', import.meta.url),
    });
    const policy = readFileSync(join(site, '_headers'), 'utf8').match(/^  Content-Security-Policy: (.+)$/m)![1];
    await page.route('https://landing.test/**', route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({
        path: join(site, path === '/' ? 'index.html' : path),
        headers: { 'Content-Security-Policy': policy },
      });
    });
    await page.goto('https://landing.test/');
    await expect(page.frameLocator('iframe.desktop-demo.live').locator('[data-review-final-status]')).toBeVisible();
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});
