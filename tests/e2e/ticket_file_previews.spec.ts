import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openTicketConversation } from './support/conversation.ts';
import type { BrowserContext, Page } from '@playwright/test';
import {
  expectResponse,
  CHIEF,
  WAIT_MS,
  api,
  decide,
  bindConversation,
  cli,
  connectedMessage,
  expect,
  openPage,
  proposeAsWorker,
  test,
  type ServerHandle,
} from './support/fixtures.ts';

type TestWindow = Window & {
  __retainedArtifactFrame?: Element;
  __retainedProposalArtifact?: Element | null;
  __artifactInPlaceMarker?: string;
  __artifactCompromised?: boolean;
};

async function settleArtifactDock(page: Page): Promise<void> {
  await page.locator('[data-conversation-box]:not([data-page-copy] *)').evaluate(async (box, timeout) => {
    const deadline = performance.now() + timeout;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    let previous = '';
    let stableFrames = 0;
    while (performance.now() < deadline) {
      // Only the box's own finite height morphs: child status shimmers can run forever.
      const animations = box.getAnimations().filter((animation) =>
        Number.isFinite(animation.effect?.getComputedTiming().endTime) && animation.playState !== 'finished');
      await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
      await frame();
      const geometry = JSON.stringify([
        box, box.closest('[data-conversation-dock-state]'), document.querySelector('[data-ticket-artifact]'),
        document.querySelector('iframe[data-file-preview-html]'),
      ].map((node) => {
        const rect = node?.getBoundingClientRect();
        return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
      }));
      stableFrames = animations.length === 0 && geometry === previous ? stableFrames + 1 : 0;
      previous = geometry;
      if (stableFrames >= 2) return;
    }
    throw new Error('The composer and artifact dock did not settle before the retention check.');
  }, WAIT_MS);
}

const CURRENT_FILE = '[data-artifact-file]:not([data-artifact-file-leaving])';
const CURRENT_HTML_FILE = `${CURRENT_FILE} iframe[data-file-preview-html]`;

async function proveDockArtifactRetention(
  page: Page,
  label: string,
  layout: 'desktop' | 'mobile',
  evidence: string | undefined,
): Promise<void> {
  const artifact = page.locator('[data-ticket-artifact]');
  const iframe = artifact.locator(CURRENT_HTML_FILE);
  const frame = artifact.frameLocator(CURRENT_HTML_FILE);
  const pane = page.locator('[data-conversation-pane]:not([data-page-copy] *)');
  const draft = pane.locator('[data-conversation-input]');
  const settledDock = page
    .locator('[data-conversation-dock-state="rest"]:not([data-conversation-dock-transition])')
    .filter({ has: pane });
  if ((await pane.getAttribute('data-conversation-state')) === 'opened')
    await page.locator('[data-conversation-collapse]').click({ timeout: WAIT_MS });
  await expect(pane).toHaveAttribute('data-conversation-state', 'rest', { timeout: WAIT_MS });
  await expect(settledDock).toHaveCount(1, { timeout: WAIT_MS });

  async function editDraftAndReturnToPreview(value: string): Promise<void> {
    if (layout === 'mobile') await draft.click({ timeout: WAIT_MS });
    await draft.fill(value);
    if (layout === 'mobile') {
      // Focusing the field opens chat, and the phone ignores presses during the slide.
      await expect(pane).toHaveAttribute('data-conversation-state', 'opened', { timeout: WAIT_MS });
      const readyPane = page.locator('.page-frame:not([data-phone-page-moves])').locator(pane);
      await readyPane.getByRole('button', { name: 'Back', exact: true }).click({ timeout: WAIT_MS });
    }
    await expect(pane).toHaveAttribute('data-conversation-state', 'rest');
    await expect(settledDock).toHaveCount(1, { timeout: WAIT_MS });
  }

  const message = 'Keep this draft through full conversation';
  await editDraftAndReturnToPreview(message);
  if (layout === 'desktop' && label !== 'chief') {
    const sidebar = page.locator('[data-stage-sidebar-button]:visible');
    await settleArtifactDock(page);
    const original = (await iframe.boundingBox())!;
    async function checkLayout(hidden: boolean): Promise<void> {
      await expect(sidebar).toHaveAccessibleName(hidden ? 'Show sidebar' : 'Hide sidebar');
      await expect(iframe).toBeVisible();
      await settleArtifactDock(page);
      await expect(draft).toHaveValue(message);
      await draft.click({ trial: true });
      const preview = (await iframe.boundingBox())!;
      expect(preview.y + preview.height).toBeLessThanOrEqual((await draft.boundingBox())!.y + 1);
      expect(preview.x + preview.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
      if (hidden) {
        expect(preview.width).toBeGreaterThan(original.width);
        const button = (await sidebar.boundingBox())!;
        expect((await artifact.locator('.ticket-artifact-opened').boundingBox())!.x).toBeGreaterThanOrEqual(button.x + button.width);
      } else {
        expect(preview.width).toBeCloseTo(original.width, 0);
      }
    }
    await sidebar.click();
    await checkLayout(true);
    await artifact.locator('[data-ticket-artifact-close]').click();
    await expect(artifact).toHaveCount(0);
    await page.locator('a:visible[href*="index.html"]').first().click();
    await checkLayout(true);
    await sidebar.click();
    await checkLayout(false);
  }
  await settleArtifactDock(page);
  await frame.locator('[data-retained-form]').fill('Keep this artifact value');
  await frame.locator('[data-bottom-control]').click({ timeout: WAIT_MS });
  await expect(frame.locator('[data-bottom-control]')).toHaveText('Bottom control works');
  await frame.locator('[data-retained-selection]').evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const before = await frame.locator('body').evaluate(() => ({
    scroll: document.scrollingElement!.scrollTop,
    selection: getSelection()!.toString(),
  }));
  expect(before.scroll).toBeGreaterThan(0);
  await iframe.evaluate((node) => {
    (window as unknown as TestWindow).__retainedArtifactFrame = node;
  });
  const source = await iframe.getAttribute('src');
  const readerBounds = await artifact.boundingBox();
  expect(readerBounds).not.toBeNull();
  const readerHeight = readerBounds!.height;
  const bounds = await page.locator('.conversation-layer').boundingBox();
  expect(bounds).not.toBeNull();
  expect(readerBounds!.y + readerHeight).toBeLessThanOrEqual(bounds!.y + 1);
  if (evidence) await page.screenshot({ path: join(evidence, `${label}-${layout}-dock.png`), fullPage: true });
  await page.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
  await expect(pane).toHaveAttribute('data-conversation-state', 'opened', { timeout: WAIT_MS });
  if (evidence) await page.screenshot({ path: join(evidence, `${label}-${layout}-full.png`), fullPage: true });
  await page.locator('[data-conversation-collapse]').click({ timeout: WAIT_MS });
  await expect(pane).toHaveAttribute('data-conversation-state', 'rest', { timeout: WAIT_MS });
  await expect(settledDock).toHaveCount(1, { timeout: WAIT_MS });
  await settleArtifactDock(page);
  await expect(draft).toHaveValue(message);
  expect(
    await iframe.evaluate((node) => node === (window as unknown as TestWindow).__retainedArtifactFrame),
  ).toBe(true);
  expect(await iframe.getAttribute('src')).toBe(source);
  await expect(frame.locator('[data-retained-form]')).toHaveValue('Keep this artifact value');
  await expect(frame.locator('[data-bottom-control]')).toHaveText('Bottom control works');
  const after = await frame.locator('body').evaluate(() => ({
    scroll: document.scrollingElement!.scrollTop,
    selection: getSelection()!.toString(),
  }));
  expect(after).toEqual(before);
  const returnedBounds = await artifact.boundingBox();
  expect(returnedBounds).not.toBeNull();
  expect(returnedBounds!.height).toBe(readerHeight);
  await editDraftAndReturnToPreview('');
}

function ticketFilesDir(server: ServerHandle, ticketId: string): string {
  return join(dirname(server.dbPath), 'files', 'tickets', ticketId);
}

function writeTicketFiles(server: ServerHandle, ticketId: string): void {
  const root = ticketFilesDir(server, ticketId);
  mkdirSync(join(root, 'notes'), { recursive: true });
  mkdirSync(join(root, 'images'), { recursive: true });
  mkdirSync(join(root, 'video'), { recursive: true });
  mkdirSync(join(root, 'audio'), { recursive: true });
  writeFileSync(
    join(root, 'notes', 'space name.md'),
    '# File Notes\n\nRendered **here**.\n\n' +
      `[Nested](/files/tickets/${ticketId}/notes/other.md)\n\n` +
      `[Self](/files/tickets/${ticketId}/notes/space%20name.md)`,
    'utf8',
  );
  writeFileSync(join(root, 'notes', 'other.md'), '# Other Notes\n\nFresh route content.', 'utf8');
  writeFileSync(join(root, 'notes', 'slow.md'), '# Slow preview', 'utf8');
  writeFileSync(
    join(root, 'page.html'),
    '<h1>HTML File</h1><script>window.parent.__ticketFileScriptRan = true;</script>',
    'utf8',
  );
  writeFileSync(
    join(root, 'images', 'pic.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAW0lEQVR4nO3PQQ0AIBDAsAP/' +
        'nuGNAvZoFSzZOjNnyNi1dwfgUQCeBOBJAI4E4EkAngTgSQCeBOBJAI4E4EkAngTgSQCeBOBJ' +
        'AI4E4EkAngTgSQCeBOBJAI4E4EkAngTgSQCeBOBJAN4A2icCftL8UqQAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  writeFileSync(join(root, 'video', 'demo.mp4'), Buffer.from('not a real mp4'));
  writeFileSync(join(root, 'audio', 'demo.mp3'), Buffer.from('not a real mp3'));
  writeFileSync(join(root, 'archive.bin'), Buffer.from('download me'));
}

async function settleWhatChanges(server: ServerHandle, ticketId: string, body: string): Promise<void> {
  await proposeAsWorker(server, ticketId, body);
  const ticket = await decide(server, ticketId, `approve-what_changes-${ticketId}`, {
    decision: 'approve', field: 'what_changes',
    next_ceiling: 'none',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  expect(ticket.stage).toBe('needs_implementation');
  expect(ticket.field_values.what_changes).toBe(body);
  expect(ticket.pending_proposal).toBeNull();
}

async function openTicketField(page: Page, field: string): Promise<void> {
  const section = page.locator(`[data-stage-state][data-field="${field}"]`);
  const heading = section.locator('.step');
  if (await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
  await section.scrollIntoViewIfNeeded({ timeout: WAIT_MS });
}

// Only browser layout can show a fixed frame changing origin while the viewer stays the same size.
async function proveLivePageSwipes(server: ServerHandle, ticketId: string, context: BrowserContext) {
  const chat = 'swipe-preview';
  await api.post(server, `/api/test/signals/${chat}/start`, {});
  await bindConversation(server, 'ticket', ticketId, chat);
  await api.post(server, `/api/test/signals/${chat}/message`, {
    kind: 'ticket', id: ticketId, label: 'Harbor',
    text: 'April tide tables\n\n<div style="padding:32px;background:#ceeae4;color:#154847;min-height:90vh"><b>HARBOR GUIDE &nbsp; / &nbsp; APRIL</b><h1>Tide tables</h1><p>High water &nbsp; 08:15</p><p>Low water &nbsp; 14:30</p><label>Dock <input name="dock"></label></div>',
  });
  await context.addInitScript(() => {
    Object.assign(window, { regularStaff: {
      liveConnection: async () => ({
        address: location.origin, identity: { kind: 'browser', device_id: 'swipe-proof', version: 'development', closed_pages: 1 },
      }),
      swipeBetweenPages: async () => true,
      onScrollEnd(lift: () => void) {
        window.addEventListener('lift', lift);
        return () => window.removeEventListener('lift', lift);
      },
    } });
  });
  const page = await openTicketConversation(server, ticketId, context, '[data-live-page]');
  await page.locator('[data-live-page] .sp-label button').click();
  const frame = page.locator('[data-in-viewer] iframe');
  const original = await frame.elementHandle();
  const answer = frame.contentFrame().locator('input');
  await answer.fill('Pier 3');
  await page.locator('[data-ticket-artifact-close]').click();
  const viewer = page.locator('[data-ticket-artifact]');
  await expect(viewer).toHaveCount(0);

  async function swipe(...gestures: number[][]) {
    await page.evaluate(gestures => {
      for (const deltas of gestures) {
        // A slow partial swipe must spring back even when both events run in one task.
        let time = performance.now() - 50;
        for (const deltaX of deltas) {
          const wheel = new WheelEvent('wheel', { deltaX, bubbles: true });
          Object.defineProperty(wheel, 'timeStamp', { value: time });
          document.body.dispatchEvent(wheel);
          time += 50;
        }
        // Every page slides in the one way, also to and from live HTML, and also where no copy of it exists.
        const moving = document.querySelector('[data-page-frame][data-page-swipe]');
        if (!moving?.querySelector('.page-swipe-shade') || !moving.querySelector('[data-page-copy]')) throw new Error('The page did not slide');
        const file = document.querySelector('[data-in-viewer]')?.getBoundingClientRect();
        const slot = document.querySelector('.live-page-slot')?.getBoundingClientRect();
        if (file && slot && (Math.abs(file.x - slot.x) > 1 || Math.abs(file.y - slot.y) > 1)) {
          throw new Error('The live file left its slot before the fingers lifted');
        }
        window.dispatchEvent(new Event('lift'));
      }
    }, gestures);
    await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
  }
  async function aligned() {
    await expect(answer).toHaveValue('Pier 3');
    expect(await frame.evaluate((node, first) => node === first, original)).toBe(true);
    expect(await page.locator('[data-in-viewer]').boundingBox()).toEqual(await viewer.locator('.live-page-slot').boundingBox());
  }
  const back = [-23, -671];
  const forward = [23, 671];
  const cancel = [-23, -20];
  // Close went back to the chat, so the file is the next step forward.
  await swipe(forward);
  await aligned();
  await swipe(cancel);
  await aligned();
  await swipe(cancel, back); // The next swipe starts during the spring back.
  await expect(viewer).toHaveCount(0);
  await swipe([23, 20]);
  await expect(viewer).toHaveCount(0);
  await swipe(forward);
  await aligned();
}

test('test_html_artifact_interacts_loads_sibling_assets_and_refreshes_in_place', async ({
  railServer,
  newContext,
}) => {
  const server = railServer;
  const startedAt = performance.now();
  const ticketId = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({
        worker_type: 'coding',
        title: 'HTML artifact',
        brief: 'Agreed brief.',
        manager: { kind: 'chief', id: 'chief' },
      }),
      settleBrief: true,
    })
  ).id as string;
  writeTicketFiles(server, ticketId);
  const root = ticketFilesDir(server, ticketId);
  const previewDirectory = join(root, 'previews');
  mkdirSync(previewDirectory);
  writeFileSync(join(previewDirectory, 'style.css'), 'h1 { color: rgb(13, 71, 161); }', 'utf8');
  const nested = join(previewDirectory, 'nested');
  mkdirSync(nested);
  const child = join(nested, 'child.html');
  writeFileSync(
    child,
    '<h1>Child artifact</h1><a href="#detail">Jump to detail</a>' +
      '<a href="../../page.html">Outside directory</a>' +
      '<a href="../escape.html">Symlink escape</a>' +
      '<div style="height: 1400px"></div><h2 id="detail">Child detail</h2>' +
      '<script>try { window.parent.__artifactCompromised = true; ' +
      'document.body.dataset.parentAccess = "allowed"; } ' +
      'catch { document.body.dataset.parentAccess = "denied"; }</script>',
    'utf8',
  );
  const outside = join(root, 'outside.html');
  writeFileSync(outside, '<h1>Secret symlink bytes</h1>', 'utf8');
  symlinkSync(outside, join(previewDirectory, 'escape.html'));
  const documentPath = join(previewDirectory, 'index.html');
  writeFileSync(
    documentPath,
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>' +
      '<body><h1>Initial artifact</h1><img src="../images/pic.png" alt="Sibling image">' +
      `<button onclick="this.textContent='Clicked'">Try interaction</button>` +
      '<a href="nested/child.html">Open child</a>' +
      '<a data-artifact-action="empty" href="" onclick="localAction(event)">Empty action</a>' +
      '<a data-artifact-action="hash" href="#" onclick="localAction(event)">Hash action</a>' +
      '<a data-artifact-action="none" onclick="localAction(event)">No href action</a>' +
      '<output data-artifact-action-count>0</output>' +
      '<script>let actionCount = 0; function localAction(event) { event.preventDefault(); ' +
      'document.querySelector("[data-artifact-action-count]").textContent = ++actionCount; }' +
      '</script><input data-retained-form aria-label="Artifact form">' +
      '<div style="height: 1600px"></div>' +
      '<p data-retained-selection>Retain this selection</p>' +
      `<button data-bottom-control onclick="this.textContent='Bottom control works'">` +
      'Bottom control</button>' +
      '</body></html>',
    'utf8',
  );
  const retainedDocument = readFileSync(documentPath, 'utf8');
  await settleWhatChanges(server, ticketId, `[HTML](/files/tickets/${ticketId}/previews/index.html)`);
  const ticketSelector = `section[data-screen="ticket"][data-ticket-id="${ticketId}"]`;
  const context = await newContext();
  const page = await openPage(context, server, `#/workspace/${ticketId}`, ticketSelector);
  const evidence = process.env.REGULAR_STAFF_TICKET_EVIDENCE_DIR || undefined;
  await openTicketField(page, 'what_changes');
  await page.evaluate(() => {
    (window as unknown as TestWindow).__artifactInPlaceMarker = 'kept';
  });
  const htmlRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(`/files/tickets/${ticketId}/`) && request.url().endsWith('.html'))
      htmlRequests.push(request.url());
  });
  await page.locator('a:visible[href*="index.html"]').first().click();
  const artifactAddress =
    `${server.base}/#/workspace/${ticketId}` + `?source=ticket&ticket=${ticketId}&path=previews%2Findex.html`;
  await page.waitForURL(artifactAddress, { timeout: WAIT_MS });
  const artifact = page.locator('[data-ticket-artifact]');
  const iframe = artifact.locator(CURRENT_HTML_FILE);
  const frame = artifact.frameLocator(CURRENT_HTML_FILE);
  await frame.getByRole('heading', { name: 'Initial artifact' }).waitFor({ timeout: WAIT_MS });
  expect(await iframe.getAttribute('sandbox')).toBeNull();
  expect(await frame.locator('h1').evaluate((node) => getComputedStyle(node).color)).toBe('rgb(13, 71, 161)');
  expect(
    await frame.getByAltText('Sibling image').evaluate(
      (image: HTMLImageElement) =>
        new Promise<number>((resolve) => {
          const done = () => resolve(image.naturalWidth);
          if (image.complete) done();
          else {
            image.addEventListener('load', done, { once: true });
            image.addEventListener('error', done, { once: true });
          }
        }),
    ),
  ).toBe(64);
  await frame.getByRole('button', { name: 'Try interaction' }).click({ timeout: WAIT_MS });
  await frame.getByRole('button', { name: 'Clicked' }).waitFor({ timeout: WAIT_MS });
  const result = await frame.locator('body').evaluate(async () => {
    localStorage.setItem('artifact-proof', 'saved');
    const response = await fetch('/api/meta');
    return { stored: localStorage.getItem('artifact-proof'), status: response.status };
  });
  expect(result).toEqual({ stored: 'saved', status: 200 });

  for (const [width, height, layout] of [
    [1440, 1000, 'desktop'],
    [390, 844, 'mobile'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await proveDockArtifactRetention(page, 'ticket', layout, evidence);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  const originalFrameSrc = await iframe.getAttribute('src');
  const requestsBeforeActions = [...htmlRequests];
  for (const [index, action] of ['empty', 'hash', 'none'].entries()) {
    const actionCount = index + 1;
    await frame.locator(`[data-artifact-action="${action}"]`).click({ timeout: WAIT_MS });
    await expect(frame.locator('[data-artifact-action-count]')).toHaveText(String(actionCount));
    expect(await iframe.getAttribute('src')).toBe(originalFrameSrc);
    expect(await artifact.locator('[data-html-back]').count()).toBe(0);
    expect(await artifact.locator('[data-html-navigation-notice]').count()).toBe(0);
    expect(page.url()).toBe(artifactAddress);
  }
  expect(htmlRequests).toEqual(requestsBeforeActions);

  const childResponse = await context.request.get(`${server.base}/files/tickets/${ticketId}/previews/nested/child.html`);
  expect(childResponse.status()).toBe(200);
  expect(childResponse.headers()['content-disposition']!.startsWith('inline;')).toBe(true);
  await frame.getByRole('link', { name: 'Open child' }).click({ timeout: WAIT_MS });
  await frame.getByRole('heading', { name: 'Child artifact', exact: true }).waitFor({ timeout: WAIT_MS });
  await expect(frame.locator('body')).toHaveAttribute('data-parent-access', 'allowed');
  expect(await page.evaluate(() => (window as unknown as TestWindow).__artifactCompromised)).toBe(true);
  await frame.getByRole('link', { name: 'Jump to detail' }).click({ timeout: WAIT_MS });
  await expect(frame.locator('#detail')).toBeInViewport({ timeout: WAIT_MS });
  await frame.getByRole('link', { name: 'Outside directory' }).click({ timeout: WAIT_MS });
  await frame.getByRole('heading', { name: 'HTML File' }).waitFor({ timeout: WAIT_MS });

  // Each file is a step of its own, so Back leads through them and Refresh loads the one on the screen.
  const back = artifact.locator('[data-ticket-artifact-back]');
  for (const heading of ['Child artifact', 'Initial artifact']) {
    await back.click({ timeout: WAIT_MS });
    await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
    await frame.getByRole('heading', { name: heading, exact: true }).waitFor({ timeout: WAIT_MS });
  }
  expect(page.url()).toBe(artifactAddress);
  await expect(back).toBeDisabled({ timeout: WAIT_MS });
  writeFileSync(documentPath, retainedDocument.replace('Initial artifact', 'Refreshed artifact'), 'utf8');
  await artifact.locator('[data-ticket-artifact-refresh]').click({ timeout: WAIT_MS });
  await frame.getByRole('heading', { name: 'Refreshed artifact' }).waitFor({ timeout: WAIT_MS });
  await expect(artifact.locator('[data-ticket-artifact-back]')).toBeDisabled({ timeout: WAIT_MS });
  expect(await page.evaluate(() => (window as unknown as TestWindow).__artifactInPlaceMarker)).toBe('kept');
  expect(await page.locator(ticketSelector).count()).toBe(1);
  expect(await artifact.isVisible()).toBe(true);

  // A link to a page of the app opens in the app, also when it names the Ticket under the viewer.
  writeFileSync(documentPath, `<a href="/#/workspace/${ticketId}">Open the Ticket</a>`, 'utf8');
  await artifact.locator('[data-ticket-artifact-refresh]').click({ timeout: WAIT_MS });
  await frame.getByRole('link', { name: 'Open the Ticket' }).click({ timeout: WAIT_MS });
  await page.waitForURL(`${server.base}/#/workspace/${ticketId}`, { timeout: WAIT_MS });
  await expect(artifact).toHaveCount(0);

  writeFileSync(documentPath, '<h1>Standalone index</h1><a href="nested/child.html">Open child</a>', 'utf8');
  await page.goto(`${server.base}/#/preview?source=ticket&ticket=${ticketId}&path=previews%2Findex.html`);
  const standalone = page.locator('[data-file-preview-route]');
  const standaloneFrame = standalone.frameLocator('iframe[data-file-preview-html]');
  await standaloneFrame.getByRole('heading', { name: 'Standalone index' }).waitFor({ timeout: WAIT_MS });
  await standaloneFrame.getByRole('link', { name: 'Open child' }).click({ timeout: WAIT_MS });
  await standaloneFrame.getByRole('heading', { name: 'Child artifact' }).waitFor({ timeout: WAIT_MS });
  expect(await standalone.locator('iframe').getAttribute('sandbox')).toBeNull();

  await page.goto(`${server.base}/#/review`);
  const review = page.locator('section[data-screen="review"]');
  const currentFinal = review.locator('[data-deck-item]:not([data-deck-leaving]) [data-review-empty][data-review-final-count="0"]');
  await expect(currentFinal).toHaveCount(1, { timeout: WAIT_MS });
  await expect(review.locator('[data-deck-item]')).toHaveCount(1, { timeout: WAIT_MS });
  await expect(currentFinal).toBeVisible({ timeout: WAIT_MS });
  if (evidence) await page.screenshot({ path: join(evidence, 'combined-review-ui.png'), fullPage: true });

  writeFileSync(documentPath, retainedDocument, 'utf8');
  const artifactLink = `[Dock artifact](/files/tickets/${ticketId}/previews/index.html)`;
  const project = await api.post(server, '/api/projects', { name: 'Dock artifact proof' });
  const manager = await api.post(server, '/api/managers', { title: 'Dock manager', project_id: project.id });
  const { page_revision } = await api.get(server, `/api/managers/${manager.id}/page`);
  await api.patch(server, `/api/managers/${manager.id}/page`, {
    expected_revision: page_revision,
    page: { kind: 'headroom.page', version: 1, title: 'Dock manager', summary: '', blocks: [{ type: 'text', id: 'dock', text: artifactLink }] },
  });
  await page.goto(`${server.base}/#/workspace/manager/${manager.id}`);
  await page.locator('a:visible[href*="index.html"]').first().click();
  for (const [width, height, layout] of [
    [1440, 1000, 'desktop'],
    [390, 844, 'mobile'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page
      .locator('[data-ticket-artifact]')
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Initial artifact' })
      .waitFor({ timeout: WAIT_MS });
    await proveDockArtifactRetention(page, 'manager', layout, evidence);
  }

  const chiefConversation = 'dock-chief-artifact-proof';
  await api.post(server, `/api/test/signals/${chiefConversation}/start`, {});
  await bindConversation(server, 'agent', 'manager_chief', chiefConversation);
  await connectedMessage(
    server,
    chiefConversation,
    CHIEF,
    '# The artifact is ready\n\n' + artifactLink + '\n\n- Inspect the bottom control\n- Keep the form value',
  );
  await page.goto(`${server.base}/#/workspace/chief-of-staff`);
  await expect(page.locator('[data-conversation-unread-preview]')).toContainText('The artifact is ready', {
    timeout: WAIT_MS,
  });
  if (evidence) await page.screenshot({ path: join(evidence, 'chief-working-unread.png'), fullPage: true });
  await api.post(server, `/api/test/signals/${chiefConversation}/finish`, {});
  await expect(page.locator('[data-conversation-rest-line]')).toHaveText('Idle', { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-unread-preview]')).toContainText('Dock artifact');
  await page.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
  await page.locator('[data-message-card-open]:visible[href*="index.html"]').first().click();
  for (const [width, height, layout] of [
    [1440, 1000, 'desktop'],
    [390, 844, 'mobile'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page
      .locator('[data-ticket-artifact]')
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Initial artifact' })
      .waitFor({ timeout: WAIT_MS });
    await proveDockArtifactRetention(page, 'chief', layout, evidence);
  }
  if (evidence)
    writeFileSync(
      join(evidence, 'dock-connected-proof.json'),
      JSON.stringify(
        {
          hosts: ['Ticket', 'Manager', 'Chief'],
          viewports: ['1440x1000', '390x844'],
          retained: ['iframe identity', 'iframe source', 'form value', 'scroll', 'selection', 'draft'],
          bottom_control_accessible: true,
          elapsed_seconds: Math.round(performance.now() - startedAt) / 1000,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  await proveLivePageSwipes(server, ticketId, await newContext({ viewport: { width: 1000, height: 800 } }));
});

test('test_proposal_artifact_and_draft_stay_open_when_approval_moves_to_owner', async ({
  railServer,
  newContext,
}) => {
  // A background holder transfer must leave the open artifact DOM node and bar draft untouched,
  // and approval must submit the bumped proposal id.
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Proposal retention proof' });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Keep proposal artifact open across transfer',
    worker_type: 'coding',
    brief: 'Agreed brief.',
    project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  const ticketId = String(ticket.id);
  await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: CHIEF,
  });
  const filesRoot = ticketFilesDir(server, ticketId);
  mkdirSync(join(filesRoot, 'artifacts'), { recursive: true });
  writeFileSync(
    join(filesRoot, 'artifacts', 'proposal-note.md'),
    '# Proposal Evidence\n\nStays open across reviewer transfer.\n',
    'utf8',
  );
  await proposeAsWorker(
    server,
    ticketId,
    `Review [the proposal artifact](/files/tickets/${ticketId}/artifacts/proposal-note.md).`,
  );
  const before = await api.get(server, `/api/tickets?id=${ticketId}&detail=full`);
  const initialProposalId = Number(before.pending_proposal.proposal_id);

  const context = await newContext();
  const page = await openPage(context, server, `#/workspace/${ticketId}`, '[data-approval-block]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1440, height: 1000 });

  const approvalCard = page.locator('[data-approval-block]');
  await expect(approvalCard.locator('[data-reviewer-heading]')).toContainText('The Boss');
  await expect(approvalCard.locator('[data-reviewer-heading] [data-felt]')).toBeVisible();
  await approvalCard.locator('a[href*="proposal-note.md"]').click();
  await page.locator('[data-stage-sidebar-button]').click();

  const artifact = page.locator('[data-ticket-artifact]');
  const bar = artifact.locator('[data-artifact-bar]');
  await expect(artifact).toBeVisible({ timeout: WAIT_MS });
  await expect(bar).toBeVisible({ timeout: WAIT_MS });
  await expect(artifact.locator('[data-file-preview-markdown]')).toContainText(
    'Stays open across reviewer transfer.',
    { timeout: WAIT_MS },
  );

  const draftNote = 'Keep this note when approval moves to owner.';
  const noteInput = bar.locator('[data-revision-note]');
  await noteInput.fill(draftNote);

  await page.evaluate(() => {
    (window as unknown as TestWindow).__retainedProposalArtifact = document.querySelector('[data-ticket-artifact]');
  });

  await api.patch(server, `/api/tickets/${ticketId}`, {
    ceiling_holder: { kind: 'owner', id: 'owner' },
  });

  const liveCard = page.locator('[data-worker-live-card] [data-approval-block]');
  await expect(liveCard).toHaveAttribute('data-proposal-id', String(initialProposalId + 1), {
    timeout: WAIT_MS,
  });
  await expect(approvalCard.locator('[data-reviewer-heading]')).toContainText('Your review');
  // The User's drawing has its own colours for each theme, and a theme change repaints it in place.
  const userFace = approvalCard.locator('[data-reviewer-heading] [data-user-avatar]');
  const drawing = (): Promise<string> => userFace.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const dark = await drawing();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(drawing).not.toBe(dark);
  await expect(artifact).toBeVisible();
  await expect(bar).toBeVisible();
  await expect(noteInput).toHaveValue(draftNote);
  expect(
    await page.evaluate(
      () => document.querySelector('[data-ticket-artifact]') === (window as unknown as TestWindow).__retainedProposalArtifact,
    ),
  ).toBe(true);

  const evidence = process.env.REGULAR_STAFF_TICKET_EVIDENCE_DIR;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, 'proposal-artifact-after-transfer.png'), fullPage: true });
  }

  const decisionUrl = `${server.base}/api/tickets/${ticketId}/decision-operations/`;
  const approvedResponse = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(decisionUrl),
  );
  await bar.locator('[data-accept]').click();
  await bar.locator('[data-ceiling-picker-choice="needs_implementation"]').click();
  await bar.locator('[data-scope-holder="owner"]').click();

  const approved = await approvedResponse;
  await expectResponse(approved.ok(), true, approved);
  const payload = approved.request().postDataJSON();
  expect(payload.decision).toBe('approve');
  expect(payload.field).toBe('what_changes');
  expect(payload.message).toBe(draftNote);
  expect(payload.proposal_id).toBe(initialProposalId + 1);

  const result = await approved.json();
  expect(result.receipt.outcome).toBe('applied');
  await expect(artifact).toHaveCount(0, { timeout: WAIT_MS });

  const after = await api.get(server, `/api/tickets?id=${ticketId}&detail=full`);
  expect(after.stage).toBe('needs_implementation');
  expect(after.pending_proposal).toBeNull();
});

test('test_markdown_relative_links_and_failed_destinations_stay_in_the_viewer', async ({ railServer: server, newContext }) => {
  const started = performance.now();
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Relative artifact links', worker_type: 'coding', brief: 'Browser proof.',
    manager: { kind: 'chief', id: 'chief' },
  });
  const root = ticketFilesDir(server, ticket.id);
  mkdirSync(join(root, 'artifacts'), { recursive: true });
  mkdirSync(join(root, 'worktree'), { recursive: true });
  writeFileSync(join(root, 'worktree', 'secret.md'), 'Private bytes');
  writeFileSync(join(root, 'artifacts', 'source.md'),
    '# Source\n\n[Sibling](sibling.md)\n\n[JSON](receipt.json)\n\n[Missing](missing.md)\n\n[Private](../worktree/secret.md)\n\n[Refused](..%252fsecret.md)\n\n[HTML](page.html)');
  writeFileSync(join(root, 'artifacts', 'sibling.md'), '# Sibling evidence');
  writeFileSync(join(root, 'artifacts', 'receipt.json'), '{"receipt":1}');
  writeFileSync(join(root, 'artifacts', 'page.html'), '<base target="_top"><h1>HTML source</h1><a href="missing.html">Missing HTML</a>');
  const context = await newContext();
  const page = await openPage(context, server,
    `#/preview?source=ticket&ticket=${ticket.id}&path=artifacts%2Fsource.md`, '[data-file-preview-markdown]');
  const location = page.url();
  const viewer = page.locator('[data-ticket-artifact]:not([data-page-copy] *)');
  const file = viewer.locator(CURRENT_FILE);
  for (const [label, text] of [['Sibling', 'Sibling evidence'], ['JSON', '{"receipt":1}'], ['Missing', 'This file is not available'], ['Private', 'This file is not available']]) {
    await file.getByRole('link', { name: label, exact: true }).click();
    await expect(file).toContainText(text);
    expect(page.url()).not.toBe(location);
    await viewer.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
    await expect(file.getByRole('link', { name: 'Sibling', exact: true })).toBeVisible();
    expect(page.url()).toBe(location);
  }
  await file.getByRole('link', { name: 'Refused', exact: true }).click();
  await expect(file.locator('[data-file-unavailable]')).toContainText('This file is not available');
  expect(page.url()).toBe(location);
  await viewer.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
  await file.getByRole('link', { name: 'HTML', exact: true }).click();
  await viewer.frameLocator(CURRENT_HTML_FILE).getByRole('link', { name: 'Missing HTML' }).click();
  await expect(file.locator('[data-file-unavailable]')).toContainText('This file is not available');
  await viewer.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(viewer.frameLocator(CURRENT_HTML_FILE).getByRole('heading', { name: 'HTML source' })).toBeVisible();
  // A press on a page that still slides does nothing.
  await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(viewer).toHaveCount(0);
  console.log(`RELATIVE_ARTIFACT_LINKS seconds=${((performance.now() - started) / 1000).toFixed(3)}`);
});
