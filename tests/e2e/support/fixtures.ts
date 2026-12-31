import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type BrowserContext, type BrowserContextOptions, type Page } from '@playwright/test';
import { HOME_MACHINE_ID } from '../../../server/execution_identity.ts';
import { seed_machine_lease } from '../../../server/machines/fixture.ts';
import { withDatabase } from './agents.ts';
import {
  REPO_ROOT,
  WAIT_MS,
  serverLogTail,
  startServer,
  stopServer,
  type ServerHandle,
  type ServerOptions,
} from './server.ts';

export { expect };
export * from './server.ts';
export * from './api.ts';
export * from './agents.ts';

interface Fixtures {
  server: ServerHandle;
  railServer: ServerHandle;
  signalServer: ServerHandle;
  serverFactory: (options?: ServerOptions) => Promise<ServerHandle>;
  newContext: (options?: BrowserContextOptions) => Promise<BrowserContext>;
}

export const test = base.extend<Fixtures, { compileCache: string }>({
  compileCache: [async ({}, use) => {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const directory = mkdtempSync(join(tmpdir(), `browser-${revision}-${process.version}-`));
    try {
      await use(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],
  serverFactory: async ({ compileCache }, use, testInfo) => {
    const handles: ServerHandle[] = [];
    await use(async (options) => {
      const handle = await startServer(options, compileCache);
      handles.push(handle);
      if (options?.host !== 'test_host')
        withDatabase(handle, (db) => db.write((tx) => seed_machine_lease(tx, HOME_MACHINE_ID, 0)));
      return handle;
    });
    for (const [index, handle] of handles.entries()) {
      await stopServer(handle);
      if (testInfo.status !== testInfo.expectedStatus)
        await testInfo.attach(`server-${index}.log`, { body: serverLogTail(handle, 400), contentType: 'text/plain' });
      rmSync(handle.root, { recursive: true, force: true });
    }
  },
  server: async ({ serverFactory }, use) => use(await serverFactory()),
  railServer: async ({ serverFactory }, use) =>
    use(await serverFactory({ host: 'test_host', databaseName: 'rail-proof.db' })),
  signalServer: async ({ serverFactory }, use) =>
    use(await serverFactory({ host: 'test_host', databaseName: 'conversation-signals-proof.db' })),
  newContext: async ({ browser }, use, testInfo) => {
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await browser.newContext(options);
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
      contexts.push(context);
      return context;
    });
    const failed = testInfo.status !== testInfo.expectedStatus;
    for (const [index, context] of contexts.entries()) {
      if (failed) {
        const folder = testInfo.outputPath('browser-failure');
        mkdirSync(folder, { recursive: true });
        for (const [pageIndex, page] of context.pages().entries()) {
          const stem = join(folder, `context-${index}-page-${pageIndex}`);
          try {
            await page.screenshot({ path: `${stem}.png`, fullPage: true, timeout: 5_000 });
            writeFileSync(`${stem}.html`, await page.content());
          } catch (error) {
            writeFileSync(`${stem}.capture-error.txt`, String(error));
          }
        }
        await context.tracing.stop({ path: join(folder, `context-${index}-trace.zip`) });
      } else {
        await context.tracing.stop();
      }
      // A route handler can still await route.fetch() after the last assertion.
      if (context.pages().length) await context.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  },
});

export async function openPage(
  context: BrowserContext,
  server: ServerHandle,
  route: string,
  readySelector: string,
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${server.base}/${route}`);
  await page.waitForSelector(readySelector, { timeout: WAIT_MS });
  await page.waitForFunction(
    () => {
      const debug = (window as unknown as { __plannerDebug?: { sseReconciliations: number } }).__plannerDebug;
      return debug !== undefined && debug.sseReconciliations >= 1;
    },
    undefined,
    { timeout: WAIT_MS },
  );
  await page.waitForSelector(readySelector, { timeout: WAIT_MS });
  return page;
}

/** The item before it stays in the page while it leaves, with its old text and buttons. */
export const REVIEW_FRONT = '[data-deck-item]:not([data-deck-leaving])';
export const reviewFront = (page: Page) => page.locator(REVIEW_FRONT);

/** Review ignores a press in the first 150 ms of a card. Call this when the card shows, before the press. */
export const reviewTakesPresses = (page: Page) => page.waitForTimeout(200);

export async function startReviewNew(page: Page): Promise<void> {
  const start = reviewFront(page).locator('[data-review-return="new"]');
  await start.waitFor({ timeout: WAIT_MS });
  await reviewTakesPresses(page);
  await start.click({ timeout: WAIT_MS });
  await page.locator('[data-review-empty]').waitFor({ state: 'detached', timeout: WAIT_MS });
}

export async function openReviewPass(context: BrowserContext, server: ServerHandle, readySelector: string): Promise<Page> {
  const page = await openPage(context, server, '#/review', '[data-review-return="new"]');
  await startReviewNew(page);
  await page.waitForSelector(readySelector, { timeout: WAIT_MS });
  return page;
}

export async function openStatusGroup(page: Page, key: string): Promise<void> {
  const group = `[data-bucket-key="${key}"]`;
  await page.waitForSelector(group, { timeout: WAIT_MS });
  if ((await page.getAttribute(group, 'open')) === null) await page.click(`${group} > summary`);
  await page.waitForFunction(
    (selector) => (document.querySelector(selector) as HTMLDetailsElement | null)?.open === true,
    group,
    { timeout: WAIT_MS },
  );
}

export async function captureSuccess(page: Page, name: string): Promise<void> {
  const output = process.env.REGULAR_STAFF_UI_PROOF_DIR;
  if (!output) return;
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: join(output, name.split('/').pop()!), fullPage: true, animations: 'disabled' });
}

export async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async (timeout) => {
    const deadline = performance.now() + timeout;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    for (;;) {
      const running = document.getAnimations().filter((animation) =>
        animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
      if (running.length === 0) break;
      if (performance.now() > deadline) throw new Error(`${running.length} animations were still running.`);
      const finished = Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
      const late = new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, deadline - performance.now())));
      await Promise.race([finished, late]);
      await frame();
    }
    await frame();
  }, WAIT_MS);
}

/**
 * The body is read only when the check fails: it can be gone once the page moves on, so reading
 * it on success would fail a passing check.
 */
export async function expectResponse<T>(
  actual: T,
  expected: T,
  response: { text(): Promise<string> },
): Promise<void> {
  if (Object.is(actual, expected)) return;
  expect(actual, await response.text().catch((error: unknown) => String(error))).toBe(expected);
}
