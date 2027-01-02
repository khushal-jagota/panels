/**
 * A key request waits on the owner after its turn ends, so the Review card has no question to
 * read from the conversation.
 */
import { randomUUID } from 'node:crypto';
import {
  agentHeaders,
  api,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openReviewPass,
  reviewTakesPresses,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const FRONT = '[data-deck-item]:not([data-deck-leaving])';
const TOP_LINE = `${FRONT} [data-stage-top-line]`;

async function keyRequest(server: ServerHandle, headers: { Authorization: string }, conversationId: string): Promise<string> {
  const requestId = randomUUID();
  const response = await fetch(server.base + '/api/credentials/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      request_id: requestId,
      name: 'PROVIDER_KEY',
      provider: 'Provider',
      use: 'Read the measurement',
      auth_kind: 'bearer',
      header_name: null,
      help: null,
      help_url: null,
      replacement: null,
    }),
  });
  expect(response.status, await response.text()).toBe(200);
  await post(server, `/api/test/signals/${conversationId}/finish`);
  return requestId;
}

async function ticket(server: ServerHandle, projectId: string, title: string, conversationId: string): Promise<string> {
  const created = await api.post(server, '/api/tickets', {
    title, worker_type: 'coding', brief: 'Approved task.', project_id: projectId,
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(created.id);
  await decide(server, id, `approve-brief-${id}`, { decision: 'approve', field: 'brief', next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' } });
  await post(server, `/api/test/signals/${conversationId}/start`);
  await bindConversation(server, 'ticket', id, conversationId);
  return id;
}

test('test_a_managers_key_request_is_a_review_card_the_badge_counts', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Key requests' });
  const manager = String((await api.post(server, '/api/managers', { title: 'Suggestions box', project_id: project.id })).id);
  await post(server, '/api/test/signals/review-key-manager/start');
  await bindConversation(server, 'agent', `manager_${manager}`, 'review-key-manager');
  const requestId = await keyRequest(server, await agentHeaders(server, 'manager', manager, { conversationId: 'review-key-manager' }), 'review-key-manager');
  const messaged = await ticket(server, String(project.id), 'Has a message', 'review-key-message');
  await post(server, '/api/test/signals/review-key-message/finish');
  await connectedMessage(server, 'review-key-message', ticketPrincipal(messaged), 'A question for you?');

  const page = await openReviewPass(await newContext(), server, '[data-review-card]');
  page.setDefaultTimeout(WAIT_MS);
  const badge = page.locator('[data-review-badge]').first();
  const form = page.locator(`${FRONT} [data-review-ask="credential"] [data-credential-request="${requestId}"]`);
  await expect(badge).toHaveText('2');
  await expect(form).toHaveAttribute('data-credential-state', 'pending');
  await expect(form).not.toContainText('Suggestions box');
  await captureSuccess(page, 'review-key-request-manager-card.png');

  // Neither change can shift Skip or expose the next Ticket's actions on the Manager card.
  const skip = page.locator(`${TOP_LINE} [data-skip]`);
  const options = page.locator(`${TOP_LINE} [data-page-actions]`);
  const positions = () => Promise.all([skip, options].map(control =>
    control.evaluate(node => node.getBoundingClientRect().left - node.closest('[data-deck-item]')!.getBoundingClientRect().left)));
  await options.click();
  await expect(page.locator('[data-page-action="settle"]')).toBeVisible();
  await expect(page.locator('[data-page-action="backlog"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const before = await positions();
  await reviewTakesPresses(page);
  await skip.click();
  await expect(page.locator(`${FRONT} [data-review-ticket-card][data-ticket-id="${messaged}"]`)).toBeVisible();
  const arriving = await positions();
  arriving.forEach((left, index) => expect(left).toBeCloseTo(before[index], 2));
  await settleAnimations(page);
  expect(await positions()).toEqual(before);
  await reviewTakesPresses(page);
  await skip.click();
  await expect(page.locator('[data-review-final-status]')).toContainText('2 skipped');
  await expect(badge).toHaveText('2');

  await reviewTakesPresses(page);
  await page.locator('[data-review-return="skipped"]').click();
  await expect(form).toBeVisible();
  // A press in the first moment of a card does nothing.
  await settleAnimations(page);
  await form.getByLabel('Key from Provider', { exact: true }).fill('synthetic-review-key-' + randomUUID());
  await form.getByRole('button', { name: 'Save key', exact: true }).click();
  await expect(page.locator(`[data-review-ask="credential"]`)).toHaveCount(0);
  await expect(badge).toHaveText('1');
  await expect(page.locator(`${FRONT} [data-review-ticket-card][data-ticket-id="${messaged}"]`)).toBeVisible();

  await options.click();
  await page.locator('[data-page-action="delete"]').click();
  const dialog = page.locator('[data-ticket-deletion][open]');
  await expect(dialog).toContainText('Has a message');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator(`${FRONT} [data-review-final-count="0"]`)).toBeVisible();
});
