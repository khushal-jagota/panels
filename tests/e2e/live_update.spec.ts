import { update_card } from '../../server/environments/updates/logic/card.ts';
import type { MachineUpdateState, UpdateCardFacts } from '../../server/environments/updates/view_contracts.d.ts';
import type { Page, WebSocketRoute } from '@playwright/test';
import { keepHttpRequests } from './support/live_socket.ts';
import {
  WAIT_MS, api, captureSuccess, cli, decide, expect, openPage, openReviewPass, proposeAsWorker, settleAnimations, test,
  type ServerHandle,
} from './support/fixtures.ts';

const RECAP_SEED = 'Recap as it stood before anyone started typing.';
const FIRST_HALF = ' Composed the first half,';
const SECOND_HALF = ' and the second half after the change.';

type TestWindow = Window & {
  __composer: { editor: HTMLElement; scroller: Element };
  __plannerDebug: { flushes: number };
  __documentMark?: string;
};

const CAPTURE_COMPOSER = (selector: string): number => {
  const editor = document.querySelector(selector) as HTMLElement;
  editor.scrollIntoView({ block: 'start' });
  let node = editor.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    const scrolls = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (scrolls && node.scrollHeight > node.clientHeight + 1) break;
    node = node.parentElement;
  }
  const scroller = node || document.scrollingElement!;
  (window as unknown as TestWindow).__composer = { editor, scroller };
  return scroller.scrollTop;
};

const FOCUS_AT_END = (): void => {
  const editor = (window as unknown as TestWindow).__composer.editor;
  editor.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

async function setRecap(server: ServerHandle, ticketId: string, recap: string): Promise<void> {
  await api.patch(server, `/api/tickets/${ticketId}`, { recap });
}

async function flushes(page: Page): Promise<number> {
  return Number(await page.evaluate(() => (window as unknown as TestWindow).__plannerDebug.flushes));
}

async function waitForFlush(page: Page, previous: number): Promise<void> {
  await page.waitForFunction(
    (previous) => (window as unknown as TestWindow).__plannerDebug.flushes > previous,
    previous,
    { timeout: WAIT_MS },
  );
}

async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as TestWindow).__documentMark = 'same document';
  });
}

async function assertSameDocument(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as TestWindow).__documentMark)).toBe('same document');
}

test('test_composing_survives_a_change_to_the_same_ticket', async ({ server, newContext }) => {
  const ticketId = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({
        worker_type: 'coding',
        title: 'Composer ticket before the change',
        brief: 'Agreed brief.',
        manager: { kind: 'chief', id: 'chief' },
      }),
      settleBrief: true,
    })
  ).id as string;
  await setRecap(server, ticketId, RECAP_SEED);

  const page = await openPage(
    await newContext(),
    server,
    `#/workspace/${ticketId}`,
    `section[data-screen="ticket"][data-ticket-id="${ticketId}"]`,
  );
  await page.setViewportSize({ width: 1280, height: 400 });

  const composer = '[data-recap] [data-markdown-inline-edit]';
  await page.locator(composer).waitFor({ state: 'visible', timeout: WAIT_MS });
  const scrollTop = await page.evaluate(CAPTURE_COMPOSER, composer);
  expect(scrollTop, String(scrollTop)).toBeGreaterThan(0);

  await page.evaluate(FOCUS_AT_END);
  await page.keyboard.type(FIRST_HALF);
  await page.waitForFunction(
    (text) => (window as unknown as TestWindow).__composer.editor.textContent!.includes(text),
    FIRST_HALF.trim(),
    { timeout: WAIT_MS },
  );

  const before = await flushes(page);
  await markPage(page);
  await api.patch(server, `/api/tickets/${ticketId}`, { title: 'Composer ticket after the change' });

  await waitForFlush(page, before);
  await page
    .locator('.ticket-title', { hasText: 'Composer ticket after the change' })
    .waitFor({ state: 'visible', timeout: WAIT_MS });

  await page.keyboard.type(SECOND_HALF);

  const state = await page.evaluate(() => {
    const { editor, scroller } = (window as unknown as TestWindow).__composer;
    return {
      focused: document.activeElement === editor,
      stillAttached: editor.isConnected,
      text: editor.textContent,
      scrollTop: scroller.scrollTop,
    };
  });
  expect(state.stillAttached).toBe(true);
  expect(state.focused).toBe(true);
  expect(state.text).toBe(RECAP_SEED + FIRST_HALF + SECOND_HALF);
  expect(state.scrollTop).toBe(scrollTop);
  await assertSameDocument(page);
});

// The timer test covers short drops, and web/tests/review-decision.test.ts covers the sending.
// Only a real reconnect proves that the app sends the decisions made in the drop, each one
// once, and that the open page clears the warning and follows later changes without a reload.
test('test_a_sustained_live_socket_drop_shows_the_card_and_the_screen_follows_again', async ({ railServer: server, newContext }) => {
  const tickets: string[] = [];
  for (const title of ['Socket drop one', 'Socket drop two', 'Socket drop three']) {
    const id = (
      await cli(server, ['ticket', 'create', '--input-json', '-'], {
        stdin: JSON.stringify({ worker_type: 'coding', title, brief: 'Agreed brief.', manager: { kind: 'chief', id: 'chief' } }),
      })
    ).id as string;
    await decide(server, id, `brief-${id}`, {
      decision: 'approve', field: 'brief', next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' },
    });
    await proposeAsWorker(server, id, `${title}: a proposal to decide.`);
    tickets.push(id);
  }
  const context = await newContext();
  const sockets: WebSocketRoute[] = [];
  const reconnect = Promise.withResolvers<void>();
  await context.routeWebSocket(/\/api\/live$/, async (socket) => {
    sockets.push(socket);
    // The automatic retry normally succeeds before the five-second warning.
    if (sockets.length > 1) await reconnect.promise;
    socket.connectToServer();
  });
  const sent: string[] = [];
  context.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/decision-operations/')) sent.push(request.url());
  });
  const page = await openReviewPass(context, server, '[data-review-ticket-card] [data-accept]');
  expect(sockets).toHaveLength(1);
  await markPage(page);
  const card = page.locator('.status-card[data-connection-status]:visible').first();
  const review = page.locator('[data-deck-item]:not([data-deck-leaving])');
  const decided: string[] = [];
  try {
    await sockets[0]!.close({ code: 1012, reason: 'cut by the test' });
    await expect(card).toHaveAttribute('data-status-state', 'unreachable', { timeout: WAIT_MS });
    await expect(card).toContainText("Can't reach Regular Staff");
    await expect(page.locator('[data-navigation-health]')).toHaveCount(0);
    for (const note of ['Measure it first.', 'Ask for a second price.']) {
      const title = (await review.locator('.review-ticket-title').innerText()).trim();
      await review.locator('[data-review-revision-input]').fill(note);
      await review.locator('[data-send-back]').click();
      // The card leaves with no answer, and the next one can be decided too.
      await expect(review.locator('.review-ticket-title')).not.toHaveText(title, { timeout: WAIT_MS });
      // The next card slides in, and a press on a moving button can land on the one beside it.
      await settleAnimations(page);
      decided.push(title);
    }
    await expect(card).toContainText("2 decisions go when you're back.");
    await expect(page.locator('.ticket-row [data-rail-mark="waiting"]')).toHaveCount(2);
    expect(sent, 'nothing is sent while the connection is down').toEqual([]);
    await captureSuccess(page, 'live-socket-unreachable.png');
  } finally {
    reconnect.resolve();
  }
  await expect(card).toContainText('2 decisions went through.', { timeout: WAIT_MS });
  await expect(page.locator('.status-card[data-status-state="unreachable"]:visible')).toHaveCount(0, { timeout: WAIT_MS });
  expect(sockets).toHaveLength(2);
  expect(sent).toHaveLength(2);
  let ticketId = '';
  for (const id of tickets) {
    const ticket = await api.get(server, `/api/tickets?detail=full&id=${id}`);
    expect(ticket.pending_proposal === null, ticket.title).toBe(decided.includes(ticket.title));
    if (ticket.pending_proposal) ticketId = id;
  }
  await page.evaluate((id) => { window.location.hash = `#/workspace/${id}`; }, ticketId);
  await page.locator(`section[data-screen="ticket"][data-ticket-id="${ticketId}"]`).waitFor({ timeout: WAIT_MS });
  await api.patch(server, `/api/tickets/${ticketId}`, { title: 'Socket drop after' });
  await page.locator('.ticket-title', { hasText: 'Socket drop after' }).waitFor({ state: 'visible', timeout: WAIT_MS });
  await assertSameDocument(page);
  await captureSuccess(page, 'live-socket-recovered.png');
  await test.step('the recovered sidebar takes over a late machine after reload', () => checkMachineRetry(page));
});

async function checkMachineRetry(page: Page): Promise<void> {
  // Later status polls otherwise travel over the socket and bypass the HTTP fixture.
  await keepHttpRequests(page.context());
  const sha = await page.locator('meta[name="panels-app-sha"]').getAttribute('content') || '2'.repeat(40);
  const desk: MachineUpdateState = {
    machine_id: 'desk', name: 'Desk', platform: 'linux', present: false, state: 'waiting',
    attempt_id: 'install', request_id: 'first', changed: true, build_id: 'old', target_build_id: 'new',
    can_retry: false, detail: null,
  };
  const older = { ...desk, machine_id: 'other', name: 'Other', attempt_id: 'earlier' };
  let installing = true;
  await page.route('**/api/updates', async route => {
    const facts: UpdateCardFacts = {
      state: installing ? 'updating' : 'up_to_date', app_sha: sha, available: null, allowed_actions: [],
      attempt: {
        attempt_id: 'install', from_sha: '1'.repeat(40), to_sha: sha, state: installing ? 'installing' : 'done',
        detail: null, deadline_at: null, interruption: null,
      },
      detail: null, interruption: { stops_agents: false, agents: [], machine_ids: [] },
      machines: [desk, older], available_machines: [], client_versions: [], writes_admitted: !installing,
    };
    await route.fulfill({ json: { ...facts, deadline_at: null, write_pause_reason: installing ? 'update' : null,
      card: update_card(facts) } });
  });
  await page.reload();
  const cover = page.locator('[data-update-cover][open]');
  await expect(cover).toHaveAttribute('data-update-phase', 'updating', { timeout: WAIT_MS });

  // A short false success can disappear before the retry button is visible.
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-update-phase="done"], [data-status-state="done"]'))
        document.documentElement.dataset.sawSuccess = 'yes';
    }).observe(document, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-update-phase', 'data-status-state'] });
  });
  installing = false;
  await page.reload();
  await page.locator('[data-update-attempt="install"]').first().waitFor({ state: 'attached' });
  await expect(cover).toHaveCount(0, { timeout: WAIT_MS });
  await expect(page.locator('html')).not.toHaveAttribute('data-saw-success', 'yes');

  desk.state = 'failed';
  desk.present = desk.can_retry = true;
  const retry = page.locator('[data-status-action="retry_machines"]:visible').first();
  await expect(retry).toHaveAccessibleName("Desk didn't update", { timeout: WAIT_MS });
  await captureSuccess(page, 'machine-retry.png');
  const retryPath = '**/api/updates/attempts/install/machines/desk/retry';
  await page.route(retryPath, async route => {
    desk.state = 'updating';
    desk.can_retry = false;
    desk.request_id = 'second';
    await route.fulfill({ json: { machine: desk } });
  });
  const [request] = await Promise.all([page.waitForRequest(retryPath), retry.click()]);
  expect(request.method()).toBe('POST');
  await expect(retry).toBeHidden({ timeout: WAIT_MS });
  await expect(page.locator('html')).not.toHaveAttribute('data-saw-success', 'yes');
  desk.state = 'current';
  desk.changed = false;
  desk.build_id = desk.target_build_id;
  await expect(page.locator('[data-status-state="done"]:visible').first().locator(".title")).toHaveText('Updated', { timeout: WAIT_MS });
  await captureSuccess(page, 'machine-updated.png');
}
