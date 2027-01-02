/**
 * Risk: a placeholder view first makes the real view arrive as a move, so both copies stand on
 * screen together.
 */
import { mkdirSync } from 'node:fs';
import {
  api,
  decide,
  captureSuccess,
  expect,
  openPage,
  proposeAsWorker,
  reviewTakesPresses,
  settleAnimations,
  startReviewNew,
  test,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';

async function waitingTicket(server: ServerHandle, projectId: string, title: string): Promise<void> {
  const ticket = await api.post(server, '/api/tickets', {
    title,
    worker_type: 'coding',
    brief: 'Approved task.',
    project_id: projectId,
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(ticket.id);
  await decide(server, id, `approve-brief-${id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await proposeAsWorker(server, id, Array.from({ length: 40 }, (_, line) => `Line ${line}.`).join('\n\n'));
}

const QUEUE_READ = /resource-body\?key=%2Fapi%2Freview%2Fqueue/;
const CARD_READ = /resource-body\?key=%2Fapi%2Ftickets%2F[^&]*%2Fworkspace/;

type Shown = { items: number; ready: boolean };

const RECORD = () => {
  const frames: Shown[] = [];
  (window as unknown as { __shown: Shown[] }).__shown = frames;
  const tick = () => {
    frames.push({
      items: document.querySelectorAll('[data-screen="review"] [data-deck-item]').length,
      ready: document.querySelector('[data-screen="review"] [data-deck-item]') !== null,
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

for (const queue of ['empty', 'items'] as const) {
  for (const entry of ['from another page'] as const) {
    test(`test_review_opens_once_${queue}_${entry.replace(/ /g, '_')}`, async ({ railServer, newContext }) => {
      const server = railServer;
      if (queue === 'items') {
        const project = await api.post(server, '/api/projects', { name: 'Open once' });
        await waitingTicket(server, String(project.id), 'Card A');
        await waitingTicket(server, String(project.id), 'Card B');
      }
      const context = await newContext();
      await context.addInitScript(RECORD);
      let cardRead = false;
      context.on('requestfinished', (request) => { if (CARD_READ.test(request.url())) cardRead = true; });
      const page = await openPage(context, server, '#/usage', 'body');
      page.setDefaultTimeout(WAIT_MS);
      await page.evaluate(() => { (window as unknown as { __shown: Shown[] }).__shown.length = 0; });
      const review = page.locator('a[data-screen="review"]:visible');
      // Risk: a press waits for the server, though the app already holds the queue and the first card.
      let answer = () => {};
      if (queue === 'items') {
        await expect.poll(() => cardRead).toBe(true);
        const answered = new Promise<void>((resolve) => { answer = resolve; });
        for (const read of [CARD_READ, QUEUE_READ]) await context.route(read, async (route) => { await answered; await route.continue(); });
      }
      await review.click();
      await page.waitForSelector('[data-screen="review"] [data-deck-item]');
      const frames = process.env.FRAMES_DIR ? `${process.env.FRAMES_DIR}/${queue}-${entry.replace(/ /g, '-')}` : null;
      if (frames) mkdirSync(frames, { recursive: true });
      for (let step = 0; step < (frames ? 8 : 0); step += 1) {
        await page.screenshot({ path: `${frames}/${step}.png` });
        await page.waitForTimeout(40);
      }
      const finalCount = page.locator(`[data-screen="review"] [data-review-final-count="${queue === 'items' ? 2 : 0}"]`);
      await expect(finalCount.first()).toBeVisible();
      await settleAnimations(page);
      const recorded = await page.evaluate(() => (window as unknown as { __shown: Shown[] }).__shown);
      expect(recorded.some((frame) => frame.ready), 'the screen is drawn').toBe(true);
      expect(Math.max(...recorded.map((frame) => frame.items)), 'one deck item on every frame').toBe(1);
      if (queue === 'items') {
        await captureSuccess(page, 'review-summary-desktop.png');
        await startReviewNew(page);
        await expect(page.locator('[data-review-ticket-card] [data-review-item-type="proposal"]')).toBeVisible();
        answer();

        // Risk: Review forgets the card, or draws the summary first and moves to the card.
        await settleAnimations(page);
        const scroll = page.locator('[data-deck-scroll]');
        const title = await page.locator('.review-ticket-title').innerText();
        await scroll.evaluate((node) => { node.scrollTop = 300; });
        await page.keyboard.press('ControlOrMeta+o');
        await expect(scroll).toHaveCount(0);
        await page.evaluate(() => { (window as unknown as { __shown: Shown[] }).__shown.length = 0; });
        await page.goBack();
        await expect(page.locator('.review-ticket-title')).toHaveText(title);
        await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(300);
        const returned = await page.evaluate(() => (window as unknown as { __shown: Shown[] }).__shown);
        expect(Math.max(...returned.map((frame) => frame.items)), 'the card alone on every frame').toBe(1);

        // Risk: ↑ and ↓ leave the page before the person went to the sidebar, or the walk there loses the card.
        const inSidebar = () => page.evaluate(() => document.activeElement!.closest('.workspace-rail, [data-stage-bottom-card]') !== null);
        await page.keyboard.press('ArrowDown');
        await expect(page.locator('.review-ticket-title')).toHaveText(title);
        expect(await inSidebar()).toBe(false);
        await page.keyboard.press('ArrowLeft');
        await expect.poll(inSidebar).toBe(true);
        await page.keyboard.press('Home');
        await expect(page).not.toHaveURL(/#\/review/);
        await page.keyboard.press('Escape');
        await expect(page.locator('.review-ticket-title')).toHaveText(title);
        expect(await inSidebar()).toBe(false);

        // Risk: a shortcut opens Review, but Enter and the arrows still work on the row in the sidebar.
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Home');
        await expect(page).not.toHaveURL(/#\/review/);
        await page.keyboard.press('ControlOrMeta+i');
        await expect(page.locator('.review-ticket-title')).toHaveText(title);
        expect(await inSidebar()).toBe(false);

        // The sidebar button opens the summary even when Back would restore a card.
        await reviewTakesPresses(page);
        await page.keyboard.press('ControlOrMeta+o');
        await expect(scroll).toHaveCount(0);
        await review.click();
        await expect(finalCount.first()).toBeVisible();
        await startReviewNew(page);
        await expect(page.locator('.review-ticket-title')).toHaveText(title);
        await review.click();
        await expect(finalCount.first()).toBeVisible();
      }
    });
  }
}
