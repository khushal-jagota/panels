/**
 * Risk: a message with a file stops when its page closes or reloads, and every message after it
 * waits forever.
 */
import type { Page } from '@playwright/test';
import { bindConversation, expect, openPage, reviewTakesPresses, test, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { getJson, openConversationLayer, post } from './support/conversation.ts';
import { keepHttpRequests } from './support/live_socket.ts';

const BYTES = '**/api/conversation/attachment-uploads/*/bytes';
const ARRIVAL_MS = 30_000;

function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>(done => { open = done; });
  return { opened, open };
}

async function chiefPage(server: ServerHandle, context: Parameters<typeof openPage>[0], conversation: string): Promise<Page> {
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'agent', 'manager_chief', conversation);
  await post(server, `/api/test/signals/${conversation}/finish`);
  const page = await openPage(context, server, '#/workspace/chief-of-staff', '[data-conversation-input]');
  page.setDefaultTimeout(WAIT_MS);
  return page;
}

type Send = { words: string; fate: string | null };
function watchSends(page: Page): Send[] {
  const sends: Send[] = [];
  const asked = new Map<object, Send>();
  page.on('request', request => {
    if (request.method() !== 'POST' || !/\/conversation\/send$/.test(request.url())) return;
    const body = request.postDataJSON() as { content: { piece: string; text?: string }[] };
    const send = { words: body.content.flatMap(piece => piece.piece === 'text' ? [piece.text!] : [`[${piece.piece}]`]).join(' '), fate: null };
    sends.push(send);
    asked.set(request, send);
  });
  page.on('response', async response => {
    const send = asked.get(response.request());
    if (send) send.fate = response.ok() ? String((await response.json().catch(() => ({}))).fate) : `HTTP ${response.status()}`;
  });
  return sends;
}

async function heldBytes(page: Page, until: Promise<void>): Promise<{ held: Promise<void>; transfers: () => number }> {
  const first = gate();
  let transfers = 0;
  await page.route(BYTES, async route => {
    transfers += 1;
    first.open();
    await until;
    await route.continue().catch(() => undefined);
  });
  return { held: first.opened, transfers: () => transfers };
}

async function attach(page: Page, name: string): Promise<void> {
  const surface = page.locator('[data-conversation-input]').locator('xpath=ancestor::*[@data-composer-attachment-surface][1]');
  await surface.locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.alloc(40_000, 3) });
}

async function send(page: Page, words: string): Promise<void> {
  const field = page.locator('[data-conversation-input]');
  await field.fill(words);
  await field.press('Enter');
  await expect(field).toHaveValue('');
}

/** Check the entire sequence so a retry cannot send a message twice. */
async function expectTaken(sends: Send[], expected: string[]): Promise<void> {
  await expect.poll(() => sends, { timeout: ARRIVAL_MS }).toEqual(
    expected.map(words => ({ words, fate: expect.stringMatching(/^(accepted|queued|started|injected)$/) }))
  );
}

function message(page: Page, words: string) {
  return page.locator('article[data-conversation-outgoing]', { hasText: words });
}

test('a reload mid-upload resumes it', async ({ signalServer, newContext }) => {
  const context = await newContext();
  const path = '/api/conversation/conversations/reload';
  const opening = gate();
  const held = gate();
  let delayTranscript = false;
  await keepHttpRequests(context, async () => {
    if (!delayTranscript) return;
    opening.open();
    await held.opened;
  });
  const page = await chiefPage(signalServer, context, 'reload');
  const sends = watchSends(page);
  const reloaded = gate();
  const bytes = await heldBytes(page, reloaded.opened);
  const cut: string[] = [];
  page.on('requestfailed', request => { if (/\/bytes$/.test(request.url())) cut.push(request.failure()?.errorText ?? 'failed'); });
  await attach(page, 'reload.png');
  await send(page, 'R1 with a file');
  await send(page, 'R2 words');
  await send(page, 'R3 more words');
  await bytes.held;
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  reloaded.open();
  await expectTaken(sends, ['R1 with a file [attachment_upload]', 'R2 words', 'R3 more words']);
  expect(cut.length, 'the reload cut the first transfer').toBeGreaterThan(0);
  expect(bytes.transfers(), 'the file was sent again after the reload').toBeGreaterThan(1);
  await page.screenshot({ path: test.info().outputPath('reload-arrived.png') });

  await page.locator('[data-conversation-send-mode-trigger]').click();
  await page.locator('[data-conversation-send-mode-choice="queue"]').click();
  const buffer = Buffer.from('Keep every byte.');
  await page.locator('[data-conversation-file-input]').setInputFiles({ name: 'map.txt', mimeType: 'text/plain', buffer });
  delayTranscript = true;
  await page.route('**/api/managers/chief/conversation/send', async route => {
    await opening.opened;
    await route.continue();
  }, { times: 1 });
  await send(page, 'Trail map');
  await expect.poll(async () => (await getJson(signalServer, path)).held_prompts[0]?.held_prompt_id).toBeTruthy();
  delayTranscript = false;
  held.open();
  const row = page.locator('[data-conversation-held-row]').filter({ hasText: 'map.txt' });
  await expect(row).toContainText('Trail map');
  await row.locator('button.chat-qrow-txt').click();
  const withdrawn = gate();
  const release = gate();
  await page.route('**/held-prompts/*', async route => {
    const response = await route.fetch();
    expect(await response.json()).toEqual({ discarded: true });
    withdrawn.open();
    await release.opened;
    await route.abort().catch(() => undefined);
  }, { times: 1 });
  await row.locator('.chat-qrow-acts [data-conversation-held-edit]').click();
  await withdrawn.opened;
  try { await page.reload(); } finally { release.open(); }
  await expect(page.locator('[data-conversation-input]')).toHaveValue('Trail map');
  await send(page, 'New trail map');
  await expect.poll(async () => (await getJson(signalServer, path)).held_prompts.length).toBe(1);
  await post(signalServer, '/api/test/signals/reload/finish');
  const delivered = async () => (await getJson(signalServer, path + '/history?limit=100')).events.filter(
    (event: { kind: string; payload: { content?: { text?: string }[] } }) =>
      event.kind === 'prompt' && event.payload.content?.some(part => part.text === 'New trail map'));
  await expect.poll(async () => (await delivered()).length).toBe(1);
  const [, file] = (await delivered())[0].payload.content;
  expect(file.file_name).toBe('map.txt');
  const downloaded = await page.request.get(signalServer.base + path + '/files/' + file.stored_file_id);
  expect(await downloaded.body()).toEqual(buffer);
});

test('a dropped upload connection retries', async ({ signalServer, newContext }) => {
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await chiefPage(signalServer, context, 'dropped');
  const sends = watchSends(page);
  let drops = 0;
  await page.route(BYTES, async route => {
    if (drops++ === 0) await route.abort('connectionreset');
    else await route.continue();
  });
  await attach(page, 'dropped.png');
  await send(page, 'D1 with a file');
  await send(page, 'D2 words');
  await expectTaken(sends, ['D1 with a file [attachment_upload]', 'D2 words']);
  expect(drops).toBeGreaterThanOrEqual(2);
});

test('a Review reply whose file is gone can be tried and edited from the thread', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'review-gone');
  await page.route(BYTES, route => route.abort('connectionreset'));
  await page.goto(`${signalServer.base}/#/review`);
  const chief = page.locator('[data-review-staff-message]');
  await expect(chief.locator('[data-conversation-add]')).toBeEnabled();
  await chief.locator('input[type=file]').setInputFiles({ name: 'gone.png', mimeType: 'image/png', buffer: Buffer.alloc(40_000, 3) });
  await expect(chief.locator('.chat-att')).toHaveCount(1);
  await chief.locator('[data-review-reply]').fill('V1 from Review with a file');
  await reviewTakesPresses(page);
  await chief.locator('[data-review-send]').click();
  await expect(chief.locator('[data-review-sent-line]', { hasText: 'V1 from Review' })).toBeVisible();
  // Remove just the saved bytes, leaving the waiting reply and its name intact.
  await page.evaluate(() => new Promise<void>((done, fail) => {
    const request = indexedDB.open('panels-web-outbox');
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('items', 'readwrite');
      const store = tx.objectStore('items');
      const keys = store.getAllKeys();
      keys.onsuccess = () => { for (const key of keys.result) if (String(key).includes(':file:')) store.delete(key); };
      tx.oncomplete = () => { db.close(); done(); };
      tx.onabort = () => fail(tx.error);
    };
  }));
  await page.goto(`${signalServer.base}/#/workspace/chief-of-staff`);
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  if (await page.locator('[data-conversation-expand]').isVisible()) await openConversationLayer(page);
  const reply = message(page, 'V1 from Review with a file');
  await reply.locator('[data-conversation-upload-retry]').click();
  await expect(reply).toContainText('The file has to be selected again');
  await page.screenshot({ path: test.info().outputPath('review-reply-try-again.png') });
  await reply.locator('[data-conversation-message-more]').click();
  await page.locator('[data-conversation-upload-edit]').click();
  await expect(page.locator('[data-conversation-input]')).toHaveValue('V1 from Review with a file');
  await expect(page.getByText('Select gone.png again before sending.')).toBeVisible();
  await expect(reply).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('review-reply-edit.png') });
});

test('a file attached while the pane loads is accepted', async ({ signalServer, newContext }) => {
  await post(signalServer, '/api/test/signals/loading/start');
  await bindConversation(signalServer, 'agent', 'manager_chief', 'loading');
  await post(signalServer, '/api/test/signals/loading/finish');
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT_MS);
  const sends = watchSends(page);
  const read = '**/api/conversation/conversations/loading';
  const reservation = page.waitForResponse('**/api/conversation/attachment-uploads');
  await page.route(read, async route => {
    await reservation;
    await route.continue();
  });
  const pendingRead = page.waitForRequest(read);
  await page.goto(`${signalServer.base}/#/workspace/chief-of-staff`);
  await pendingRead;
  await attach(page, 'early.png');
  const response = await reservation;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON().destination.expected_conversation_id).toBeNull();
  await send(page, 'E1 attached while loading');
  await expectTaken(sends, ['E1 attached while loading [attachment_upload]']);
});

test('Review and the conversation share one line', async ({ signalServer, newContext }) => {
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await chiefPage(signalServer, context, 'shared');
  const sends = watchSends(page);
  const replied = gate();
  await heldBytes(page, replied.opened);
  await attach(page, 'shared.png');
  await send(page, 'S1 from the conversation with a file');
  await page.goto(`${signalServer.base}/#/review`);
  const chief = page.locator('[data-review-staff-message]');
  await chief.waitFor();
  await expect(chief.locator('[data-review-sent-line]', { hasText: 'S1 from the conversation' })).toHaveAttribute('data-review-sent-line-state', 'waiting');
  await page.screenshot({ path: test.info().outputPath('review-shows-line.png') });
  await chief.locator('[data-review-reply]').fill('S2 from Review');
  await reviewTakesPresses(page);
  await chief.locator('[data-review-send]').click();
  await expect(chief.locator('[data-review-sent-line]', { hasText: 'S2 from Review' })).toBeVisible();
  replied.open();
  await expectTaken(sends, ['S1 from the conversation with a file [attachment_upload]', 'S2 from Review']);
});
