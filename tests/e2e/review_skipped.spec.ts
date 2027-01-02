import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { api, decide, bindConversation, captureSuccess, connectedMessage, expect, openReviewPass, reviewTakesPresses, REVIEW_FRONT as FRONT, restartServer, reviewFront, settleAnimations, startReviewNew, test, ticketPrincipal, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { post } from './support/conversation.ts';
import { keepHttpRequests } from './support/live_socket.ts';

const CARD = `${FRONT} [data-review-ticket-card]`;
const TOP_LINE = '[data-stage-top-line]';
const SHOTS = process.env.REVIEW_SKIPPED_SHOTS;

function seamColour(page: Page): Promise<string | null> {
  return page.evaluate(() => (document.querySelector('[data-seams-layer="tint"] .stage-seam-sheet') as HTMLElement | null)?.dataset.seamColour ?? null);
}

async function waitingMessages(server: ServerHandle, count: number): Promise<string[]> {
  const project = await api.post(server, '/api/projects', { name: 'Skipped' });
  const principals: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const ticket = await api.post(server, '/api/tickets', {
      title: `Ticket ${index}`, worker_type: 'coding', brief: 'Approved task.', project_id: project.id,
      manager: { kind: 'chief', id: 'chief' },
    });
    const conversation = `skipped-${index}`;
    await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, { decision: 'approve', field: 'brief', next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' } });
    await post(server, `/api/test/signals/${conversation}/start`);
    await post(server, `/api/test/signals/${conversation}/finish`);
    await bindConversation(server, 'ticket', String(ticket.id), conversation);
    await connectedMessage(server, conversation, ticketPrincipal(String(ticket.id)), `Question ${index}?`);
    principals.push(String(ticket.id));
  }
  return principals;
}

test('test_a_skip_survives_a_reload_and_is_reviewed_on_purpose', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const tickets = await waitingMessages(server, 3);
  const context = await newContext();
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = () => page.locator(`${CARD} .review-ticket-title`).first();
  const shot = async (name: string) => { if (SHOTS) await page.waitForTimeout(1200); if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
  const skip = async () => { const was = await title().textContent(); await reviewTakesPresses(page); await page.keyboard.press('ArrowRight'); await expect(title()).not.toHaveText(was ?? ''); };

  const text = async () => ((await title().textContent()) ?? '').trim();
  const first = await text();
  await expect(page.locator('[data-review-pass]')).toHaveCount(0);
  await skip();
  const second = await text();
  expect(second).not.toBe(first);
  await expect(page.locator('[data-review-pass]')).toHaveCount(0);
  await captureSuccess(page, 'review-skipped-stage-top-line.png');
  await shot('1-skipped-no-band-button');

  // Risk: a skip waits under a name that ends with the server process, so a restart strands it. Only
  // a real restart gives the names that a device meets after each update.
  await page.route('**/api/review-skips', (route) => route.abort());
  await skip();
  const third = await text();
  expect([first, second]).not.toContain(third);
  await page.goto('about:blank');
  await page.unroute('**/api/review-skips');
  await restartServer(server);
  await page.goto(`${server.base}/#/review`);
  await expect(reviewFront(page).locator('[data-review-final-status]')).toContainText('1 new, 2 skipped');
  await expect.poll(async () => (await api.get(server, '/api/review-skips')).entries.length, { timeout: WAIT_MS }).toBe(2);
  await startReviewNew(page);
  await expect(title()).toHaveText(third);
  await reviewTakesPresses(page);
  await page.keyboard.press('ArrowRight');
  await expect(reviewFront(page).locator('[data-review-return="skipped"]')).toBeVisible();
  await expect(reviewFront(page).locator('[data-review-final-status]')).toContainText('3 skipped');
  await expect(reviewFront(page).locator('[data-review-return="new"]')).toHaveCount(0);
  await expect.poll(() => seamColour(page)).toBe('colour-steel-deep');
  await shot('2-final-only-skipped');

  await page.reload();
  await expect(reviewFront(page).locator('[data-review-return="skipped"]')).toBeVisible();
  await reviewTakesPresses(page);
  await reviewFront(page).locator('[data-review-return="skipped"]').click();
  await expect(title()).toBeVisible();
  await expect(page.locator('[data-review-pass]')).toHaveCount(0);
  await shot('3-skipped-pass');

  const changed = Number(first.replace('Ticket ', ''));
  await connectedMessage(server, `skipped-${changed}`, ticketPrincipal(tickets[changed - 1]), 'A second question?');
  await page.goto(`${server.base}/#/review`);
  await page.reload();
  await startReviewNew(page);
  await expect(title()).toHaveText(first);
  await shot('4-changed-item-is-new-again');

  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Review skipped');
  await page.keyboard.press('Enter');
  await expect(page.locator(`${TOP_LINE} [data-review-pass]`).first()).toHaveText('Review new');
  await expect(title()).not.toHaveText(first);
  await shot('5-skipped-pass-band-button');
  // A key in the first moment of a card does nothing, because it was meant for what stood there before.
  await settleAnimations(page);
  await page.keyboard.press('ArrowRight');
  await expect(title()).not.toHaveText(first);
  await settleAnimations(page);
  await page.keyboard.press('ArrowRight');
  await expect(reviewFront(page).locator('[data-review-final-status]')).toContainText('1 new, 2 skipped');
  await expect(reviewFront(page).locator('[data-review-return="new"]')).toHaveAccessibleName('Review new');
  await expect(reviewFront(page).locator('[data-review-return="skipped"]')).toHaveText('Review skipped');
  await expect.poll(() => seamColour(page)).toBe('colour-steel-lit');
  await shot('6-final-both-buttons');
  // Risk: a long message in a low window takes the room of the return buttons. Only real layout can show it.
  await page.setViewportSize({ width: 1200, height: 500 });
  const message = reviewFront(page).locator('[data-review-reply]');
  await message.fill(Array.from({ length: 6 }, (_, line) => `Line ${line + 1}`).join('\n'));
  await expect.poll(async () => (await message.boundingBox())!.height).toBeGreaterThan(140);
  for (const pass of ['new', 'skipped'])
    await expect(reviewFront(page).locator(`[data-review-return="${pass}"]`)).toBeInViewport({ ratio: 0.99 });
  await captureSuccess(page, 'review-final-low-window.png');
  await message.fill('');
  await page.setViewportSize({ width: 1280, height: 800 });
  await reviewFront(page).locator('[data-review-return="new"]').click();
  await expect(title()).toHaveText(first);

  const other = await context.newPage();
  await other.goto(`${server.base}/#/review`);
  await startReviewNew(other);
  await other.locator('[data-review-card][data-review-loaded="true"]').first().waitFor();
  await settleAnimations(other);
  await other.keyboard.press('ArrowRight');
  await expect(reviewFront(other).locator('[data-review-final-status]')).toContainText('3 skipped');
  await expect.poll(async () => (await api.get(server, '/api/review-skips')).entries.length, { timeout: WAIT_MS }).toBe(3);
  await expect(title()).toHaveText(first);
  await shot('7-other-tab-skip-keeps-card');
  const refresh = page.locator(TOP_LINE).locator('[data-review-refresh]');
  await expect(refresh).toBeVisible();
  await captureSuccess(page, 'review-refresh.png');
  await refresh.click();
  await expect(title()).toHaveText(first);
  await page.keyboard.press('ArrowRight');
  await expect(reviewFront(page).locator('[data-review-final-status]')).toContainText('3 skipped');
  await expect(refresh).toHaveCount(0);
});

test('test_a_skip_on_one_device_reaches_another_and_a_new_message_returns_the_card_on_both', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const tickets = await waitingMessages(server, 2);
  const open = async (options?: Parameters<typeof newContext>[0]) => {
    const page = await openReviewPass(await newContext(options), server, '[data-review-card][data-review-loaded="true"]');
    page.setDefaultTimeout(WAIT_MS);
    return page;
  };
  const phone = await open({ viewport: { width: 390, height: 820 }, hasTouch: true }), desk = await open();
  const title = (page: typeof phone) => page.locator(`${CARD} .review-ticket-title`).first();
  const first = ((await title(phone).textContent()) ?? '').trim();
  await expect(title(desk)).toHaveText(first);
  // On a phone, a finger that goes left is Skip.
  const finger = await phone.context().newCDPSession(phone);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 320, y: 300 }] });
  for (let step = 1; step <= 10; step += 1)
    await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 320 - 20 * step, y: 300 }] });
  await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(title(phone)).not.toHaveText(first);
  await expect.poll(async () => (await api.get(server, '/api/review-skips')).entries.length, { timeout: WAIT_MS }).toBe(1);
  await desk.reload();
  await startReviewNew(desk);
  await expect(title(desk)).not.toHaveText(first);

  const changed = Number(first.replace('Ticket ', ''));
  await connectedMessage(server, `skipped-${changed}`, ticketPrincipal(tickets[changed - 1]), 'Another question?');
  for (const page of [phone, desk]) {
    await page.reload();
    await startReviewNew(page);
    await expect(title(page)).toHaveText(first);
  }
});

function latestSequence(queue: { entries?: { kind: string; messages?: { conversation_id: string; latest_sequence: number | null }[] }[] }, conversation: string): number {
  for (const entry of queue.entries ?? [])
    for (const message of entry.messages ?? []) if (message.conversation_id === conversation) return message.latest_sequence ?? 0;
  return 0;
}

async function arrivesWhileOpen(page: Page, server: ServerHandle, conversation: string, ticket: string, text: string): Promise<void> {
  const before = latestSequence(await api.get(server, '/api/review/queue'), conversation);
  await page.evaluate(() => {
    const state = window as unknown as { __queueBodies?: unknown[] };
    if (state.__queueBodies) return;
    const bodies: unknown[] = [];
    state.__queueBodies = bodies;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const queueRead = url.pathname === '/api/review/queue' || (url.pathname === '/api/resource-body' && url.searchParams.get('key') === '/api/review/queue');
      if (queueRead && response.ok) void response.clone().json().then((json) => bodies.push(json.body ?? json), () => undefined);
      return response;
    };
  });
  await connectedMessage(server, conversation, ticketPrincipal(ticket), text);
  await expect.poll(async () => Math.max(0, ...(await page.evaluate(() => (window as unknown as { __queueBodies: unknown[] }).__queueBodies))
    .map((body) => latestSequence(body as Parameters<typeof latestSequence>[0], conversation))), { timeout: WAIT_MS }).toBeGreaterThan(before);
  await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0)));
}

test('test_review_actions_cover_only_the_messages_the_card_showed', async ({ serverFactory, newContext }) => {
  // The messages that waited share one card, and one that arrives in view goes below in its own. The bar under a file
  // and each card act only on what they show. Only a real browser on a real server runs the cards, the file bar
  // and the live queue read together.
  // Live arrivals need a clock that advances with the browser.
  const server = await serverFactory({ host: 'test_host', fakeNow: '' });
  const [ticket] = await waitingMessages(server, 1);
  const conversation = 'skipped-1';
  const folder = join(server.root, 'files', 'tickets', ticket, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'unseen.md'), '# Unseen proof');
  await connectedMessage(server, conversation, ticketPrincipal(ticket), `Read [the file](/files/tickets/${ticket}/artifacts/unseen.md).`);
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  const final = reviewFront(page).locator('[data-review-final-status]');

  const cards = page.locator(`${FRONT} [data-deck-part]:not([data-deck-leaving]) [data-review-card]`);
  const messages = cards.locator('[data-review-message-sequence]');
  const heading = cards.locator('[data-review-new-message]');
  // Risk: each waiting message gets a card of its own, on opening or on a way back.
  const inOneCard = async (...texts: string[]) => {
    await expect(messages).toContainText(texts);
    await expect(cards).toHaveCount(1);
    await expect(cards.locator('[data-review-reply]')).toHaveCount(1);
    await expect(cards.locator('[data-review-mark-read]')).toHaveCount(1);
    await expect(heading).toHaveCount(0);
  };
  await inOneCard('Question 1?', 'Read the file');

  // Mark read under the file finishes the card of the file. The unseen one stays.
  await page.locator('a[href*="unseen.md"]').first().click();
  const file = page.locator('[data-review-artifact]');
  await expect(file).toBeVisible();
  await arrivesWhileOpen(page, server, conversation, ticket, 'Unseen question one?');
  await expect(file).toBeVisible();
  await expect(reviewFront(page).locator('[data-review-ticket-card]')).toHaveAttribute('data-ticket-id', ticket);
  await page.locator('[data-artifact-bar] [data-review-mark-read]').click();
  await expect(file).toHaveCount(0);
  await inOneCard('Unseen question one?');

  // A newer message stands below in a card of its own, and nothing above it moves.
  const readThrough = async () => (await api.get(server, `/api/conversation/conversations/${conversation}`)).owner_read_through_sequence;
  await settleAnimations(page);
  const older = cards.filter({ hasText: 'Unseen question one?' });
  await older.locator('[data-review-reply]').fill('Half a reply');
  const top = (await older.boundingBox())!.y;
  await arrivesWhileOpen(page, server, conversation, ticket, 'Unseen question two?');
  const newer = cards.filter({ hasText: 'Unseen question two?' });
  await expect(newer.getByRole('heading', { name: 'New message' })).toBeVisible();
  await settleAnimations(page);
  expect((await older.boundingBox())!.y).toBeCloseTo(top, 0);
  await expect(newer.locator('[data-review-reply]')).toHaveValue('');
  await expect(older.locator('[data-review-mark-read]')).toBeDisabled();
  await captureSuccess(page, 'review-new-message.png');

  // Risk: a reply to the newer one finishes the older question too, or the newer one comes back.
  await newer.locator('[data-review-reply]').fill('Yes to the second.');
  await newer.locator('[data-review-send]').click();
  await expect(cards).toHaveCount(1);
  await expect(older.locator('[data-review-reply]')).toHaveValue('Half a reply');
  // Risk: the words in the box of a new message are lost when it joins the others.
  await arrivesWhileOpen(page, server, conversation, ticket, 'Seen in view?');
  await cards.filter({ hasText: 'Seen in view?' }).locator('[data-review-reply]').fill('And more');
  await expect(heading).toHaveCount(1);
  const hideAndReturn = () => page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await hideAndReturn();
  await inOneCard('Unseen question one?', 'Seen in view?');
  await expect(older.locator('[data-review-reply]')).toHaveValue('Half a reply\n\nAnd more');
  // Risk: a new message stays in its own box at the return because its reply is on its way, or that reply is lost.
  await arrivesWhileOpen(page, server, conversation, ticket, 'Answered in view?');
  let letGo!: () => void;
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const sends = `**/api/tickets/${ticket}/conversation/send`;
  await page.route(sends, async (route) => { await held; await route.continue(); });
  const answered = cards.filter({ hasText: 'Answered in view?' });
  await answered.locator('[data-review-reply]').fill('On its way.');
  await answered.locator('[data-review-send]').click();
  await expect(answered.locator('[data-review-send]')).toHaveAttribute('aria-busy', 'true');
  await hideAndReturn();
  await inOneCard('Unseen question one?', 'Seen in view?', 'Answered in view?');
  await expect(cards.locator('[data-review-sent-line]')).toContainText('On its way.');
  await expect(older.locator('[data-review-reply]')).toHaveValue('Half a reply\n\nAnd more');
  letGo();
  await expect(messages).toHaveCount(2);
  await inOneCard('Unseen question one?', 'Seen in view?');
  await expect(cards.locator('[data-review-sent-line]')).toHaveCount(0);
  await expect(older.locator('[data-review-reply]')).toHaveValue('Half a reply\n\nAnd more');
  await page.unroute(sends);
  await older.locator('[data-review-reply]').fill('');
  expect(await readThrough()).toBeLessThan(Number(await messages.first().getAttribute('data-review-message-sequence')));
  await page.locator(TOP_LINE).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(final).toHaveText('1 skipped. Nothing new.');

  // Skip under a file skips what the card showed, though closing the file makes the card read again.
  const skipUnderFile = async (behindTheFile?: string) => {
    await page.locator('a[href*="unseen.md"]').last().click();
    await expect(page.locator('[data-artifact-bar] [data-review-mark-read]')).toBeVisible();
    if (behindTheFile) {
      await arrivesWhileOpen(page, server, conversation, ticket, behindTheFile);
      await expect(cards.filter({ hasText: behindTheFile })).toHaveCount(1);
    }
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ArrowRight');
  };
  await arrivesWhileOpen(page, server, conversation, ticket, `Read [the file](/files/tickets/${ticket}/artifacts/unseen.md) again.`);
  await page.reload();
  await startReviewNew(page);
  // A new message brings the skipped ones back, and the finished one stays away.
  await inOneCard('Unseen question one?', 'Seen in view?', 'again.');
  await arrivesWhileOpen(page, server, conversation, ticket, `Read [the file](/files/tickets/${ticket}/artifacts/unseen.md) once more.`);
  await skipUnderFile();
  await expect(final).toHaveText('1 skipped. Nothing new.');
  // And a message that came in behind the file stays new.
  await reviewTakesPresses(page);
  await reviewFront(page).locator('[data-review-return="skipped"]').click();
  await inOneCard('Unseen question one?', 'Seen in view?', 'again.', 'once more.');
  await skipUnderFile('Unseen question three?');
  await expect(final).toHaveText('1 new. Ready to review.');

  // Read on its own page, the message leaves the queue, and the card still shows it on the way back.
  // Back can briefly keep the departing part in the same deck item as its replacement.
  const visibleQuestion = (text: string) => messages.getByText(text, { exact: true }).filter({ visible: true });
  const readOnItsPage = async (text: string) => {
    await startReviewNew(page);
    await expect(visibleQuestion(text)).toBeVisible();
    await page.keyboard.press('ControlOrMeta+o');
    await page.locator('[data-conversation-expand]').first().click();
    await expect.poll(async () => latestSequence(await api.get(server, '/api/review/queue'), conversation), { timeout: WAIT_MS }).toBe(0);
  };
  await readOnItsPage('Unseen question three?');
  await page.goBack();
  await expect(visibleQuestion('Unseen question three?')).toBeVisible();
  // A message that comes while another page is open joins it.
  await page.goto(`${server.base}/#/backlog`);
  await connectedMessage(server, conversation, ticketPrincipal(ticket), 'Unseen question four?');
  await page.goBack();
  await expect(messages.last()).toContainText('Unseen question four?');
  await expect(visibleQuestion('Unseen question three?')).toBeVisible();
  await expect(cards).toHaveCount(1);
  await expect(heading).toHaveCount(0);
  await arrivesWhileOpen(page, server, conversation, ticket, 'One more in view?');
  await expect(cards).toHaveCount(2);
  await page.locator(`${TOP_LINE} [data-page-actions]`).click();
  await page.locator('[data-page-action="mark-all-read"]').click();
  await expect(final).toHaveText('All clear. Nothing to review.');

  // Risk: the answers of one message end the other one too, or its card says that another device ended it.
  // The answers of large HTML go with the reply box. A small form has its own Send.
  const form = (name: string, height = 0) => `${name}?\n\n<div style="min-height:${height}px"><form data-answers><label><input type="checkbox" name="${name}" value="Yes">Yes</label><label><input type="checkbox" name="${name} later" value="Yes">Later</label></form></div>`;
  await connectedMessage(server, conversation, ticketPrincipal(ticket), form('Ferns', 480));
  await connectedMessage(server, conversation, ticketPrincipal(ticket), form('Mosses', 481));
  await startReviewNew(page);
  await inOneCard('Ferns?', 'Mosses?');
  const mosses = messages.filter({ hasText: 'Mosses?' }), ferns = messages.filter({ hasText: 'Ferns?' });
  await mosses.frameLocator('iframe').getByLabel('Yes').check();
  await expect(cards.locator('[data-composer] [data-answers-tile]')).toContainText('Mosses');
  await cards.getByRole('button', { name: 'Remove answers' }).click();
  await expect(cards.locator('[data-review-send]')).toBeDisabled();
  // Send disables before the reply box finishes shrinking. The iframe still moves with the scroll position.
  await settleAnimations(page);
  await mosses.frameLocator('iframe').getByLabel('Later').check();
  await expect(cards.locator('[data-answers-tile]')).toContainText('Mosses later');
  await cards.locator('[data-review-send]').click();
  await expect(mosses.getByText('Sent', { exact: true })).toBeVisible();
  await captureSuccess(page, 'review-answered-message.png');
  await expect(cards.locator('[data-review-ended]')).toHaveCount(0);
  await expect(cards.locator('[data-review-reply]')).toBeVisible();
  await page.reload();
  await startReviewNew(page);
  await inOneCard('Ferns?');
  await ferns.frameLocator('iframe').getByLabel('Yes').check();
  await expect(cards.locator('[data-answers-tile]')).toHaveCount(0);
  await ferns.locator('[data-chat-page]').getByRole('button', { name: 'Send' }).click();
  await expect(cards.locator('[data-review-ended]')).toContainText('You answered this.');
  await cards.locator('[data-review-leave-ended]').click();
  await expect(final).toHaveText('All clear. Nothing to review.');

  // One answer must survive a reload without clearing a second form of the same message.
  await connectedMessage(server, conversation, ticketPrincipal(ticket), form('Soil') + '\n\n' + 'Garden notes.\n\n'.repeat(40) + form('Water', 481));
  await startReviewNew(page);
  const pages = cards.locator('[data-chat-page]');
  await pages.first().frameLocator('iframe').getByLabel('Yes').check();
  await expect(cards.locator('[data-review-mark-read]')).toBeDisabled();
  await expect(pages).toHaveCount(2);
  await expect(pages.last()).not.toBeInViewport();
  await pages.first().getByRole('button', { name: 'Send' }).click();
  await expect(pages.last()).toBeInViewport();
  await expect(pages.first().getByText('Sent', { exact: true })).toBeVisible();
  await expect(cards.locator('[data-review-mark-read]')).toBeEnabled();
  await page.reload();
  await startReviewNew(page);
  await pages.last().frameLocator('iframe').getByLabel('Later').check();
  await cards.locator('[data-review-send]').click();
  await expect(final).toHaveText('All clear. Nothing to review.');

  // Finished elsewhere, the card does not come back: by a reply from another device that still waits
  // for the busy Worker, and by the backlog.
  const reply = { content: [{ piece: 'text', text: 'From the phone.' }], sender_label: 'User', mode: 'queue', sender_message_id: 'phone-reply' };
  await post(server, `/api/test/signals/${conversation}/start`);
  await connectedMessage(server, conversation, ticketPrincipal(ticket), 'Unseen question five?');
  await readOnItsPage('Unseen question five?');
  await post(server, `/api/tickets/${ticket}/conversation/send`, reply);
  expect((await api.get(server, `/api/conversation/conversations/${conversation}`)).held_prompts).toHaveLength(1);
  await page.goBack();
  await expect(final).toHaveText('All clear. Nothing to review.');
  await connectedMessage(server, conversation, ticketPrincipal(ticket), 'Unseen question six?');
  await readOnItsPage('Unseen question six?');
  await post(server, `/api/tickets/${ticket}/backlog`);
  await page.goBack();
  await expect(final).toHaveText('All clear. Nothing to review.');
});
