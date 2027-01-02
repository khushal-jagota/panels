import { keepHttpRequests } from './support/live_socket.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Locator, Route } from '@playwright/test';
import {
  expectResponse,
  WAIT_MS,
  agentHeaders,
  api,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openPage,
  openReviewPass,
  reviewTakesPresses,
  reviewFront,
  settleAnimations,
  proposeAsWorker,
  test,
  ticketPrincipal,
  type JsonObject,
} from './support/fixtures.ts';
import { expectSameTicketMark, post } from './support/conversation.ts';

async function marks(root: Locator, working: boolean, message: boolean): Promise<void> {
  for (const [kind, present] of [
    ['working', working && !message],
    ['message', message],
  ] as const) {
    await expect(root.locator(`[data-conversation-signal="${kind}"]`)).toHaveCount(Number(present), {
      timeout: WAIT_MS,
    });
  }
}

const WORKING_LINE = /^Working(?: for (?:[0-9]+h [0-9]+m|[0-9]+(?:s|m(?: [0-9]+s)?)))?$/;

test('test_exact_conversation_signals_cross_runtime_stream_and_surfaces', async ({
  signalServer,
  newContext,
}) => {
  const server = signalServer;
  const evidence = join(dirname(server.dbPath), 'evidence');
  mkdirSync(evidence);
  const project = await api.post(server, '/api/projects', { name: 'Signal proof' });
  const item = await api.post(server, '/api/managers', {
    title: 'Signal manager',
    project_id: project.id,
  });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Signal Worker',
    worker_type: 'coding',
    brief: 'Agreed brief.',
    manager: { kind: 'manager', id: item.id },
  });
  await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  const proposed = await fetch(server.base + `/api/tickets/${ticket.id}/propose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await agentHeaders(server, 'worker', ticket.id)) },
    body: JSON.stringify({ body: 'Quiet approval remains visible.', recap: 'Browser signal proof.' }),
  });
  await expectResponse(proposed.ok, true, proposed);
  const identities: Record<string, JsonObject> = {
    'proof-worker': { kind: 'ticket', id: ticket.id, label: 'Signal Worker' },
    'proof-supervisor': { kind: 'manager', id: item.id, label: 'Signal manager' },
    'proof-chief': { kind: 'chief', id: 'chief', label: 'Chief of Staff' },
  };
  for (const conversation of Object.keys(identities)) {
    await post(server, `/api/test/signals/${conversation}/start`);
    await post(server, `/api/test/signals/${conversation}/finish`);
  }
  await bindConversation(server, 'ticket', ticket.id, 'proof-worker');
  await bindConversation(server, 'agent', item.manager.agent_key, 'proof-supervisor');
  await bindConversation(server, 'agent', 'manager_chief', 'proof-chief');
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await openPage(context, server, '#/workspace?view=items', '[data-screen="workspace"]');
  await page.setViewportSize({ width: 1440, height: 1000 });
  const worker = page.locator(`.board-workspace-left [data-ticket-id="${ticket.id}"]`);
  const supervisor = page.locator(`[data-manager="${item.id}"] .item-head`);
  const chief = page.locator('[data-chief-destination]');
  const rows: Record<string, Locator> = {
    'proof-worker': worker,
    'proof-supervisor': supervisor,
    'proof-chief': chief,
  };

  async function rowMarks(conversation: string, row: Locator, working: boolean, message: boolean) {
    if (conversation === 'proof-worker') {
      await expect(row.locator('[data-approval-mark="owner"]')).toHaveCount(Number(!message), {
        timeout: WAIT_MS,
      });
      await expect(row.locator('[data-conversation-signal="message"]')).toHaveCount(Number(message), {
        timeout: WAIT_MS,
      });
      await expect(row.locator('[data-conversation-signal="working"]')).toHaveCount(0, {
        timeout: WAIT_MS,
      });
    } else {
      await marks(row, working, message);
    }
  }

  async function paneMarks(pane: Locator, working: boolean, message: boolean) {
    await expect(pane.locator('header [data-conversation-signal]')).toHaveCount(0, { timeout: WAIT_MS });
    const state = await pane.locator('[data-conversation-pane]').getAttribute('data-conversation-state');
    if (state === 'rest') {
      const line = pane.locator('[data-conversation-rest-line]');
      if (working) await expect(line).toHaveText(WORKING_LINE, { timeout: WAIT_MS });
      else await expect(line).not.toHaveText(WORKING_LINE, { timeout: WAIT_MS });
      await expect(pane.locator('[data-conversation-unread-preview]')).toHaveCount(Number(message), {
        timeout: WAIT_MS,
      });
    } else {
      await expect(pane.locator('[data-conversation-stop]')).toHaveCount(Number(working), {
        timeout: WAIT_MS,
      });
    }
  }

  for (const [conversation, row] of Object.entries(rows)) {
    await expect(row).toBeVisible({ timeout: WAIT_MS });
    await rowMarks(conversation, row, false, false);
  }
  await page.evaluate(() => {
    const w = window as any;
    w.signalProofEvents = [];
    w.signalProofReady = false;
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live`);
    w.signalProofStream = socket;
    socket.onopen = () =>
      socket.send(JSON.stringify({ op: 'hello', client: { kind: 'browser', device_id: 'signal-proof', version: '1' } }));
    socket.onmessage = (event: MessageEvent) => {
      const frame = JSON.parse(String(event.data));
      if (frame.kind === 'ready') w.signalProofReady = true;
      if (frame.kind === 'change') w.signalProofEvents.push('change');
    };
  });
  await page.waitForFunction(() => (window as any).signalProofReady === true, undefined, {
    timeout: WAIT_MS,
  });
  const observations: JsonObject[] = [];
  for (const [conversation, row] of Object.entries(rows)) {
    const before: number = await page.evaluate('window.signalProofEvents.length');
    await post(server, `/api/test/signals/${conversation}/start`);
    await rowMarks(conversation, row, true, false);
    await page.waitForFunction(
      (before: number) => (window as any).signalProofEvents.length > before,
      before,
      { timeout: WAIT_MS },
    );
    await post(server, `/api/test/signals/${conversation}/message`, identities[conversation]);
    await rowMarks(conversation, row, true, true);
    if (conversation === 'proof-worker') {
      await marks(supervisor, false, false);
      await marks(chief, false, false);
    }
    const pendingReads: Route[] = [];
    const deferRead = async (route: Route) => {
      pendingReads.push(route);
    };
    const readPattern = `**/api/conversation/conversations/${conversation}/owner-read`;
    await page.route(readPattern, deferRead);
    await row.click();
    const pane = page.locator('.board-workspace-right');
    await paneMarks(pane, true, true);
    await page.mouse.move(1400, 350);
    await expect(page.locator('[data-rail-hover-panel][aria-hidden="false"]')).toHaveCount(0);
    if (conversation === 'proof-worker') {
      const delivered = await post(server, `/api/tickets/${ticket.id}/conversation/send`, {
        conversation_id: conversation,
        sender_label: 'Owner',
        mode: 'steer',
        content: [{ piece: 'text', text: 'An ordinary owner reply.' }],
      });
      expect(delivered).toEqual({ conversation_id: conversation, fate: 'injected' });
      await paneMarks(pane, true, false);
      await post(server, `/api/test/signals/${conversation}/message`, identities[conversation]);
      await paneMarks(pane, true, true);
    }
    await captureSuccess(page, join(evidence, `${conversation}-page-message.png`));
    const expand = pane.locator('[data-conversation-expand]');
    if (await expand.isVisible()) {
      const request = page.waitForRequest(readPattern, { timeout: WAIT_MS });
      await expand.click();
      await request;
      await expect(page.locator('[data-conversation-state="opened"]')).toBeVisible();
    }
    expect(pendingReads.length, 'An eligible open conversation must acknowledge its message').toBeGreaterThan(0);
    for (const readRoute of [...pendingReads]) {
      observations.push({ conversation, browser_read: readRoute.request().postData() });
      await readRoute.continue();
    }
    await page.unroute(readPattern, deferRead);
    await paneMarks(pane, true, false);
    await rowMarks(conversation, row, true, false);
    await post(server, `/api/test/signals/${conversation}/finish`);
    await paneMarks(pane, false, false);
    await rowMarks(conversation, row, false, false);
    // The turn ended, and the home watches the checks of a pull request for this agent.
    const { kind, id } = identities[conversation]!;
    await post(server, `/api/test/signals/${conversation}/check-wait`, { kind, id });
    const waiting = pane.getByText('Waiting for GitHub checks', { exact: true }).first();
    await expect(waiting).toBeVisible({ timeout: WAIT_MS });
    await expect(pane.locator('[data-conversation-stop]')).toHaveCount(0);
    await rowMarks(conversation, row, true, false);
    await captureSuccess(page, join(evidence, `${conversation}-check-wait.png`));
    await post(server, `/api/test/signals/${conversation}/check-wait/end`, { kind, id });
    await expect(waiting).toHaveCount(0, { timeout: WAIT_MS });
    await rowMarks(conversation, row, false, false);
    await page.evaluate("location.hash = '#/workspace?view=items'");
    await expect(row).toBeVisible({ timeout: WAIT_MS });
    await rowMarks(conversation, row, false, false);
  }
  const events: string[] = await page.evaluate('window.signalProofEvents');
  expect(events.length > 0 && [...new Set(events)].join() === 'change', JSON.stringify(events)).toBe(true);
  writeFileSync(
    join(evidence, 'observations.json'),
    JSON.stringify(
      {
        observations,
        change_events: events,
        server: server.base,
        db_path: server.dbPath,
        backend: 'scripted adapter; real conversation core; real fixed refresh window',
      },
      null,
      2,
    ),
  );
  await page.evaluate('window.signalProofStream.close()');
});

test('test_combined_review_approval_reply_and_bounded_read_reach_canonical_writers', async ({
  signalServer,
  newContext,
}) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Review message proof' });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Reply in review',
    worker_type: 'coding',
    brief: 'Approved task.',
    project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  const identity = String(ticket.id);
  await decide(server, identity, `approve-brief-${identity}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  const note = join(dirname(server.dbPath), 'files', 'tickets', identity, 'note.html');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, '<h1>Reviewed file</h1>', 'utf-8');
  const noteLink = `[the note](/files/tickets/${identity}/note.html)`;
  await proposeAsWorker(
    server,
    identity,
    `The proposal remains beside the conversation. See ${noteLink}.`,
  );
  const conversation = 'review-reply-proof';
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'ticket', identity, conversation);
  const sender = ticketPrincipal(identity);
  await connectedMessage(
    server,
    conversation,
    sender,
    `Please answer this displayed message about ${noteLink}.`,
  );
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await openReviewPass(context, server, '[data-review-card]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const ticketCard = page.locator(`[data-review-ticket-card][data-ticket-id="${identity}"]`);
  const card = ticketCard.locator('[data-review-item-type="message"]');
  await expect(card.locator('[data-review-message-sequence]')).toHaveCount(1, { timeout: WAIT_MS });
  const bound = Number.parseInt(
    (await card.locator('[data-review-message-sequence]').getAttribute('data-review-message-sequence')) ||
      '0',
    10,
  );
  const badge = page.locator('[data-review-badge]').first();
  await expect(badge).toHaveText('1');
  await expect(page.locator('[data-review-ticket-card]')).toHaveCount(1);
  const proposal = (await api.get(server, `/api/tickets?id=${identity}&detail=full`)).pending_proposal;
  await expect(ticketCard.locator('[data-accept]')).toBeVisible({ timeout: WAIT_MS });
  await captureSuccess(page, 'connected-review-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await captureSuccess(page, 'connected-review-narrow.png');
  await page.setViewportSize({ width: 1440, height: 1000 });
  const artifact = page.locator('[data-ticket-artifact]');
  const bar = artifact.locator('[data-artifact-bar]');
  await card.locator('a[href*="note.html"]').click();
  await expect(bar.locator('[data-review-reply]')).toBeVisible();
  await expect(bar.locator('[data-accept]')).toHaveCount(0);
  await artifact.locator('[data-ticket-artifact-close]').click();
  await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
  await ticketCard.locator('[data-approval-block] a[href*="note.html"]').click();
  await expect(bar.locator('[data-accept]')).toBeVisible();
  await expect(bar.locator('[data-review-reply]')).toHaveCount(0);
  await expect(page.locator('[data-deck-layer]')).toHaveCSS('transform', 'none');
  await expect(page.locator('[data-deck-layer]')).toHaveCSS('opacity', '1');
  const gap = await page.evaluate(
    () =>
      document.querySelector('[data-artifact-bar]')!.getBoundingClientRect().top -
      document.querySelector('.ticket-artifact-body')!.getBoundingClientRect().bottom,
  );
  expect(gap).toBe(0);
  await bar.locator('[data-accept]').click();
  await bar.locator('[data-ceiling-picker-choice="needs_implementation"]').click();
  const decisionUrl = `${server.base}/api/tickets/${identity}/decision-operations/`;
  const approvedResponse = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(decisionUrl),
  );
  await bar.locator('[data-ceiling-picker-choice="owner"]').click();
  const approved = await approvedResponse;
  await expectResponse(approved.ok(), true, approved);
  const approvalBody = approved.request().postDataJSON();
  expect(approvalBody !== null && typeof approvalBody === 'object' && !Array.isArray(approvalBody)).toBe(
    true,
  );
  expect(approvalBody.decision).toBe('approve');
  expect(approvalBody.field).toBe('what_changes');
  expect(approvalBody.proposal_id).toBe(proposal.proposal_id);
  const approvalResult = await approved.json();
  expect(approvalResult.receipt_contract).toBe(1);
  const receipt = approvalResult.receipt;
  expect(receipt.operation_id).toBe(approved.url().slice(decisionUrl.length));
  expect(receipt.operation_id).toBeTruthy();
  expect(receipt.ticket_id).toBe(identity);
  expect(receipt.decision).toBe('approve');
  expect(receipt.field).toBe('what_changes');
  expect(receipt.proposal_id).toBe(proposal.proposal_id);
  expect(receipt.outcome).toBe('applied');
  expect(receipt.error).toBeNull();
  expect(receipt.transition.proposal_id).toBe(receipt.proposal_id);
  const canonical = await api.get(server, `/api/tickets?id=${identity}&detail=full`);
  for (const field of ['stage', 'ceiling', 'ceiling_holder', 'ticket_status']) {
    expect(receipt.transition[field]).toEqual(canonical[field]);
  }
  expect(canonical.field_values.what_changes).toBe(proposal.body);
  expect(canonical.pending_proposal).toBeNull();
  await expect(artifact).toHaveCount(0);
  await expect(ticketCard.locator('[data-approval-block]')).toHaveCount(0);
  await expect(card.locator('[data-review-message-sequence]')).toHaveCount(1);
  await expect(badge).toHaveText('1');
  await card.locator('[data-review-reply]').fill('The reply reaches this conversation once.');
  const submitted: JsonObject[] = [];

  await page.route(
    `**/api/tickets/${identity}/conversation/send`,
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body !== null && typeof body === 'object' && !Array.isArray(body)).toBe(true);
      submitted.push(body);
      await connectedMessage(server, conversation, sender, 'This newer message stays unread.');
      await expect(ticketCard.getByText('This newer message stays unread.')).toBeVisible();
      await route.continue();
    },
    { times: 1 },
  );
  const sentResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/tickets/${identity}/conversation/send`),
  );
  await card.locator('[data-review-send]').click();
  const sent = await sentResponse;
  await expectResponse(sent.ok(), true, sent);
  expect(await sent.json()).toMatchObject({
    conversation_id: conversation,
    fate: 'accepted',
    message_id: submitted[0].sender_message_id,
  });
  expect(submitted[0].conversation_id).toBe(conversation);
  expect(bound).toBe(2);
  expect(submitted[0].owner_read_through_sequence).toBe(bound);
  // Acceptance can precede delivery. The steer records the prompt and the read mark together.
  await page.waitForFunction(
    async ({ conversation, identity }) => {
      const endpoint = `/api/conversation/conversations/${conversation}/history?limit=100&after=0`;
      const response = await fetch(endpoint);
      const value = await response.json();
      const rows = Array.isArray(value) ? value : value.events;
      return rows.some(
        (row: any) => row.kind === 'prompt' && row.payload.sender_message_id === identity,
      );
    },
    { conversation, identity: submitted[0].sender_message_id as string },
    { timeout: WAIT_MS },
  );
  let snapshot = await api.get(server, `/api/conversation/conversations/${conversation}`);
  expect(snapshot.owner_read_through_sequence).toBe(bound);
  await expect(card.locator('[data-review-outgoing]')).toHaveCount(0);
  await expect(card.locator('[data-review-reply]')).toHaveCount(1);
  expect(snapshot.held_prompts).toEqual([]);
  await captureSuccess(page, 'review-reply-steered.png');
  await post(server, `/api/test/signals/${conversation}/finish`);
  await expect(page.locator('[data-deck-leaving]')).toHaveCount(0);
  await expect(card.locator('[data-review-message-sequence]')).toHaveCount(1);
  await expect(card.locator('.review-message-run')).toHaveText('This newer message stays unread.');
  await expect(badge).toHaveText('1');
  snapshot = await api.get(server, `/api/conversation/conversations/${conversation}`);
  expect(snapshot.owner_read_through_sequence).toBe(bound);
  const events: { kind: string; payload: { sender_message_id?: string; mode?: string } }[] =
    (await api.get(server, `/api/conversation/conversations/${conversation}/history?limit=100`)).events;
  const prompts = events.filter(
    (event) => event.kind === 'prompt' && event.payload.sender_message_id === submitted[0].sender_message_id,
  );
  expect(prompts).toHaveLength(1);
  expect(prompts[0].payload.mode).toBe('steer');
  const displayedBound = Number.parseInt(
    (await card.locator('[data-review-message-sequence]').getAttribute('data-review-message-sequence')) ||
      '0',
    10,
  );
  const reads: JsonObject[] = [];

  await page.route(
    `**/api/conversation/conversations/${conversation}/owner-read`,
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body !== null && typeof body === 'object' && !Array.isArray(body)).toBe(true);
      reads.push(body);
      await connectedMessage(
        server,
        conversation,
        sender,
        'This message arrives after the displayed read boundary.',
      );
      await route.continue();
    },
    { times: 1 },
  );
  // A press in the first moment of a card does nothing.
  await settleAnimations(page);
  const readResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/conversations/${conversation}/owner-read`),
  );
  await card.locator('[data-review-mark-read]').click();
  const read = await readResponse;
  await expectResponse(read.ok(), true, read);
  expect(reads).toEqual([{ through_sequence: 0, finished_sequences: [displayedBound] }]);
  snapshot = await api.get(server, `/api/conversation/conversations/${conversation}`);
  expect(snapshot.owner_read_through_sequence).toBe(displayedBound);
  await expect(reviewFront(page).locator('[data-review-final-status]')).toHaveText('1 new. Ready to review.');
  await reviewTakesPresses(page);
  await reviewFront(page).locator('[data-review-return="new"]').click();
  await expect(page.locator('[data-deck-leaving]')).toHaveCount(0);
  await expect(card.locator('[data-review-message-sequence]')).toHaveCount(1);
  await expect(card.locator('.review-message-run')).toHaveText(
    'This message arrives after the displayed read boundary.',
  );
  await expect(badge).toHaveText('1');
  const replacement = 'review-replacement-proof';
  await captureSuccess(page, 'review-before-replacement.png');
  await post(server, `/api/test/signals/${replacement}/start`);
  await bindConversation(server, 'ticket', identity, replacement);
  // What the owner reads stays until the owner leaves it.
  await expect(card.locator('.review-message-run')).toContainText('This message arrives after the displayed read boundary.');
  await card.getByRole('button', { name: 'Next card' }).click({ timeout: WAIT_MS });
  await expect(page.locator('[data-review-final-count="0"]')).toBeVisible({ timeout: WAIT_MS });
  await expect(badge).toHaveCount(0);
  await expect(ticketCard).toHaveCount(0);
  snapshot = await api.get(server, `/api/conversation/conversations/${conversation}`);
  expect(snapshot.owner_read_through_sequence).toBe(displayedBound);
  await captureSuccess(page, 'review-after-replacement.png');
  await page.goto(`${server.base}/#/workspace/${identity}?conversation=${conversation}`);
  const pane = page.locator('[data-conversation-pane]');
  await expect(pane).toHaveAttribute('data-conversation-id', conversation);
  await expect(pane).toHaveAttribute('data-conversation-read-only', 'true');
  await expect(pane).toHaveAttribute('data-conversation-state', 'opened');
  await captureSuccess(page, 'review-earlier-conversation.png');
});

test('test_a_running_turn_with_an_open_ask_reads_as_waiting_everywhere', async ({
  signalServer,
  newContext,
}) => {
  const server = signalServer;
  const evidence = join(dirname(server.dbPath), 'evidence');
  mkdirSync(evidence, { recursive: true });
  const project = await api.post(server, '/api/projects', { name: 'Activity proof' });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Ask while working',
    worker_type: 'coding',
    brief: 'Agreed brief.',
    project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await post(server, '/api/test/signals/activity-ask/start');
  await bindConversation(server, 'ticket', String(ticket.id), 'activity-ask');
  await post(server, '/api/test/signals/activity-ask/backend-news', {
    events: [
      {
        kind: 'permission_asked',
        ask_id: 'ask-activity',
        title: 'Run the migration?',
        detail: 'npm run migrate',
        options: [
          { option_id: 'once', label: 'Allow once', option_kind: 'allow_once' },
          { option_id: 'deny', label: 'Deny', option_kind: 'reject_once' },
        ],
      },
    ],
  });
  await expect
    .poll(async () => await api.get(server, `/api/tickets?detail=full&id=${ticket.id}`), {
      timeout: WAIT_MS,
    })
    .toMatchObject({ conversation_activity: 'waiting_for_you', group: 'awaiting_answer' });
  const context = await newContext();
  const page = await openPage(context, server, '#/chief', '[data-manager-children="chief:chief"]');
  await page.setViewportSize({ width: 1440, height: 1000 });
  const worker = page.locator(`.board-workspace-left [data-ticket-id="${ticket.id}"]`);
  await expect(worker).toBeVisible({ timeout: WAIT_MS });
  await worker.hover();
  const preview = page.locator('[data-rail-hover-panel][aria-hidden="false"]');
  await expect(preview.locator('[data-preview-activity]')).toHaveText(
    'Needs your permission',
    { timeout: WAIT_MS },
  );
  await expect(worker.locator('.rail-mark-name')).toHaveText('Needs your permission');
  await worker.locator('.rail-mark').hover();
  await expect(worker.locator('.rail-mark-name')).toBeHidden();
  await expect(preview.locator('.doing .current')).toContainText('Needs your permission at');
  await captureSuccess(page, join(evidence, 'permission-sidebar.png'));
  const group = page.locator('[data-manager-children="chief:chief"] [data-workspace-group="awaiting_answer"]');
  const heading = group.getByRole('button', { name: /Needs your answer/ });
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
  await heading.hover();
  await expect(preview).toBeHidden();
  const pageRow = group.locator(`[data-ticket-id="${ticket.id}"]`);
  await expectSameTicketMark(worker, pageRow);
  await pageRow.hover({ timeout: WAIT_MS });
  await expect(preview).toBeHidden();
  await pageRow.click();
  const pane = page.locator('.board-workspace-right');
  await page.mouse.move(1400, 350);
  await expect(page.locator('[data-worker-live-card] .rail-mark-name')).toHaveText('Needs your permission');
  const line = pane.locator('[data-conversation-rest-line]');
  if (await line.isVisible()) await expect(line).toHaveText('Needs your permission', { timeout: WAIT_MS });
  await expect(pane.getByText(/^Working for /)).toHaveCount(0);
  await captureSuccess(page, join(evidence, 'activity-waiting.png'));
  // The card of a low sidebar row stays beside the cursor, and a press on it never answers the request below.
  // At a narrow desktop width the preview overlaps both answers in the horizontal row.
  await page.setViewportSize({ width: 760, height: 820 });
  for (const title of ['Garden shop', 'Harbor notes', 'Kitchen', 'Bakery', 'Book corner', 'Bike repair', 'Flower stall', 'Music room', 'Toy shop'])
    await api.post(server, '/api/managers', { title, project_id: project.id });
  const lowRow = page.locator('.manager-card', { hasText: 'Toy shop' }).locator('a.item-head');
  await lowRow.hover({ timeout: WAIT_MS });
  await expect(preview).toContainText('Toy shop');
  await captureSuccess(page, join(evidence, 'hover-beside-request.png'));
  const row = (await lowRow.boundingBox())!;
  await expect.poll(async () => {
    const card = (await preview.boundingBox())!;
    return card.y <= row.y + row.height / 2 && card.y + card.height >= row.y + row.height / 2;
  }).toBe(true);
  // The keyboard holds the card open, so the pointer can press it without a race.
  const answers: string[] = [];
  await page.route('**/api/**', (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    answers.push(`${route.request().url()} ${route.request().postData()}`);
    return route.abort();
  });
  const press = async (name: RegExp, covered: boolean) => {
    const button = (await pane.getByRole('button', { name }).boundingBox())!;
    const point = { x: button.x + 20, y: button.y + 10 };
    const hitsPreview = await page.evaluate(({ x, y }) =>
      !!document.elementFromPoint(x, y)?.closest('[data-rail-hover-panel]'), point);
    expect(hitsPreview).toBe(covered);
    await page.mouse.click(point.x, point.y);
  };
  for (const name of [/Allow once/, /Deny/]) {
    await page.mouse.move(745, 100);
    await expect(preview).toBeHidden();
    await page.locator('.manager-card', { hasText: 'Toy shop' }).locator('a.item-head').focus();
    // Tab alone after a click goes to the box of the page.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(preview).toContainText('Toy shop');
    await settleAnimations(page);
    await press(name, true);
    await expect(preview).toBeHidden();
    expect(answers).toEqual([]);
  }
  await press(/Deny/, false);
  await expect.poll(() => answers.join()).toContain('deny');
  await page.unroute('**/api/**');
  await post(server, '/api/test/signals/activity-ask/finish');
});
