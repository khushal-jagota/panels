import type { Page } from '@playwright/test';
import { api, bindConversation, expect, restartServer, startConversation, stopServer, test, WAIT_MS } from './support/fixtures.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const release = (page: Page) => page.locator('meta[name="panels-app-sha"]');
const fromSaved = (page: Page) => page.locator('meta[name="panels-saved-start"]');
const isSaved = (page: Page, sha: string) => expect.poll(
  () => page.evaluate(async () => (await caches.match('/', { cacheName: 'panels-saved-start' }))?.text()).catch(() => ''),
  { timeout: WAIT_MS },
).toContain(sha);

// The app saves what it read a second later.
const pageIsSaved = (page: Page, key: string) => expect.poll(() => page.evaluate((targetKey) => new Promise<string>((resolve) => {
  const opening = indexedDB.open('panels-saved-session', 1);
  opening.onsuccess = () => {
    const db = opening.result;
    if (!db.objectStoreNames.contains('saved')) { db.close(); resolve('null'); return; }
    const store = db.transaction('saved').objectStore('saved');
    const metaReq = store.get('meta');
    metaReq.onsuccess = () => {
      const meta = metaReq.result as { build?: string; queryHashes?: string[] } | undefined;
      if (!meta || typeof meta.build !== 'string' || !Array.isArray(meta.queryHashes) || !meta.queryHashes.includes(targetKey)) {
        db.close();
        resolve('null');
        return;
      }
      const queryReq = store.get(`q:${targetKey}`);
      queryReq.onsuccess = () => {
        const entry = queryReq.result as { build?: string; query?: unknown } | undefined;
        db.close();
        if (!entry || entry.build !== meta.build || !entry.query) {
          resolve('null');
          return;
        }
        resolve(JSON.stringify({ meta, query: entry.query }));
      };
      queryReq.onerror = () => { db.close(); resolve('null'); };
    };
    metaReq.onerror = () => { db.close(); resolve('null'); };
  };
  opening.onerror = () => resolve('null');
}), key), { timeout: WAIT_MS }).toContain(key);

// Risk: a phone keeps an old release after an update, or loses what was typed when the old one leaves.
test('the app on a phone starts with no server, and an old saved release gives way to the new one', async ({ serverFactory, newContext }) => {
  const server = await serverFactory({ host: 'test_host', environment: { REGULAR_STAFF_APP_SHA: A } });
  const manager = await api.post(server, '/api/managers', { title: 'Seed catalog' });
  await startConversation(server, 'saved-start');
  await bindConversation(server, 'manager', String(manager.id), 'saved-start');
  const context = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  const page = await context.newPage();
  const address = `${server.base}/#/workspace/manager/${manager.id}`;
  const field = page.locator('[data-conversation-input]:not([data-page-copy] *)');
  const line = page.locator('[data-connection-line]');
  await page.goto(address);
  await expect(field).toBeVisible({ timeout: WAIT_MS });
  await isSaved(page, A);
  await pageIsSaved(page, `["manager","${manager.id}","workspace-content"]`);
  await expect(line).toHaveCount(0);

  await stopServer(server);
  await page.goto('about:blank');
  await page.goto(address);
  await expect(fromSaved(page)).toHaveCount(1);
  await expect(line).toBeVisible();
  await field.fill('Written with no server');
  const other = await context.newPage();
  await other.goto(`${server.base}/#/review`);
  await expect(fromSaved(other)).toHaveCount(1);

  for (const next of [B, A]) {
    server.environment.REGULAR_STAFF_APP_SHA = next;
    await restartServer(server);
    for (const window of [page, other]) {
      await expect(release(window)).toHaveAttribute('content', next, { timeout: 30_000 });
      await expect(fromSaved(window)).toHaveCount(0);
    }
    await expect(line).toHaveCount(0);
    await expect(field).toHaveValue('Written with no server');
    await expect(page.locator('[data-update-recovered-drafts]')).toHaveCount(0);
    await isSaved(page, next);
    if (next === A) break;
    // The next start with no server comes from the new release.
    await stopServer(server);
    for (const window of [page, other]) {
      await window.reload();
      await expect(fromSaved(window)).toHaveCount(1);
      await expect(release(window)).toHaveAttribute('content', B);
    }
  }
});
