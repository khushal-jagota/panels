/**
 * Risk: the proposal text, the reviewer or the proposal id is lost in the separate request
 * adapters of Ticket and Review.
 */
import type { Route } from '@playwright/test';
import {
  expectResponse,
  WAIT_MS,
  agentHeaders,
  api,
  decide,
  expect,
  openPage,
  openReviewPass,
  test,
  type JsonObject,
  type ServerHandle,
} from './support/fixtures.ts';

const LONG_MODEL_LIST = Array.from({ length: 20 }, (_, at) => ({
  model_id: `model-${at}`, display_name: `Model ${at}`, enabled: true, option_descriptors: [],
}));
const BODY = 'The compact approval card preserves the visible proposal.';

async function propose(server: ServerHandle, ticketId: string, body: string): Promise<void> {
  const response = await fetch(server.base + `/api/tickets/${ticketId}/propose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await agentHeaders(server, 'worker', ticketId)) },
    body: JSON.stringify({ body, recap: 'Review the same isolated proposal on both hosts.' }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
}

test('test_shared_compact_card_real_transaction_and_stale_revision', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Approval proof' });
  const item = await api.post(server, '/api/managers', {
    title: 'Manager must not appear',
    project_id: project.id,
  });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Restore the compact approval card',
    worker_type: 'coding',
    project_id: project.id,
    brief: 'The brief is agreed.',
    manager: { kind: 'manager', id: item.id },
  });
  const ticketId = String(ticket.id);
  const owner = { kind: 'owner', id: 'owner' };
  const manager = { kind: 'manager', id: item.id };
  await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: owner,
  });
  await propose(server, ticketId, BODY);
  const original = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  const errors: string[] = [];
  const context = await newContext();
  // In Review, the Reviewer popover moves the review with a note and leaves the proposal parked.
  // Ctrl+Enter approves on this page, so the popover must hold the focus until the move is saved:
  // from its first focus, while a refused save is slow, and after the refusal.
  const review = await openReviewPass(context, server, '[data-review-card] [data-accept]');
  review.setDefaultTimeout(WAIT_MS);
  review.on('pageerror', (error) => errors.push(String(error)));
  const mover = review.locator('[data-ceiling-picker-panel]:visible');
  await review.route('**/api/conversation/backends**', async (route) => {
    const response = await route.fetch();
    const answer = await response.json();
    for (const card of answer.body.backends) card.available_models = LONG_MODEL_LIST;
    await route.fulfill({ response, json: answer });
  });
  // The key's face, word and accessible name are one Reviewer, and follow the choice before it is saved.
  const key = review.locator('[data-review-card] [data-reviewer-heading]');
  const showsReviewer = async (words: string, face: string): Promise<void> => {
    await expect(key).toHaveAccessibleName(`What Changes, ${words}`);
    await expect(key.locator('.name > :not([inert])')).toHaveText(words);
    await expect(key.locator(`.name > :not([inert]) ${face}`)).toBeVisible();
  };
  await showsReviewer('Your review', '[data-user-avatar]');
  await key.click();
  const user = mover.locator('[data-scope-holder="owner"] input');
  await expect(user).toBeChecked();
  await expect(user).toBeFocused();
  await showsReviewer('Your review', '[data-user-avatar]');
  await review.keyboard.press('ArrowRight');
  await showsReviewer('Manager review', '[data-felt]');
  await review.keyboard.press('ArrowLeft');
  await showsReviewer('Your review', '[data-user-avatar]');
  // A long list of models scrolls inside its box, and the choice of the Reviewer and Change stay in view.
  await review.setViewportSize({ width: 1000, height: 800 });
  await mover.locator('[data-scope-holder="agent"] input').check();
  await mover.locator('[data-reviewer-agent-line]').click();
  const models = mover.getByRole('group', { name: 'Models' });
  await expect(models.locator('[data-reviewer-choice]')).toHaveCount(LONG_MODEL_LIST.length);
  await expect.poll(() => models.evaluate((list) => {
    const box = list.closest('.box')!.getBoundingClientRect();
    const edge = list.parentElement!.getBoundingClientRect();
    return Math.round(box.bottom - edge.bottom);
  })).toBe(0);
  expect(await models.evaluate((list) => list.parentElement!.clientHeight)).toBeLessThanOrEqual(240);
  expect(await models.evaluate((list) => list.parentElement!.scrollHeight)).toBeGreaterThan(600);
  await expect.poll(() => mover.evaluate((panel) => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
  await user.check();
  await review.keyboard.press('ArrowRight');
  await expect(mover.locator(`[data-scope-holder="${item.id}"] input`)).toBeFocused();
  let refuse = (): void => {};
  const refused = new Promise<void>((resolve) => { refuse = resolve; });
  const moves: string[] = [];
  await review.route(`**/api/tickets/${ticketId}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    moves.push('refused');
    await refused;
    return route.fulfill({ status: 422, json: { detail: 'The move was refused.' } });
  });
  await review.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => moves.length).toBe(1);
  await review.keyboard.press('ControlOrMeta+Enter');
  await expect(mover.locator('[data-review-move-save]')).toHaveAttribute('aria-disabled', 'true');
  refuse();
  await expect(mover.getByText('The move was refused.')).toBeVisible();
  expect(moves).toHaveLength(1);
  await review.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => moves.length).toBe(2);
  await expect(mover.getByText('The move was refused.')).toBeVisible();
  await review.keyboard.press('x');
  // A scroll that hides the panel drops the focus to the page. The open popover still holds the keys.
  await review.evaluate(() => (document.activeElement as HTMLElement).blur());
  for (const key of ['ControlOrMeta+Enter', 'ControlOrMeta+Shift+Enter', 'Enter', 'ArrowRight', 'x']) await review.keyboard.press(key);
  await expect(mover).toBeVisible();
  // The Worker files again and takes the popover away. The keys wait for a press in the new card.
  await propose(server, ticketId, BODY);
  const parked = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  const refiled = review.locator(`[data-review-card] [data-proposal-id="${parked.pending_proposal.proposal_id}"]`);
  await expect(refiled).toBeVisible();
  await expect(mover).toHaveCount(0);
  for (const key of ['ControlOrMeta+Enter', 'Enter', 'ArrowRight', 'x']) await review.keyboard.press(key);
  await expect(refiled).toBeVisible();
  await expect(refiled.locator('[data-accept]')).toHaveAttribute('aria-expanded', 'false');
  const kept = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  expect([kept.stage, kept.pending_proposal.proposal_id, kept.ceiling_holder]).toEqual(
    [original.stage, parked.pending_proposal.proposal_id, owner],
  );
  expect(moves).toHaveLength(2);
  await review.unroute(`**/api/tickets/${ticketId}`);
  await key.click();
  await expect(user).toBeChecked();
  await mover.locator(`[data-scope-holder="${item.id}"]`).click();
  const note = mover.locator('[data-review-move-note]');
  await note.fill('Does the card keep the proposal text?');
  const reroutePromise = review.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().endsWith(`/tickets/${ticketId}`),
  );
  await note.press('ControlOrMeta+Enter');
  const reroute = await reroutePromise;
  await expectResponse(reroute.ok(), true, reroute);
  await review.close();
  const rerouted = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  expect(rerouted.ceiling_holder).toEqual(manager);
  expect(rerouted.review_note).toBe('Does the card keep the proposal text?');
  expect(rerouted.stage).toEqual(original.stage);
  expect(rerouted.ceiling).toEqual(original.ceiling);
  expect(rerouted.pending_proposal.body).toBe(BODY);
  expect(rerouted.field_values.what_changes).toBeFalsy();
  const path = `#/workspace/item/${item.id}/${ticketId}`;
  const page = await openPage(context, server, path, '[data-approval-block]');
  page.setDefaultTimeout(WAIT_MS);
  page.on('pageerror', (error) => errors.push(String(error)));
  const card = page.locator('[data-approval-block]');
  const panel = page.locator('[data-ceiling-picker-panel]:visible');
  await page.setViewportSize({ width: 1440, height: 1100 });
  await api.patch(server, `/api/tickets/${ticketId}`, { ceiling_holder: owner });
  await page.reload();
  await expect(card).toBeVisible();
  const visible = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  const stalePayloads: JsonObject[] = [];
  const replacement = 'A newer Worker proposal must survive the stale browser request.';

  const replaceBeforeAccept = async (route: Route): Promise<void> => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      expect(typeof payload === 'object' && payload !== null && !Array.isArray(payload)).toBe(true);
      stalePayloads.push(payload as JsonObject);
      await propose(server, ticketId, replacement);
    }
    await route.continue();
  };

  const decisionUrl = `${server.base}/api/tickets/${ticketId}/decision-operations/`;
  await page.route(`${decisionUrl}*`, replaceBeforeAccept);
  await card.locator('[data-accept]').click();
  await panel.locator('[data-ceiling-picker-choice="needs_implementation"]').click();
  // Faces stand beside the Reviewer choices only. The summary rows stay text.
  await expect(panel.locator('[data-scope-holder="owner"] [data-user-avatar]')).toBeVisible();
  await expect(panel.locator(`[data-scope-holder="${item.id}"] [data-felt]`)).toBeVisible();
  await expect(panel.locator('[data-ceiling-rail] canvas')).toHaveCount(0);
  const stalePromise = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(decisionUrl),
  );
  await panel.locator('[data-scope-holder="owner"]').click();
  const stale = await stalePromise;
  await page.unroute(`${decisionUrl}*`, replaceBeforeAccept);
  await expectResponse(stale.ok(), true, stale);
  expect((await stale.json()).receipt.outcome).toBe('refused');
  expect(stalePayloads[0].decision).toBe('approve');
  expect(stalePayloads[0].field).toBe('what_changes');
  expect(stalePayloads[0].proposal_id).toEqual(visible.pending_proposal.proposal_id);
  const afterStale = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  expect(afterStale.pending_proposal.body).toBe(replacement);
  for (const field of ['stage', 'ceiling', 'ceiling_holder', 'field_values'])
    expect(afterStale[field], field).toEqual(visible[field]);
  await expect(card.locator('.proposal-prose')).toContainText(replacement);
  await expect(card.locator('[data-edit]')).toHaveCount(0);
  await card.locator('[data-accept]').click();
  await panel.locator('[data-ceiling-picker-choice="needs_implementation"]').click();
  const acceptedPromise = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(decisionUrl),
  );
  await panel.locator('[data-scope-holder="owner"]').click();
  const accepted = await acceptedPromise;
  await expectResponse(accepted.ok(), true, accepted);
  const acceptedPayload = accepted.request().postDataJSON();
  expect(
    typeof acceptedPayload === 'object' && acceptedPayload !== null && !Array.isArray(acceptedPayload),
  ).toBe(true);
  expect(acceptedPayload.decision).toBe('approve');
  expect(acceptedPayload.field).toBe('what_changes');
  expect(acceptedPayload.next_ceiling).toBe('needs_implementation');
  expect(acceptedPayload.next_holder).toEqual(owner);
  expect(acceptedPayload).not.toHaveProperty('edited_body');
  expect(acceptedPayload.proposal_id).toEqual(afterStale.pending_proposal.proposal_id);
  const final = await api.get(server, `/api/tickets?detail=full&id=${ticketId}`);
  expect(final.pending_proposal).toBeNull();
  expect(final.field_values.what_changes).toBe(replacement);
  expect(final.stage).toBe('needs_implementation');
  expect(final.ceiling).toBe('needs_implementation');
  expect(final.ceiling_holder).toEqual(owner);
  expect(errors).toEqual([]);
});
