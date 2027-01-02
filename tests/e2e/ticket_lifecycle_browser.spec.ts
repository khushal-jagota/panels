import { chooseLens } from './support/conversation.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  expectResponse,
  WAIT_MS,
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openPage,
  proposeAsWorker,
  startConversation,
  test,
  ticketPrincipal,
} from './support/fixtures.ts';

test('test_ticket_backlog_resume_and_settled_discovery', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Lifecycle proof' });
  const item = await api.post(server, '/api/managers', {
    title: 'Synthetic lifecycle review',
    project_id: project.id,
  });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Synthetic ticket with retained evidence',
    worker_type: 'coding',
    brief: 'A synthetic brief for browser verification.',
    manager: { kind: 'manager', id: item.id },
  });
  const ticketId = String(ticket.id);
  const artifactHref = `/files/tickets/${ticketId}/evidence.md`;
  const artifact = join(server.root, 'files', 'tickets', ticketId, 'evidence.md');
  mkdirSync(dirname(artifact), { recursive: true });
  writeFileSync(artifact, '# Retained evidence\n\nThis file remains available while work is deferred.');
  const approved = await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  const proposal = `Pending success evidence survives deferral. [Original artifact](${artifactHref})`;
  await proposeAsWorker(server, ticketId, proposal);
  await startConversation(server, 'synthetic-lifecycle-conversation');
  await bindConversation(server, 'ticket', ticketId, 'synthetic-lifecycle-conversation');

  const transcript = 'Conversation evidence remains readable after deferral.';
  await connectedMessage(server, 'synthetic-lifecycle-conversation', ticketPrincipal(ticketId), transcript);
  const path = `/api/tickets?detail=full&id=${ticketId}`;
  const before = await api.get(server, path);
  const page = await openPage(
    await newContext(),
    server,
    `#/workspace/item/${item.id}/${ticketId}`,
    '[data-page-actions]',
  );
  page.setDefaultTimeout(WAIT_MS);
  const lifecycleViewport = { width: 560, height: 1100 };
  await page.setViewportSize(lifecycleViewport);
  const worker = page.locator('[data-screen="ticket"]:not([data-page-copy] *)');
  await expect(worker.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  const brief = worker.locator('[data-stage-state][data-field="brief"]');
  const heading = brief.locator('.step');
  await heading.click();
  await brief.locator('[data-markdown-inline-edit]').click();
  await page.keyboard.press('Control+End');
  const addition = ' Keep the original evidence.';
  await page.keyboard.insertText(addition);
  const edit = page.waitForResponse(response =>
    response.request().method() === 'PATCH' && response.url().endsWith(`/api/tickets/${ticketId}`));
  await heading.click();
  const saved = await edit;
  await expectResponse(saved.ok(), true, saved);
  await expect(worker.locator('[data-ticket-retire-action]')).toHaveCount(0);
  const lifecycleAction = worker.locator('[data-page-action="backlog"]');
  const openPageMenu = () => worker.locator('[data-page-actions]').click();
  const expectLifecycleAction = async (label: string) => {
    await openPageMenu();
    await expect(lifecycleAction).toHaveText(label);
    await page.keyboard.press('Escape');
    await expect(lifecycleAction).toHaveCount(0);
  };
  await expect(worker.locator('[data-ticket-actions]')).toHaveCount(0);
  const backlogPromise = page.waitForResponse((response) => response.url().endsWith(`/${ticketId}/backlog`));
  await openPageMenu();
  await lifecycleAction.click();
  const backlogResponse = await backlogPromise;
  await expectResponse(backlogResponse.ok(), true, backlogResponse);
  const deferred = await api.get(server, path);
  expect(deferred.field_values.brief).toBe(approved.field_values.brief + addition);
  expect(deferred.is_backlogged).toBe(true);
  expect(deferred.stage).toEqual(before.stage);
  expect(deferred.pending_proposal).toEqual(before.pending_proposal);
  expect(deferred.conversation_id).toEqual(before.conversation_id);
  await expect(worker.locator('[data-page-state]')).toHaveText('For later');
  await expect(worker.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await page.reload();
  await expect(worker.locator('[data-page-state]')).toHaveText('For later');
  await expect(worker.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await page.goto(server.base + '/#/backlog');
  await page.waitForFunction("location.hash === '#/review'", undefined, { timeout: WAIT_MS });
  await expect(page.locator('[data-backlog-tickets]')).toHaveCount(0);
  const sibling = await api.post(server, '/api/tickets', {
    title: 'Second backlogged Ticket',
    worker_type: 'coding',
    brief: 'A fixture for hover between backlogged rows.',
    manager: { kind: 'manager', id: item.id },
  });
  await api.post(server, `/api/tickets/${sibling.id}/backlog`, {});
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(server.base + `/#/workspace/item/${item.id}`);
  const children = page.locator(`[data-manager-children="manager:${item.id}"]:not([data-page-copy] *)`);
  const backlogGroup = children.locator('[data-workspace-group="backlog"]');
  await backlogGroup.locator('.group-head').click();
  await expect(backlogGroup.locator('.group-head')).toHaveAttribute('aria-expanded', 'true');
  const deferredRow = children.locator(`[data-ticket-id="${ticketId}"]`);
  await expect(deferredRow).toBeVisible();
  await expect(deferredRow).toContainText(ticket.title);
  const sidebar = page.locator(`.board-workspace-left .manager-card[data-manager="${item.id}"]`);
  await expect(sidebar).toBeVisible();
  await expect(sidebar.locator(`[data-ticket-id="${ticketId}"], [data-ticket-id="${sibling.id}"]`)).toHaveCount(0);
  await expect(backlogGroup.locator('[data-ticket-id]')).toHaveCount(2);
  const preview = page.locator('[data-rail-hover-panel][aria-hidden="false"]');
  await deferredRow.hover({ position: { x: 200, y: 10 } });
  await expect(preview).toContainText(ticket.title);
  const cursorX = (await deferredRow.boundingBox())!.x + 200;
  await expect.poll(async () => Math.round((await preview.boundingBox())!.x - cursorX)).toBe(16);
  await children.locator(`[data-ticket-id="${sibling.id}"]`).hover();
  await expect(preview).toContainText(sibling.title);
  await backlogGroup.locator('.group-head').hover();
  await expect(preview).toHaveCount(0);
  await deferredRow.focus();
  // Risk (#1912): a page waits for its read before it draws. Risk: a page that opens again shows
  // the title of its last copy beside a newer one in the sidebar.
  const renamed = 'Renamed while its page was closed';
  await api.patch(server, `/api/tickets/${ticketId}`, { title: renamed });
  await expect(deferredRow).toContainText(renamed);
  const bodies = (url: URL) => url.pathname === '/api/resource-body' && url.searchParams.get('key') === `/api/tickets/${ticketId}/workspace`;
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(bodies, async (route) => { await held; await route.continue(); });
  const firstFrame = await deferredRow.evaluate((row: HTMLElement) => new Promise((resolve) => {
    row.click();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const screen = document.querySelector('[data-screen="ticket"]');
      resolve({ title: screen?.querySelector('[data-page-title]')?.textContent?.trim(),
        state: document.querySelector('[data-page-state]')?.textContent?.trim(),
        messageBox: Boolean(screen?.querySelector('[data-conversation-layer-host] :is(textarea, [contenteditable="true"])')) });
    }));
  }));
  expect(firstFrame).toEqual({ title: renamed, state: 'For later', messageBox: true });
  const read = page.waitForResponse((response) => bodies(new URL(response.url())));
  answer();
  await read;
  await page.unroute(bodies);

  // Risk: after a failed read, the page offers a decision on the proposal of an earlier visit.
  const shownProposal = worker.locator('[data-approval-block][data-proposal-id]');
  await expect(shownProposal).toHaveAttribute('data-proposal-id', String(before.pending_proposal.proposal_id));
  await page.goto(server.base + `/#/workspace/item/${item.id}`);
  const replaced = 'Renamed again while closed';
  await api.patch(server, `/api/tickets/${ticketId}`, { title: replaced, ceiling_holder: { kind: 'manager', id: item.id } });
  await api.patch(server, `/api/tickets/${ticketId}`, { ceiling_holder: { kind: 'owner', id: 'owner' } });
  const parked = (await api.get(server, path)).pending_proposal;
  expect(parked.proposal_id).not.toBe(before.pending_proposal.proposal_id);
  // The link starts a fresh visit. Open For later to check the renamed Worker.
  await expect(backlogGroup.locator('.group-head')).toHaveAttribute('aria-expanded', 'false');
  await backlogGroup.locator('.group-head').click();
  await expect(deferredRow).toContainText(replaced);
  await page.route(bodies, (route) => route.fulfill({ status: 500, body: '{}' }));
  await deferredRow.click();
  await expect(worker.locator('.error-line').first()).toBeVisible();
  await expect(shownProposal).toHaveCount(0);
  await expect(worker.locator('[data-page-title]')).toHaveText(replaced);
  await expect(worker.locator('.page-body-placeholder')).toBeVisible();
  await page.unroute(bodies);
  await expect(shownProposal).toHaveAttribute('data-proposal-id', String(parked.proposal_id), { timeout: WAIT_MS });
  await page.setViewportSize(lifecycleViewport);
  await page.goto(server.base + `/#/workspace/item/${item.id}/${ticketId}`);
  await expect(worker.locator('[data-page-state]')).toHaveText('For later');
  const resumePromise = page.waitForResponse((response) => response.url().endsWith(`/${ticketId}/resume`));
  await openPageMenu();
  await lifecycleAction.click();
  const resumeResponse = await resumePromise;
  await expectResponse(resumeResponse.ok(), true, resumeResponse);
  const resumed = await api.get(server, path);
  expect(resumed.is_backlogged).toBe(false);
  expect(resumed.pending_proposal).toEqual(parked);
  await expectLifecycleAction('Save for later');
  await page.reload();
  await expectLifecycleAction('Save for later');
  await worker.locator('[data-conversation-expand]').click({ timeout: WAIT_MS });
  await chooseLens(page, 'full');
  await expect(page.getByText(transcript, { exact: true })).toBeVisible();

  // A phone has Back in place of the close button, and its sidebar is a drawer.
  await worker.locator('[data-conversation-collapse]').click();

  await api.patch(server, `/api/managers/${item.id}/settled`, { settled: true });
  await page.goto(server.base + '/#/workspace');
  // On a desktop, a card taller than the window scrolls inside, and the buttons that close it stay on screen.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1100, height: 460 });
  const settings = page.locator('[data-stage-bottom-card] [data-stage-place="settings"]');
  await settings.click();
  const lastSection = page.locator('[data-stage-bottom-card] .settings-iphone-link');
  await lastSection.scrollIntoViewIfNeeded();
  await expect(lastSection).toBeInViewport({ ratio: 1 });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.click();
  await page.setViewportSize(viewport);
  await page.locator('[data-phone-top-button="sidebar"]:not([data-page-copy] *)').click();
  await settings.click();
  const settled = page.getByRole('link', { name: 'Settled', exact: true });
  await expect(settled).toBeVisible();
  await settled.click();
  const row = page.locator(`[data-settled-item="${item.id}"]`);
  await expect(row).toBeVisible();
  await row.locator('.settled-title').click();
  await expect(page.locator(`[data-manager-workspace="${item.id}"]`)).toBeVisible();
});
