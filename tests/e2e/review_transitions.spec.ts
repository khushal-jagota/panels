import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  api,
  cli,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openPage,
  REVIEW_FRONT as FRONT,
  reviewFront,
  openReviewPass,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const FRONT_SKIP = '[data-review-phone-line] button, [data-stage-top-line] button';

async function waitingMessages(server: ServerHandle, count: number, managerTitle?: string): Promise<void> {
  const project = await api.post(server, '/api/projects', { name: 'Transitions' });
  const manager = managerTitle
    ? { kind: 'manager', id: String((await api.post(server, '/api/managers', { title: managerTitle, project_id: project.id })).id) }
    : { kind: 'chief', id: 'chief' };
  for (let index = 1; index <= count; index += 1) {
    const ticket = await api.post(server, '/api/tickets', {
      title: `Ticket ${index}`,
      worker_type: 'coding',
      brief: 'Approved task.',
      project_id: project.id,
      manager,
    });
    const conversation = `transition-${index}`;
    await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, {
      decision: 'approve', field: 'brief',
      next_ceiling: 'needs_what_changes',
      next_holder: { kind: 'owner', id: 'owner' },
    });
    await post(server, `/api/test/signals/${conversation}/start`);
    await post(server, `/api/test/signals/${conversation}/finish`);
    await bindConversation(server, 'ticket', String(ticket.id), conversation);
    await connectedMessage(server, conversation, ticketPrincipal(String(ticket.id)), `Question ${index}?`);
  }
}

test('test_review_next_card_arrives_at_its_final_size_on_phone', async ({ signalServer, newContext }) => {
  test.setTimeout(120_000);
  const server = signalServer;
  await waitingMessages(server, 2, 'Harbour Planning');
  const context = await newContext();
  await context.route(/\/api\/conversation\//, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 390, height: 844 });
  // The phone's layout draws the card again, and a Skip covers only the messages that the card has shown.
  await page.locator('[data-review-phone-line]').waitFor();
  await reviewFront(page).locator('[data-review-card][data-review-loaded="true"]').waitFor();
  await settleAnimations(page);
  await page.evaluate(() => {
    const w = window as unknown as { __arrive: Array<{ shown: boolean; height: number; top: number; barInset: number; barTop: number; gap: number }>; __stop: boolean };
    w.__arrive = [];
    w.__stop = false;
    const tick = () => {
      for (const node of document.querySelectorAll('[data-deck-item]')) {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        const bar = node.querySelector('[data-review-top-decisions]')!.getBoundingClientRect();
        const facts = node.querySelector('[data-page-facts]')!.getBoundingClientRect();
        w.__arrive.push({
          shown: style.visibility !== 'hidden' && Number(style.opacity) > 0,
          height: box.height,
          top: box.top,
          barInset: box.right - bar.right, barTop: bar.top, gap: bar.left - facts.right,
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator(FRONT_SKIP, { hasText: /^Skip$/ }).first().click();
  await reviewFront(page).locator('[data-review-card][data-review-loaded="true"]').waitFor();
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __arrive: Array<{ shown: boolean; height: number; top: number; barInset: number; barTop: number; gap: number }>; __stop: boolean };
    w.__stop = true;
    return w.__arrive;
  });
  const settled = frames.at(-1)!;
  const seen = frames.filter((frame) => frame.shown);
  expect(seen.length, 'the card is shown over several frames').toBeGreaterThan(5);
  for (const frame of seen) {
    expect(frame.height, 'the card is shown only at the height it keeps').toBeCloseTo(settled.height, 0);
    expect(frame.top, 'the card is shown only at the top it keeps').toBeCloseTo(settled.top, 0);
    expect(frame.barInset, 'the top bar moves with its card').toBeCloseTo(settled.barInset, 1);
    expect(frame.barTop).toBeCloseTo(settled.barTop, 1);
    expect(frame.gap).toBeGreaterThanOrEqual(0);
  }
  const place = page.locator(`${FRONT} [data-page-facts]`);
  await expect(place).toHaveText('Harbour Planning');
  expect(await place.evaluate((node) => node.scrollWidth <= node.clientWidth), 'the Manager is not cut short').toBe(true);
});

/** It presses its own button all the time. */
const MADE_PAGE = `<h1><b data-panels-text="new"></b> new</h1><p id="cards"></p>
<button data-regular-staff="review-new">Review new</button><button data-panels="review-skipped">Review skipped</button>
<div data-panels="message" style="min-height:84px;background:orange;color:purple;font:24px serif"></div>
<script>
  addEventListener('review', ({ detail }) => {
    cards.textContent = detail.cards.map(({ title, skipped }) => title + (skipped ? ', skipped' : '')).join();
    const manager = detail.staff.find(one => one.id !== 'chief');
    if (manager) cards.dataset.portrait = manager.name + ':' + manager.face;
  });
  setInterval(() => document.querySelector('button').click(), 50);
</script>`;

test('the final page of The Boss follows the queue and a real press only, and gives way to the standard page', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await waitingMessages(server, 1);
  const manager = await api.post(server, '/api/managers', { title: 'Ferns', project_id: (await api.post(server, '/api/projects', { name: 'Garden' })).id });
  const save = (html: string, charts: object[] = [], actions: object[] = []) => {
    const file = join(server.root, 'final.html');
    writeFileSync(file, html);
    return cli(server, ['review-page', 'save'], { actor: 'chief', stdin: JSON.stringify({ page: { file, message_to: ['chief', manager.id], charts, actions } }) });
  };
  const text = 'Reorganise the queue and put the items that need a decision today first.';
  await save(MADE_PAGE + '<button data-panels="queue">Reorganise queue</button>', [], [
    { name: 'queue', label: 'Reorganise queue', do: { kind: 'send_message', text } },
  ]);
  const context = await newContext();
  const page = await openPage(context, server, '#/review', '[data-review-page-state="shown"]');
  page.setDefaultTimeout(WAIT_MS);
  const made = page.locator('[data-review-page-state] iframe').contentFrame();
  await expect(made.locator('h1')).toHaveText('1 new');
  await expect(made.locator('#cards')).toHaveText('Ticket 1');
  await expect(made.getByText('Review skipped')).toBeDisabled();

  // A saved page can set the width, but the box must still look like the standard one.
  const composerStyle = (parent: string) => page.locator(`${parent} [data-composer]`).evaluate(box => {
    const { height, backgroundColor, borderColor } = getComputedStyle(box);
    const { font, color } = getComputedStyle(box.querySelector('textarea')!);
    return { height, backgroundColor, borderColor, font, color };
  });
  const switchPage = page.locator('[data-review-page-switch]');
  await switchPage.click();
  const standard = await composerStyle('[data-review-empty]');
  await switchPage.click();
  await expect.poll(() => composerStyle('[data-review-page-message]')).toEqual(standard);

  // A change of name must keep the picture in the sealed page. A change of look must replace it.
  const cards = made.locator('#cards');
  await expect(cards).toHaveAttribute('data-portrait', /^Ferns:data:image/);
  const portrait = (await cards.getAttribute('data-portrait'))!.slice('Ferns:'.length);
  await api.patch(server, `/api/managers/${manager.id}`, { title: 'New ferns' });
  await expect(cards).toHaveAttribute('data-portrait', 'New ferns:' + portrait);
  await api.patch(server, `/api/managers/${manager.id}`, { title: 'Ferns', black_and_white: true });
  await expect.poll(async () => {
    const next = await cards.getAttribute('data-portrait');
    return next?.startsWith('Ferns:data:image') && next !== 'Ferns:' + portrait;
  }).toBe(true);

  await page.route('**/buttons/queue/press', (route) => route.fulfill({ json: { done: 'Sent', what: text, opens_chat: true } }), { times: 1 });
  await made.getByText('Reorganise queue').click();
  const mark = page.locator('[data-action-box="done"]');
  await expect(mark).toHaveText('Sent');
  await expect(mark.locator('svg')).toBeVisible();
  await expect(mark).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await page.getByLabel('Message to: The Boss').click();
  await page.getByRole('menuitemradio', { name: 'Ferns' }).click();
  await page.getByRole('textbox', { name: 'Message Ferns' }).fill('Water them.');
  const sent = page.waitForResponse((answer) => answer.request().method() === 'POST' && answer.url().includes(`/managers/${manager.id}/`));
  await page.getByLabel('Send message to Ferns').click();
  expect((await sent).ok()).toBe(true);

  await made.getByText('Review new').click();
  await reviewFront(page).locator('[data-review-card][data-review-loaded="true"]').waitFor();
  await page.waitForTimeout(800);
  const queue = /\/api\/review\/queue|\/api\/resource-body\?key=%2Fapi%2Freview%2Fqueue/;
  await context.route(queue, (route) => route.abort());
  await page.locator('[data-stage-top-line] button', { hasText: /^Skip$/ }).first().click();
  await expect(reviewFront(page).locator('[data-review-final-status]')).toContainText('Unavailable', { timeout: 30_000 });
  const refresh = page.locator('[data-review-refresh]');
  await expect(refresh).toBeVisible();
  await context.unroute(queue);
  // The page can repair itself before the press, and the button then goes.
  await refresh.click().catch(() => expect(refresh).toHaveCount(0));
  await expect(made.locator('#cards')).toHaveText('Ticket 1, skipped');
  await expect(made.getByText('Review new')).toBeDisabled();

  // Reload only the frame. The new document needs all portraits before the next update.
  const current = await cards.getAttribute('data-portrait');
  const frame = await (await cards.elementHandle()).ownerFrame();
  const reloaded = page.waitForEvent('framenavigated', next => next === frame);
  await cards.evaluate(() => location.reload());
  await reloaded;
  await expect(cards).toHaveAttribute('data-portrait', current!);

  // A figure stands in its sentence as wide as its number, and the HTML does not learn the number.
  const measure = await cli(server, ['measure', 'create'], { stdin: JSON.stringify({ project_id: manager.project_id, name: 'Visits', unit: '', origin: 'manual', kind: 'period_count', timezone: 'UTC', period: 'day' }) });
  const visits = String(measure.id ?? measure.measure?.id);
  const add = (delta: number) => api.post(server, `/api/measures/${visits}/manual-writes`, { request_id: `visits-${delta}`, date: '2026-07-04', expected_definition_revision: 1, basis: 'date', operation: 'increment', delta });
  await add(12);
  await save(MADE_PAGE + '<p>We had <b data-regular-staff="figure" data-chart="visits"></b> visits.</p>', [{ type: 'chart', id: 'visits', kind: 'number', measure_id: visits }]);
  const figure = page.locator('[data-review-page-charts] [data-chart-id="visits"]');
  const place = made.locator('[data-chart="visits"]');
  const right = async () => {
    const [drawn, kept] = [await figure.boundingBox(), await place.boundingBox()];
    return drawn && kept ? Math.abs(drawn.x + drawn.width - kept.x - kept.width) : 99;
  };
  await expect(figure).toContainText('12');
  await expect.poll(right).toBeLessThan(2);
  await add(98_000);
  await expect(figure).toContainText('98,012');
  await expect.poll(right).toBeLessThan(2);
  expect(await made.locator('body').innerText()).not.toMatch(/98|12/);

  // A long message in a low window must leave both return buttons whole. Only real layout can show it.
  await save(readFileSync(join(import.meta.dirname, '../../server/managers/review_page_cli/standard_page.html'), 'utf8'));
  await expect(made.locator('#lead')).toHaveText('1 skipped.');
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1200, height: 500 });
  const message = page.locator('[data-review-page-message]');
  const recipient = page.getByRole('button', { name: /^Message to:/ });
  await message.getByRole('textbox').fill(Array.from({ length: 6 }, (_, line) => `Line ${line + 1}`).join('\n'));
  await expect.poll(async () => (await message.boundingBox())!.height).toBeGreaterThan(100);
  await settleAnimations(page);
  await captureSuccess(page, 'review-saved-page-low-window.png');
  await expect.poll(async () => {
    const choice = (await recipient.boundingBox())!;
    return (await message.boundingBox())!.y - choice.y - choice.height;
  }).toBeGreaterThanOrEqual(0);
  for (const name of ['Review new', 'Review skipped'])
    await expect.poll(async () => {
      const [button, box] = [(await made.getByRole('button', { name }).boundingBox())!, (await recipient.boundingBox())!];
      return box.y - button.y - button.height;
    }, { message: `${name} stands above the recipient` }).toBeGreaterThanOrEqual(0);
  await made.getByRole('button', { name: 'Review skipped' }).click();
  await reviewFront(page).locator('[data-review-card][data-review-loaded="true"]').waitFor();
  await page.setViewportSize(size);
  await page.reload();
  await expect(made.locator('#lead')).toHaveText('1 skipped.');

  // A row that can shrink hides its height, and its content then runs under the next row.
  await save('<style>body{display:grid;grid-template-rows:minmax(0,1fr) auto}</style><main><button data-panels="review-new">Review new</button><button data-panels="review-skipped">Review skipped</button><div style="height:600px"></div></main><footer style="height:500px"></footer>');
  await expect(page.locator('[data-review-page-state="is too tall for this window"]')).toBeVisible();
  await save('<button data-panels="review-new">Review new</button>');
  await expect(page.locator('[data-review-page-state="does not show review-skipped"] [data-review-return="skipped"]')).toBeVisible();
});
