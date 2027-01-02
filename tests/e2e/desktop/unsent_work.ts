/** Work that a person has not sent yet: words and a picture in a chat, and a half-filled form on a page. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { ServerHandle } from '../support/server.ts';

const WORDS = 'Keep the café open until Friday ☕\nand order the ferns.';
const REASON = 'It grows in the shade, and Alex likes it.';
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAMUlEQVR42u3OQQ0AAAgEoItjCIMZ3xbOBxsBSE2/EiEhISEhISEhISEhISEhISGhSwvXJChMmAbwawAAAABJRU5ErkJggg==', 'base64');
const FORM = `<!doctype html><title>Ferns</title><h1>Which fern?</h1><form data-answers>
  <label><input type="radio" name="Fern" value="Small"> Small</label>
  <label><input type="radio" name="Fern" value="Large"> Large</label>
  <label>Reason <input name="Reason"></label>
  <label>Date <input name="Date"></label>
</form>`;

async function post(server: ServerHandle, path: string, body: object = {}): Promise<{ id?: unknown }> {
  const response = await fetch(server.base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await response.text();
  assert(response.ok, `${path}: ${text}`);
  return JSON.parse(text);
}

/** A Ticket whose agent asks a question with a page. */
export async function startChatWithPage(server: ServerHandle): Promise<string> {
  const ticket = String((await post(server, '/api/tickets', {
    worker_type: 'coding', title: 'Ferns for the studio', brief: 'Agreed brief.', manager: { kind: 'chief', id: 'chief' },
  })).id);
  const folder = join(server.root, 'files/tickets', ticket, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'ferns.html'), FORM);
  await post(server, '/api/test/signals/unsent-work/start');
  await post(server, '/api/test/connected/bind', { kind: 'ticket', id: ticket, conversation_id: 'unsent-work' });
  await post(server, '/api/test/signals/unsent-work/message', {
    kind: 'ticket', id: ticket, label: 'Proof Worker', text: `Please fill in [the fern page](/files/tickets/${ticket}/artifacts/ferns.html).`,
  });
  return ticket;
}

const toHome = (server: ServerHandle, request: IncomingMessage) => httpRequest(server.base + request.url, {
  method: request.method, headers: { ...request.headers, host: new URL(server.base).host },
});

/** The proof itself answers only for the feed of the updater. */
export function forward(server: ServerHandle, request: IncomingMessage, response: ServerResponse): void {
  const sent = toHome(server, request);
  sent.on('response', answer => { response.writeHead(answer.statusCode!, answer.headers); answer.pipe(response); });
  sent.on('error', () => response.destroy());
  response.on('close', () => sent.destroy());
  request.pipe(sent);
}

/** The screens show no conversation without the live connection. */
export function forwardLiveConnection(server: ServerHandle, peer: Server): void {
  peer.on('upgrade', (request, socket) => {
    const sent = toHome(server, request);
    sent.on('upgrade', (answer, home) => {
      const headers = answer.rawHeaders.map((value, at) => value + (at % 2 ? '\r\n' : ': ')).join('');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers}\r\n`);
      home.pipe(socket).pipe(home);
      home.on('error', () => socket.destroy());
      socket.on('error', () => home.destroy());
    });
    sent.on('response', () => socket.destroy());
    sent.on('error', () => socket.destroy());
    sent.end();
  });
}

/** A first start opens the packed screens, then loads the page again with the screens of the home. */
export async function waitForHomeScreens(page: Page, server: ServerHandle): Promise<void> {
  const script = /<script[^>]+src="([^"]+)"/.exec(await (await fetch(server.base)).text())?.[1];
  assert(script, 'The test home must serve built screens.');
  await page.waitForFunction(src => !!document.querySelector(`script[src="${src}"]`), script);
  await page.locator('html[data-regular-staff-ready]').waitFor();
}

const chat = (page: Page) => page.locator('[data-conversation-input]');

async function openTicket(page: Page, ticket: string) {
  await page.evaluate(id => { location.hash = '#/workspace/' + id; }, ticket);
  await chat(page).waitFor();
}

async function openForm(page: Page) {
  await page.locator('[data-conversation-expand]').click();
  await page.getByRole('link', { name: 'the fern page' }).click();
  return page.frameLocator('[data-file-preview-html]');
}

async function checkChat(page: Page) {
  await page.waitForFunction(() =>
    document.querySelector<HTMLImageElement>('[data-conversation-attachments] .chat-att.img img')?.naturalWidth);
  assert.deepEqual({
    words: await chat(page).inputValue(),
    pictures: await page.locator('[data-conversation-attachments] .chat-att.img img')
      .evaluateAll(images => images.map(image => [(image as HTMLImageElement).naturalWidth, (image as HTMLImageElement).naturalHeight])),
  }, { words: WORDS, pictures: [[48, 32]] });
}

export async function leaveUnsentWork(page: Page, ticket: string) {
  await openTicket(page, ticket);
  const form = await openForm(page);
  await form.getByLabel('Large').check();
  await form.getByLabel('Reason').fill(REASON);
  await page.locator('[data-answers-tile]').last().waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await chat(page).fill(WORDS);
  const choosing = page.waitForEvent('filechooser');
  await page.locator('[data-conversation-add]').last().click();
  await page.getByRole('menuitem', { name: 'File' }).click();
  await (await choosing).setFiles({ name: 'fern.png', mimeType: 'image/png', buffer: PICTURE });
  await checkChat(page);
}

export async function checkUnsentWork(page: Page, ticket: string) {
  await openTicket(page, ticket);
  await checkChat(page);
  const form = await openForm(page);
  await form.getByLabel('Reason').waitFor();
  assert.deepEqual({
    small: await form.getByLabel('Small').isChecked(), large: await form.getByLabel('Large').isChecked(),
    reason: await form.getByLabel('Reason').inputValue(), date: await form.getByLabel('Date').inputValue(),
  }, { small: false, large: true, reason: REASON, date: '' });
}
