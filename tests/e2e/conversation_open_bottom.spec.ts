/**
 * Every explicit conversation open lands at the bottom on its first visible frame and stays.
 *
 * The risk is an open that shows the thread before it is placed: a frame above the newest
 * line, a slide down to it, a reply that moves after the reveal, a scope fetch that changes
 * the thread under the reader, or "Jump to latest" flashing on. Only real layout in a browser,
 * fed by a live server's tail and pages over a slow network, shows it. Each case reads the
 * thread on every animation frame from the first frame the thread is visible, for 1.5 s, with
 * 80 ms added to every conversation request, and holds five rules:
 *
 * 1. The thread is at its bottom (within 2 px) on the first frame and every frame after.
 * 2. The bottom visible item on the first frame is the bottom visible item on the last.
 * 3. The last visible item keeps its lower edge within 2 px of its initial offset from the thread bottom.
 * 4. An idle open asks for no history page after it is revealed.
 * 5. "Jump to latest" never shows.
 *
 * An image reply on a narrow screen and running output in Full cover distinct ways a
 * transcript can grow after reveal. The return test covers saved position and lens changes.
 * Each case attaches its measured frames.
 */
import { keepHttpRequests } from './support/live_socket.ts';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import type { BrowserContext, BrowserContextOptions, Page, TestInfo } from '@playwright/test';
import { bindConversation, cli, expect, settleAnimations, test, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { chooseLens, post } from './support/conversation.ts';

type Lens = 'full' | 'focus';

type ProbeOptions = {
  windowMs: number;
  waitMs: number;
  trackKey: string | null;
  readyWhen: string | null;
};

type Frame = {
  t: number;
  visible: boolean;
  scrollTop: number | null;
  scrollHeight: number | null;
  clientHeight: number | null;
  distance: number | null;
  bottomKey: string | null;
  bottomInset: number | null;
  jump: boolean;
  entry: string | null;
  tracked: number | null;
};

type ProbeState = {
  frames: Frame[];
  done: boolean;
  failure: string | null;
  pageFetchesAfterStart: string[];
  pageFetchesAfterReveal: string[];
};

type PageSetup = { visibilityControl: boolean };

declare global {
  interface Window {
    __startOpenProbe(options: ProbeOptions): void;
    __openProbe?: ProbeState;
    __pageFetches?: { at: number; url: string }[];
    __socketFrames?: { change: number; subscription: number };
    __setDocumentHidden?: (hidden: boolean) => void;
  }
}

const PROBE: ProbeOptions = { windowMs: 1500, waitMs: 15_000, trackKey: null, readyWhen: null };
const LATENCY_MS = 80;
const IMAGE_URL = 'http://images.example.test/render?frame=1';

function installInstruments(setup: PageSetup): void {
  const fetches: { at: number; url: string }[] = [];
  window.__pageFetches = fetches;
  const original = window.fetch;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/view/pages')) fetches.push({ at: performance.now(), url });
    return original.call(window, input, init);
  };
  const frames = { change: 0, subscription: 0 };
  window.__socketFrames = frames;
  const NativeSocket = window.WebSocket;
  window.WebSocket = class extends NativeSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener('message', (event) => {
        try {
          const envelope = JSON.parse(String(event.data)) as { sub: unknown; kind: unknown };
          if (envelope.sub !== null) frames.subscription += 1;
          else if (envelope.kind === 'change') frames.change += 1;
        } catch {
        }
      });
    }
  };
  if (setup.visibilityControl) {
    let hidden = false;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    window.__setDocumentHidden = (value: boolean) => {
      hidden = value;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  }
  window.__startOpenProbe = (options: ProbeOptions) => {
    const state: ProbeState = { frames: [], done: false, failure: null, pageFetchesAfterStart: [], pageFetchesAfterReveal: [] };
    window.__openProbe = state;
    const started = performance.now();
    let first: number | null = null;
    const visibleThread = (): HTMLElement | null => {
      for (const thread of Array.from(document.querySelectorAll<HTMLElement>('[data-conversation-thread]'))) {
        if (thread.clientHeight > 0 && getComputedStyle(thread).visibility === 'visible' && thread.querySelector('[data-conversation-view-key]'))
          return thread;
      }
      return null;
    };
    const finish = () => {
      state.pageFetchesAfterStart = fetches.filter((entry) => entry.at >= started).map((entry) => entry.url);
      state.pageFetchesAfterReveal = first === null ? [] : fetches.filter((entry) => entry.at >= first!).map((entry) => entry.url);
      state.done = true;
    };
    const read = () => {
      const now = performance.now();
      const thread = visibleThread();
      if (first === null) {
        if (thread === null || (options.readyWhen !== null && document.querySelector(options.readyWhen) === null)) {
          if (now - started > options.waitMs) {
            state.failure = 'The thread never became visible';
            finish();
          } else requestAnimationFrame(read);
          return;
        }
        first = now;
      }
      const jump = document.querySelector('[data-conversation-jump]') !== null;
      const entry = document.querySelector('[data-conversation-entry]')?.getAttribute('data-conversation-entry') ?? null;
      if (thread === null) {
        state.frames.push({ t: now - first, visible: false, scrollTop: null, scrollHeight: null, clientHeight: null, distance: null, bottomKey: null, bottomInset: null, jump, entry, tracked: null });
      } else {
        const box = thread.getBoundingClientRect();
        let bottomKey: string | null = null;
        let bottomInset: number | null = null;
        for (const item of Array.from(thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]'))) {
          const rect = item.getBoundingClientRect();
          if (rect.height > 0 && rect.top < box.bottom - 1 && rect.bottom > box.top + 1) {
            bottomKey = item.dataset.conversationViewKey ?? null;
            bottomInset = box.bottom - rect.bottom;
          }
        }
        const tracked = options.trackKey === null
          ? null
          : thread.querySelector(`[data-conversation-view-key="${CSS.escape(options.trackKey)}"]`)?.getBoundingClientRect().top ?? null;
        state.frames.push({
          t: now - first,
          visible: true,
          scrollTop: thread.scrollTop,
          scrollHeight: thread.scrollHeight,
          clientHeight: thread.clientHeight,
          distance: thread.scrollHeight - thread.clientHeight - thread.scrollTop,
          bottomKey,
          bottomInset,
          jump,
          entry,
          tracked: tracked === null ? null : tracked - box.top,
        });
      }
      if (now - first >= options.windowMs) finish();
      else requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  };
}

async function measuredContext(
  newContext: (options?: BrowserContextOptions) => Promise<BrowserContext>,
  lens: Lens,
  conversations: readonly Host[],
  options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  const context = await newContext({ viewport: { width: 1280, height: 800 }, ...options });
  await keepHttpRequests(context);
  await context.addInitScript(({ ids, lens }) => {
    for (const id of ids) window.localStorage.setItem(`panels.conversation.lens.${id}`, lens);
  }, { ids: conversations.map((host) => host.conversation), lens });
  await context.route('**/api/conversation/**', async (route) => {
    await new Promise((done) => setTimeout(done, LATENCY_MS));
    await route.continue();
  });
  await context.route('http://images.example.test/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: TEST_IMAGE }));
  return context;
}

async function openScreen(context: BrowserContext, server: ServerHandle, route: string, readySelector: string, setup: Partial<PageSetup> = {}): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(installInstruments, { visibilityControl: setup.visibilityControl ?? false });
  await page.goto(`${server.base}/${route}`);
  await page.waitForSelector(readySelector, { timeout: WAIT_MS });
  await page.waitForFunction(
    () => ((window as unknown as { __plannerDebug?: { sseReconciliations: number } }).__plannerDebug?.sseReconciliations ?? 0) >= 1,
    undefined,
    { timeout: WAIT_MS },
  );
  return page;
}

async function dockReady(page: Page): Promise<void> {
  await page.locator('[data-conversation-rest-bar]').waitFor({ timeout: WAIT_MS });
  await dockStill(page);
}

async function dockStill(page: Page): Promise<void> {
  await expect(page.locator('[data-conversation-dock-transition]')).toHaveCount(0, { timeout: WAIT_MS });
  await settleAnimations(page);
}

/** Pause the dock clock partway so a slow runner still sends input during entry. */
async function pauseDockUntil(page: Page, input: 'wheel' | 'keydown'): Promise<void> {
  await page.evaluate((input) => {
    const frame = window.requestAnimationFrame.bind(window);
    let stop = Infinity;
    let stopped = 0;
    const opening = new MutationObserver(() => {
      if (document.querySelector('[data-conversation-dock-transition]') === null) return;
      stop = performance.now() + 100;
      opening.disconnect();
    });
    opening.observe(document.body, { subtree: true, attributeFilter: ['data-conversation-dock-transition'] });
    addEventListener(input, () => {
      document.body.dataset.inputDuringOpen = String(document.querySelector('[data-conversation-dock-transition]') !== null);
      stopped = Math.max(0, performance.now() - stop);
      stop = Infinity;
    }, { capture: true, once: true });
    window.requestAnimationFrame = (callback) => frame((time) => callback(Math.min(time - stopped, stop)));
  }, input);
}

async function measure(page: Page, action: (() => Promise<void>) | null, options: Partial<ProbeOptions> = {}): Promise<ProbeState> {
  if (action !== null) {
    await page.evaluate((probe) => window.__startOpenProbe(probe), { ...PROBE, ...options });
    await action();
  }
  await page.waitForFunction(() => window.__openProbe?.done === true, undefined, { timeout: PROBE.waitMs + 5_000 });
  return await page.evaluate(() => window.__openProbe!);
}

async function returnToTab(page: Page, options: Partial<ProbeOptions> = {}): Promise<ProbeState> {
  await page.evaluate((probe) => {
    window.__startOpenProbe(probe);
    window.__setDocumentHidden!(false);
  }, { ...PROBE, ...options });
  return await measure(page, null);
}

async function attachFrames(testInfo: TestInfo, name: string, state: ProbeState): Promise<void> {
  const path = testInfo.outputPath(`${name}.frames.json`);
  writeFileSync(path, JSON.stringify(state, null, 1));
  await testInfo.attach(`${name}.frames.json`, { path, contentType: 'application/json' });
}

async function captureIfFailed(page: Page, testInfo: TestInfo, errorsBefore: number, name: string): Promise<void> {
  if (testInfo.errors.length === errorsBefore) return;
  await testInfo.attach(`${name}.png`, { body: await page.screenshot({ timeout: 5_000 }).catch(() => Buffer.alloc(0)), contentType: 'image/png' });
}

async function expectOpenAtBottom(testInfo: TestInfo, name: string, state: ProbeState, options: { idle?: boolean } = {}): Promise<void> {
  await attachFrames(testInfo, name, state);
  expect.soft(state.failure, `${name}: ${state.failure}`).toBeNull();
  const frames = state.frames;
  expect.soft(frames.length, `${name}: frames read`).toBeGreaterThan(10);
  if (frames.length === 0) return;
  const first = frames[0];
  const last = frames.at(-1)!;
  const shown = frames.filter((frame) => frame.visible);
  expect.soft((last.scrollHeight ?? 0) - (last.clientHeight ?? 0), `${name}: the thread is long enough to scroll`).toBeGreaterThan(300);
  const offBottom = frames.filter((frame) => !frame.visible || frame.distance! > 2).map((frame) => `${frame.t.toFixed(0)} ms: ${frame.visible ? `${frame.distance} px above the bottom` : 'not visible'}`);
  expect.soft(offBottom, `${name}: rule 1, every frame at the bottom`).toEqual([]);
  expect.soft(first.bottomKey, `${name}: rule 2, the first frame's bottom item is the last frame's`).toBe(last.bottomKey);
  // Older rows can increase both scrollHeight and scrollTop without moving the reply.
  const shifts = shown.filter((frame) => frame.bottomInset === null || first.bottomInset === null ||
    Math.abs(frame.bottomInset - first.bottomInset) > 2);
  expect.soft(shifts, `${name}: rule 3, the last item's lower edge stays in place`).toEqual([]);
  if (options.idle !== false) expect.soft(state.pageFetchesAfterReveal, `${name}: rule 4, no history page after the reveal`).toEqual([]);
  expect.soft(frames.filter((frame) => frame.jump).map((frame) => `${frame.t.toFixed(0)} ms`), `${name}: rule 5, no Jump to latest`).toEqual([]);
}

type Host = {
  kind: 'ticket';
  id: string;
  label: string;
  conversation: string;
  sendPath: string;
};

async function ticketHost(server: ServerHandle, conversation: string, title: string, workerType = 'coding'): Promise<Host> {
  const id: string = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({ worker_type: workerType, title, brief: 'Agreed brief.', manager: { kind: 'chief', id: 'chief' } }),
      settleBrief: true,
    })
  ).id;
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'ticket', id, conversation);
  return { kind: 'ticket', id, label: title, conversation, sendPath: `/api/tickets/${id}/conversation/send` };
}

const reply = (turn: number) =>
  [
    `Reply ${turn}. ` + 'The viewport keeps the newest line in place while the record loads and the bodies settle. '.repeat(8),
    '',
    '- The first point the reply makes, written out at some length.',
    '- The second point, which also takes most of a line.',
    '- The third point, about the placement of the newest line.',
    '- The fourth point, about the bodies that arrive late.',
    '- The fifth point closes the list.',
    '',
    `That is the end of reply ${turn}.`,
  ].join('\n');

const imageReply = `The render is below.\n\n![Render](${IMAGE_URL})`;

const tool = (id: string, kind: string, title: string, detail: string) => [
  { kind: 'tool_call_started', tool_call_id: id, title, tool_kind: kind, detail },
  { kind: 'tool_call_finished', tool_call_id: id, tool_call_status: 'completed', detail: `${title}: done` },
];

async function playWork(server: ServerHandle, host: Host, turn: number): Promise<void> {
  const call = `${host.conversation}-${turn}`;
  await post(server, `/api/test/signals/${host.conversation}/backend-news`, {
    events: [
      { kind: 'AgentMessageCompleted', text: `Turn ${turn}: I will read the viewport and its tests first.` },
      ...tool(`${call}-read`, 'read', 'Read the viewport', 'web/src/components/conversation/viewport/ConversationViewport.svelte'),
      ...tool(`${call}-search`, 'search', 'Search for the placement', 'rg landTheOpen web/src'),
      ...tool(`${call}-edit`, 'edit', 'Edit the placement', 'web/src/components/conversation/viewport/placement.ts'),
      { kind: 'AgentMessageCompleted', text: `Turn ${turn}: the placement is edited. Now the checks.` },
      ...tool(`${call}-check`, 'execute', 'Run the checks', 'npm --prefix web run check'),
      { kind: 'AgentMessageCompleted', text: `Turn ${turn}: the checks pass.` },
    ],
  });
}

async function playTurn(server: ServerHandle, host: Host, turn: number, text: string, options: { finish?: boolean } = {}): Promise<void> {
  if (turn > 1)
    await post(server, host.sendPath, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}: what changed, and what is next?` }] });
  await playWork(server, host, turn);
  await post(server, `/api/test/signals/${host.conversation}/message`, { kind: host.kind, id: host.id, label: host.label, text });
  if (options.finish !== false) await post(server, `/api/test/signals/${host.conversation}/finish`);
}

async function playConversation(server: ServerHandle, host: Host, last: string = reply(5)): Promise<void> {
  for (let turn = 1; turn <= 4; turn++) await playTurn(server, host, turn, reply(turn));
  await playTurn(server, host, 5, last);
}

function solidPng(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([70, 110, 160], 1 + x * 3);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

const TEST_IMAGE = solidPng(1200, 900);
const ticketScreen = (ticket: string) => `[data-screen="ticket"][data-ticket-id="${ticket}"]`;
const expand = (page: Page) => page.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
const threadShown = (page: Page) =>
  page.waitForFunction(() => {
    const thread = document.querySelector<HTMLElement>('[data-conversation-thread]');
    return thread !== null && thread.clientHeight > 0 && getComputedStyle(thread).visibility === 'visible' && thread.querySelector('[data-conversation-view-key]') !== null;
  }, undefined, { timeout: WAIT_MS });

test('image and live replies open at the bottom on their first frame', async ({ signalServer: server, newContext }, testInfo) => {
  const image = await ticketHost(server, 'open-bottom-image', 'Image at the bottom');
  await playConversation(server, image, imageReply);
  const phone = await measuredContext(newContext, 'focus', [image], { viewport: { width: 390, height: 844 } });
  const imagePage = await openScreen(phone, server, `#/workspace/${image.id}`, ticketScreen(image.id));
  await dockReady(imagePage);
  const imageState = await measure(imagePage, () => expand(imagePage));
  await expectOpenAtBottom(testInfo, 'focus-image', imageState);
  const loaded = await imagePage.locator(`img[src="${IMAGE_URL}"]`).evaluateAll((images) =>
    images.some((element) => (element as HTMLImageElement).naturalHeight > 0),
  );
  expect(loaded).toBe(true);
  await imagePage.close();

  // Live output is spooled only while a Full transcript watches a running turn, so a separate
  // page watches while output streams.
  const live = await ticketHost(server, 'open-bottom-live', 'Live output at the bottom');
  const full = await measuredContext(newContext, 'full', [live]);
  for (let turn = 1; turn <= 3; turn++) await playTurn(server, live, turn, reply(turn));
  await post(server, live.sendPath, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: 'Question 4: keep going.' }] });
  await playWork(server, live, 4);
  const watcher = await openScreen(full, server, `#/workspace/${live.id}`, ticketScreen(live.id));
  await dockReady(watcher);
  await expand(watcher);
  await chooseLens(watcher, 'full', { timeout: WAIT_MS });
  await threadShown(watcher);
  await watcher.waitForTimeout(500);
  for (let part = 1; part <= 6; part++) {
    await post(server, `/api/test/signals/${live.conversation}/backend-news`, {
      events: [{ kind: 'AgentMessageDelta', text_delta: `Live output part ${part}. ` + 'The answer is still being written into the thread. '.repeat(4) + '\n\n' }],
    });
  }
  const written = watcher.locator('[data-conversation-row="streaming"]');
  await written.locator('button.cv-item-row').click({ timeout: WAIT_MS });
  await expect(written).toContainText('Live output part 6', { timeout: WAIT_MS });
  await watcher.close();
  const errors = testInfo.errors.length;
  const page = await openScreen(full, server, `#/workspace/${live.id}`, ticketScreen(live.id));
  await dockReady(page);
  const state = await measure(page, () => expand(page));
  await expectOpenAtBottom(testInfo, 'full-live-output', state);
  await expect.soft(page.locator('[data-conversation-row="streaming"]'), 'full-live-output: the live output is one closed line').toContainText('Live output part 1');
  await captureIfFailed(page, testInfo, errors, 'full-live-output');
  await page.close();
});

test('every way back to a conversation lands where it should', async ({ signalServer: server, newContext }, testInfo) => {
  test.setTimeout(300_000);
  const work = await ticketHost(server, 'open-bottom-return', 'Return to the bottom');
  await playConversation(server, work);
  const long = await ticketHost(server, 'open-bottom-restoration', 'Restoration falls back');
  for (let message = 1; message <= 110; message++)
    await post(server, `/api/test/signals/${long.conversation}/message`, { kind: 'ticket', id: long.id, label: long.label, text: `Message ${message}. ` + 'A line of the long record. '.repeat(6) });
  await post(server, `/api/test/signals/${long.conversation}/finish`);

  const context = await measuredContext(newContext, 'full', [work, long]);
  const thread = (page: Page) => page.locator('[data-conversation-thread]');
  const atBottom = (page: Page) =>
    page.waitForFunction(() => {
      const element = document.querySelector<HTMLElement>('[data-conversation-thread]');
      return element !== null && element.clientHeight > 0 && element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
    }, undefined, { timeout: WAIT_MS });
  const scrollUp = async (page: Page, pixels: number) => {
    await thread(page).hover();
    const scrolls = await thread(page).evaluate((element) => {
      if (element.scrollTop <= 0.5) return false;
      (window as unknown as { __wheelScrolled: Promise<void> }).__wheelScrolled =
        new Promise<void>((done) => element.addEventListener('scrollend', () => done(), { once: true }));
      return true;
    });
    await page.mouse.wheel(0, -pixels);
    if (scrolls) await page.evaluate(() => (window as unknown as { __wheelScrolled: Promise<void> }).__wheelScrolled);
  };
  const hideTab = async (page: Page) => {
    await page.evaluate(() => window.__setDocumentHidden!(true));
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  };
  let replies = 0;
  const replyWhileAway = async (page: Page) => {
    replies += 1;
    const before = await page.evaluate(() => ({ ...window.__socketFrames! }));
    await post(server, `/api/test/signals/${work.conversation}/message`, { kind: 'ticket', id: work.id, label: work.label, text: `Away reply ${replies}. ` + reply(10 + replies) });
    await page.waitForFunction((before) => window.__socketFrames!.change > before.change && window.__socketFrames!.subscription > before.subscription, before, { timeout: WAIT_MS });
  };

  const page = await openScreen(context, server, `#/workspace/${work.id}`, ticketScreen(work.id), { visibilityControl: true });
  await dockReady(page);
  await expand(page);
  await threadShown(page);
  await atBottom(page);
  await dockStill(page);

  let errors = testInfo.errors.length;
  await hideTab(page);
  await replyWhileAway(page);
  await expectOpenAtBottom(testInfo, 'tab-return-at-bottom', await returnToTab(page));
  await expect.soft(thread(page).getByText('Away reply 1.'), 'tab-return-at-bottom: the reply that arrived while away is shown').toBeVisible();
  await captureIfFailed(page, testInfo, errors, 'tab-return-at-bottom');

  errors = testInfo.errors.length;
  await scrollUp(page, 900);
  const held = await thread(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const item = Array.from(element.querySelectorAll<HTMLElement>('[data-conversation-view-key]')).find((node) => node.getBoundingClientRect().bottom > box.top + 1);
    return item ? { key: item.dataset.conversationViewKey!, top: item.getBoundingClientRect().top - box.top, distance: element.scrollHeight - element.clientHeight - element.scrollTop } : null;
  });
  expect.soft(held?.distance ?? 0, 'tab-return-scrolled-up: the reader scrolled away from the bottom').toBeGreaterThan(300);
  await hideTab(page);
  await replyWhileAway(page);
  const kept = await returnToTab(page, { trackKey: held?.key ?? null });
  await attachFrames(testInfo, 'tab-return-scrolled-up', kept);
  expect.soft(kept.failure, `tab-return-scrolled-up: ${kept.failure}`).toBeNull();
  const moved = kept.frames.filter((frame) => !frame.visible || frame.tracked === null || Math.abs(frame.tracked - held!.top) > 2)
    .map((frame) => `${frame.t.toFixed(0)} ms: ${frame.tracked === null ? 'held line not drawn' : `held line at ${frame.tracked} px, was ${held!.top} px`}`);
  expect.soft(moved, 'tab-return-scrolled-up: the held line stays where it was').toEqual([]);
  expect.soft(kept.frames.filter((frame) => (frame.distance ?? 0) <= 2).length, 'tab-return-scrolled-up: no frame at the bottom').toBe(0);
  await captureIfFailed(page, testInfo, errors, 'tab-return-scrolled-up');

  errors = testInfo.errors.length;
  await scrollUp(page, 600);
  await page.locator('[data-conversation-collapse]').click({ timeout: WAIT_MS });
  await page.locator('[data-conversation-state="rest"]').waitFor({ timeout: WAIT_MS });
  await dockStill(page);
  await expectOpenAtBottom(testInfo, 'dock-reopen', await measure(page, () => expand(page)));
  await captureIfFailed(page, testInfo, errors, 'dock-reopen');

  for (const [name, choice] of [['lens-switch-to-focus', 'focus'], ['lens-switch-to-full', 'full']] as const) {
    errors = testInfo.errors.length;
    await settleAnimations(page);
    const state = await measure(page, () => chooseLens(page, choice, { timeout: WAIT_MS }), { readyWhen: `[data-conversation-lens-switch="${choice}"]` });
    await expectOpenAtBottom(testInfo, name, state);
    await captureIfFailed(page, testInfo, errors, name);
  }

  errors = testInfo.errors.length;
  const open = (await thread(page).boundingBox())!;
  const pointer = { x: open.x + open.width / 2, y: open.y + open.height - 20 };
  await page.locator('[data-conversation-collapse]').click({ timeout: WAIT_MS });
  await page.locator('[data-conversation-state="rest"]').waitFor({ timeout: WAIT_MS });
  await dockStill(page);
  await page.mouse.move(pointer.x, pointer.y);
  // Also cover browsers that do not anchor older rows for the reader.
  await page.addStyleTag({ content: '[data-conversation-thread] { overflow-anchor: none; }' });
  await pauseDockUntil(page, 'wheel');
  await page.locator('[data-conversation-expand]').evaluate((button: HTMLElement) => button.click());
  await page.waitForFunction((y) => {
    const opening = document.querySelector('[data-conversation-dock-transition] [data-conversation-thread][data-conversation-placement-ready="true"]');
    return opening !== null && opening.getBoundingClientRect().top < y;
  }, pointer.y, { timeout: WAIT_MS });
  await page.mouse.wheel(0, -2000);
  const fromBottom = () => thread(page).evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  await expect.soft(page.locator('body'), 'scroll-during-open: the wheel arrived while the dock was opening').toHaveAttribute('data-input-during-open', 'true');
  await dockStill(page);
  const left = await fromBottom();
  expect.soft(left, 'scroll-during-open: the reader is away from the bottom').toBeGreaterThan(300);
  await page.waitForTimeout(800);
  expect.soft(Math.abs((await fromBottom()) - left), 'scroll-during-open: the reader stays there').toBeLessThanOrEqual(2);
  await captureIfFailed(page, testInfo, errors, 'scroll-during-open');

  // Risk: a group of tool lines comes back open and empty, because its lines are read only on a press.
  errors = testInfo.errors.length;
  const live = page.locator('[data-conversation-thread]:not([data-page-copy] *)');
  await live.locator('[data-conversation-work-group] .cv-item-row').last().click();
  const line = live.locator('[data-conversation-work-expanded="true"]').getByText('Read the viewport');
  await expect(line).toBeVisible();
  await page.evaluate((id) => { location.hash = `#/workspace/${id}`; }, long.id);
  await dockReady(page);
  await page.goBack();
  await expect.soft(line, 'back-to-open-group: the opened group shows its lines').toBeVisible({ timeout: WAIT_MS });
  await captureIfFailed(page, testInfo, errors, 'back-to-open-group');
  await page.close();

  errors = testInfo.errors.length;
  const restoring = await openScreen(context, server, `#/workspace/${long.id}`, ticketScreen(long.id), { visibilityControl: true });
  await dockReady(restoring);
  // A key during the fill must start from the newly placed bottom. Otherwise the
  // prepend masks the Page Up and the next reply pulls the reader back down.
  await pauseDockUntil(restoring, 'keydown');
  await expand(restoring);
  await threadShown(restoring);
  await atBottom(restoring);
  const reading = thread(restoring);
  await reading.locator('[data-more-initial-rows]').waitFor({ state: 'attached', timeout: WAIT_MS });
  await reading.press('PageUp');
  await expect(restoring.locator('body')).toHaveAttribute('data-input-during-open', 'true');
  await dockStill(restoring);
  await expect(reading).toHaveAttribute('data-conversation-position-owner', 'manual');
  const text = 'A reply after Page Up.';
  await post(server, `/api/test/signals/${long.conversation}/message`, { kind: long.kind, id: long.id, label: long.label, text });
  await expect(reading.getByText(text)).toBeAttached();
  await expect(reading).toHaveAttribute('data-conversation-position-owner', 'manual');
  const oldest = restoring.locator('[data-conversation-view-key="e1"]');
  for (let attempt = 0; attempt < 15 && (await oldest.count()) === 0; attempt++) {
    await scrollUp(restoring, 20_000);
    await expect.poll(async () => (await oldest.count()) > 0 || (await thread(restoring).evaluate((element) => element.scrollTop)) > 0.5, { timeout: WAIT_MS }).toBe(true);
  }
  await scrollUp(restoring, 20_000);
  expect.soft(await restoring.locator('[data-conversation-view-key="e1"]').count(), 'restoration-fallback: the oldest row was read in').toBe(1);
  await restoring.route('**/view/pages**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"The history page is refused for this test."}' }));
  await hideTab(restoring);
  const fallback = await returnToTab(restoring);
  await expectOpenAtBottom(testInfo, 'restoration-fallback', fallback, { idle: false });
  expect.soft(fallback.pageFetchesAfterStart.length, 'restoration-fallback: the return tried to restore the saved line').toBeGreaterThan(0);
  await captureIfFailed(restoring, testInfo, errors, 'restoration-fallback');
  await restoring.close();
});
