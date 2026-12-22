/**
 * Ticket browser adapters through the real core and controlled backend.
 *
 * A mocked pane cannot prove that browser writes reach canonical queue/answer
 * writers, or that a mounted Ticket pane reflects the canonical result.
 * Only the backend wire is scripted. No installed provider participates.
 */
import { chooseLens } from './support/conversation.ts';
import { keepHttpRequests } from './support/live_socket.ts';
import { randomUUID } from 'node:crypto';
import type { Response } from '@playwright/test';
import {
  expectResponse,
  WAIT_MS,
  agentHeaders,
  bindConversation,
  captureSuccess,
  cli,
  expect,
  settleAnimations,
  test,
  withDatabase,
  type JsonObject,
} from './support/fixtures.ts';
import {
  createTicketConversation,
  getJson,
  openConversationLayer,
  openTicketConversation,
  post,
} from './support/conversation.ts';
import { read_encrypted, read_metadata } from '../../server/credentials/data.ts';

test('test_agent_questions_survive_reload_submit_as_one_map_and_replay_answers', async ({
  signalServer,
  newContext,
}) => {
  // Browser answers reach the backend sink and survive durable replay.
  const server = signalServer;
  const conversationId = 'e2e-ticket-agent-questions';
  const ticketId = await createTicketConversation(server, {
    conversationId,
    title: 'Answer agent questions',
  });
  await post(server, `/api/test/signals/${conversationId}/questions`);
  const context = await newContext();
  const page = await openTicketConversation(server, ticketId, context, '[data-user-input-panel]');
  expect(await page.locator('[data-user-input-panel]').innerText()).not.toContain('Approve');
  await page.reload();
  await page.waitForSelector('[data-conversation-rest-bar]', { timeout: WAIT_MS });
  // The waiting question shows in the dock on first load, before any open and close.
  await expect(page.locator('[data-conversation-ask-dock] [data-user-input-panel]')).toBeVisible({ timeout: WAIT_MS });
  await openConversationLayer(page);
  await page.waitForSelector('[data-user-input-panel]', { timeout: WAIT_MS });
  await chooseLens(page, 'full');
  await page.locator('[data-user-input-option="Composer"]').click();
  await page.locator('[data-user-input-option="Transcript"]').click();
  // The second question allows its own answer: written in the composer's reply line, sent with Send.
  await page.locator('[data-conversation-send]').click();
  await page.locator('[data-conversation-input]').fill('Recorded event replay');
  const submittedRequest = page.waitForRequest(
    (request) => request.url().endsWith('/user-input-answers') && request.method() === 'POST',
  );
  const answeredResponse = page.waitForResponse(
    (response) => response.url().endsWith('/user-input-answers') && response.request().method() === 'POST',
  );
  await page.locator('[data-conversation-send]').click();
  const answered = await answeredResponse;
  const submitted = await submittedRequest;
  const expectedAnswers = {
    scope: { answers: ['Composer', 'Transcript'] },
    proof: { answers: ['Recorded event replay'] },
  };
  expect(submitted.postDataJSON()).toEqual({
    request_id: '1:user_input:input-1',
    answers: expectedAnswers,
    operation_id: expect.stringMatching(/^answer-[a-f0-9]{64}$/),
  });
  expect(await answered.json()).toEqual({ fate: 'applied' });
  const receipts = await fetch(server.base + `/api/test/signals/${conversationId}/answers`);
  const receiptsText = await receipts.text();
  expect(receipts.ok, receiptsText).toBe(true);
  expect(JSON.parse(receiptsText)).toEqual({ 'input-1': expectedAnswers });
  const events = (await getJson(server, `/api/conversation/conversations/${conversationId}/events`)).events;
  expect(
    events.filter((event: JsonObject) => event.kind === 'user_input_answered').map((event: JsonObject) => event.payload),
  ).toEqual([{
    request_id: '1:user_input:input-1',
    answers: expectedAnswers,
    operation_id: submitted.postDataJSON().operation_id,
  }]);
  await page.waitForSelector('[data-conversation-user-input-state="answered"]', { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-user-input-answers]')).toBeVisible();
  expect(await page.locator('[data-conversation-user-input-answers]').innerText()).toContain(
    'Recorded event replay',
  );
  // A new document consumes the durable answered event, not local submitted state.
  await page.reload();
  await page.waitForSelector('[data-conversation-rest-bar]', { timeout: WAIT_MS });
  await openConversationLayer(page);
  await chooseLens(page, 'full');
  await page.waitForSelector('[data-conversation-user-input-state="answered"]', { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-user-input-answers]')).toBeVisible();
  expect(await page.locator('[data-conversation-user-input-answers]').innerText()).toContain(
    'Recorded event replay',
  );
  await expect(page.locator('[data-user-input-panel]')).toHaveCount(0);
});

test('test_a_listed_answer_keeps_the_unsent_follow_up_and_its_file_in_the_composer', async ({ signalServer, newContext }) => {
  // The composer and the question panel share one box, and the draft's words and uploads
  // live in browser storage across a reload. Only a real browser on the real wire exercises both.
  const server = signalServer;
  const conversationId = 'e2e-ticket-listed-answer-draft';
  const ticketId = await createTicketConversation(server, { conversationId, title: 'Keep the follow-up' });
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await openTicketConversation(server, ticketId, context, '[data-conversation-input]');
  const box = page.locator('[data-conversation-box]');
  const input = box.locator('[data-conversation-input]');
  const followUp = 'Also check the iPhone draft.';
  const fileName = 'follow-up-notes.txt';
  await input.fill(followUp);
  await box.locator('[data-conversation-file-input]').setInputFiles({
    name: fileName, mimeType: 'text/plain', buffer: Buffer.from('Notes that go with the follow-up.\n'),
  });
  // The file is whole and ready in the draft: named, with its size and no progress or failure.
  const file = box.locator('.chat-att', { hasText: fileName });
  const ready = async (attached = file) => {
    await expect(attached).toHaveCount(1, { timeout: WAIT_MS });
    await expect(attached.locator('.chat-att-type')).toHaveText(/^\d+ B$/, { timeout: WAIT_MS });
    await expect(attached).not.toHaveClass(/failed/);
  };
  await ready();
  await post(server, `/api/test/signals/${conversationId}/backend-news`, {
    events: [{
      kind: 'UserInputRequested',
      values: { request: { request_id: 'listed-1', questions: [{
        question_id: 'lane', header: 'Lane', question: 'Which lane goes first?',
        options: [{ label: 'Web', description: 'The browser app' }, { label: 'Phone', description: 'The iPhone app' }],
        multi_select: false, allow_other: false,
      }] } },
    }],
  });
  await page.waitForSelector('[data-user-input-panel]', { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  const answered = page.waitForResponse(
    (response) => response.url().endsWith('/user-input-answers') && response.request().method() === 'POST',
  );
  await page.locator('[data-user-input-option="Web"]').click();
  const response = await answered;
  // The listed answer goes alone: the follow-up's file is not part of it.
  expect(response.request().postDataJSON().answers).toEqual({ lane: { answers: ['Web'] } });
  expect(await response.json()).toEqual({ fate: 'applied' });
  await expect(page.locator('[data-user-input-panel]')).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  await ready();
  await captureSuccess(page, 'listed-answer-keeps-follow-up.png');
  await page.reload();
  await openConversationLayer(page);
  await expect(input).toHaveValue(followUp, { timeout: WAIT_MS });
  await ready();
  await captureSuccess(page, 'listed-answer-keeps-follow-up-after-reload.png');

  // A question that also takes typed answers offers the follow-up as its answer. A listed
  // choice still sends only the choice, and the follow-up's words and file stay in the box.
  await post(server, `/api/test/signals/${conversationId}/backend-news`, {
    events: [{
      kind: 'UserInputRequested',
      values: { request: { request_id: 'typed-1', questions: [{
        question_id: 'order', header: 'Order', question: 'Which part ships first?',
        options: [{ label: 'Words', description: 'The text fix' }, { label: 'Files', description: 'The file fix' }],
        multi_select: false, allow_other: true,
      }] } },
    }],
  });
  await page.waitForSelector('[data-user-input-panel]', { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  const choiceAnswered = page.waitForResponse(
    (response) => response.url().endsWith('/user-input-answers') && response.request().method() === 'POST',
  );
  await page.locator('[data-user-input-option="Words"]').click();
  const choiceResponse = await choiceAnswered;
  expect(choiceResponse.request().postDataJSON().answers).toEqual({ order: { answers: ['Words'] } });
  expect(await choiceResponse.json()).toEqual({ fate: 'applied' });
  await expect(page.locator('[data-user-input-panel]')).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  await ready();
  await captureSuccess(page, 'typed-question-choice-keeps-follow-up.png');

  // A question that takes words only never borrows the file. It waits out of the box and comes back.
  const replies: string[] = [];
  page.on('request', (sent) => {
    const reply = /\/user-input-(answers|declines)$/.exec(sent.url());
    if (reply && sent.method() === 'POST') replies.push(reply[1]!);
  });
  const raise = async (requestId: string, questions: JsonObject[], takesFiles = false) => {
    await post(server, `/api/test/signals/${conversationId}/backend-news`, {
      events: [{ kind: 'UserInputRequested', values: { request: { request_id: requestId, can_decline: true, questions } } }],
    });
    await page.waitForSelector('[data-user-input-panel]', { timeout: WAIT_MS });
    await expect(file).toHaveCount(takesFiles ? 1 : 0);
  };
  const place = {
    question_id: 'place', header: 'Place', question: 'Where does it go first?',
    options: [{ label: 'Staging', description: 'The shared copy' }, { label: 'Preview', description: 'A private copy' }],
    multi_select: false, allow_other: true, text_only: true,
  };
  await raise('words-1', [place]);
  await input.fill('A third place.');
  const wordsAnswered = page.waitForResponse(
    (response) => response.url().endsWith('/user-input-answers') && response.request().method() === 'POST',
  );
  await input.press('Enter');
  const wordsResponse = await wordsAnswered;
  expect(wordsResponse.request().postDataJSON().answers).toEqual({ place: { answers: ['A third place.'] } });
  expect(await wordsResponse.json()).toEqual({ fate: 'applied' });
  await expect(page.locator('[data-user-input-panel]')).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  await ready();
  await page.reload();
  await openConversationLayer(page);
  await expect(input).toHaveValue(followUp, { timeout: WAIT_MS });
  await ready();
  expect(replies).toEqual(['answers']);

  // The unsent message that a question borrows is not an answer, so one press declines.
  const panel = page.locator('[data-user-input-panel]');
  const option = (label: string) => panel.locator(`[data-user-input-option="${label}"]`);
  const decline = panel.locator('[data-user-input-decline]');
  const confirm = page.locator('[data-decline-confirm]');
  await raise('decline-empty', [place]);
  await expect(input).toHaveValue(followUp);
  const emptyDeclined = page.waitForResponse((response) => response.url().endsWith('/user-input-declines'));
  await decline.click();
  expect(await (await emptyDeclined).json()).toEqual({ fate: 'applied' });
  await expect(panel).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  await ready();
  expect(replies).toEqual(['answers', 'declines']);

  await raise('decline-1', [place, {
    ...place, question_id: 'time', header: 'Time', question: 'When does it go?',
    options: [{ label: 'Now', description: 'Today' }, { label: 'Later', description: 'Next week' }],
  }]);
  await option('Staging').click();
  await expect(option('Now')).toBeVisible();
  await input.fill('After the review.');
  // An answer in progress asks first. Escape and Cancel send nothing and keep it. No key reaches the
  // conversation behind the dialog, also not in the moment that the dialog takes to leave.
  const cancelThenPress = () => confirm.evaluate((dialog) => {
    dialog.querySelector<HTMLElement>('[data-decline-cancel]')!.click();
    for (const key of ['Escape', '1']) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  for (const leave of [() => page.keyboard.press('Escape'), cancelThenPress]) {
    await decline.click();
    await expect(confirm.getByRole('heading', { name: 'Decline this question?' })).toBeVisible();
    await expect(confirm.locator('[data-decline-cancel]')).toBeFocused();
    await page.keyboard.press('1');
    await captureSuccess(page, 'decline-asks-first.png');
    await leave();
    await expect(confirm).toBeHidden();
    await expect(page.locator('[data-conversation-pane]')).toHaveAttribute('data-conversation-state', 'opened');
    await expect(option('Now')).toBeVisible();
    await expect(option('Now')).toHaveAttribute('aria-pressed', 'false');
    await expect(input).toHaveValue('After the review.');
  }
  expect(replies).toEqual(['answers', 'declines']);
  const confirmDecline = async () => {
    await decline.click();
    await confirm.locator('[data-decline-confirmed]').click();
    await expect(confirm).toBeHidden();
  };

  // A slow decline that is refused changes nothing, even when a choice is pressed meanwhile.
  const refuse = Promise.withResolvers<void>();
  await page.route('**/user-input-declines', async (route) => {
    await refuse.promise;
    await route.fulfill({ json: { fate: 'refused' } });
  }, { times: 1 });
  try {
    await confirmDecline();
    for (const control of [option('Now'), decline, panel.locator('[data-user-input-back]'), input])
      await expect(control).toBeDisabled();
    // Real presses at the controls' places. A locator click waits until the control unlocks.
    for (const control of [option('Now'), decline]) {
      const at = (await control.boundingBox())!;
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    }
    await page.keyboard.press('1');
    await captureSuccess(page, 'decline-pending.png');
  } finally {
    refuse.resolve();
  }
  await expect(panel).toContainText('The backend did not take that decline', { timeout: WAIT_MS });
  await expect(option('Now')).toBeEnabled();
  await expect(option('Now')).toHaveAttribute('aria-pressed', 'false');
  await expect(input).toHaveValue('After the review.');
  await expect(file).toHaveCount(0);
  expect(replies).toEqual(['answers', 'declines', 'declines']);
  // The same controls work again, and the earlier choice is still there.
  await panel.locator('[data-user-input-back]').click();
  await expect(option('Staging')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('2');
  await expect(option('Now')).toBeVisible();
  await expect(input).toHaveValue('After the review.');

  // Each new live subscription reads the record again. In the dock the open question comes from that record,
  // so the second read replaces it with a new object. In the open conversation it comes from its row.
  // Neither may reset the answer in progress, send it, or put the held file into its box.
  const answerIsKept = async () => {
    await expect(option('Now')).toBeVisible({ timeout: WAIT_MS });
    await expect(option('Now')).toHaveAttribute('aria-pressed', 'false');
    await expect(input).toHaveValue('After the review.');
    await expect(file).toHaveCount(0);
    await panel.locator('[data-user-input-back]').click();
    await expect(option('Preview')).toHaveAttribute('aria-pressed', 'true');
    await panel.locator('[data-user-input-forward]').click();
    await expect(option('Now')).toBeVisible();
    await expect(input).toHaveValue('After the review.');
    expect(replies).toEqual(['answers', 'declines', 'declines']);
  };
  const recordPath = `/api/conversation/conversations/${conversationId}`;
  const openQuestion = { can_decline: true, request_id: expect.stringMatching(/(^|:)decline-1$/) };
  const records: Response[] = [];
  const noteRecord = (response: Response) => {
    if (response.request().method() === 'GET' && response.url().endsWith(recordPath) && response.ok()) records.push(response);
  };
  page.on('response', noteRecord);
  await page.reload();
  // The first read opens the conversation. The first live frame then asks for the second one.
  await expect.poll(() => records.length, { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
  page.off('response', noteRecord);
  expect((await records[1]!.json()).pending_user_input).toMatchObject(openQuestion);
  await settleAnimations(page);
  await expect(page.locator('[data-conversation-ask-dock] [data-user-input-panel]')).toBeVisible({ timeout: WAIT_MS });
  await answerIsKept();
  const recordRead = page.waitForRequest((sent) => sent.method() === 'GET' && sent.url().endsWith(recordPath));
  await openConversationLayer(page);
  expect((await (await (await recordRead).response())!.json()).pending_user_input).toMatchObject(openQuestion);
  await answerIsKept();
  const declined = page.waitForResponse((response) => response.url().endsWith('/user-input-declines'));
  await confirmDecline();
  expect(await (await declined).json()).toEqual({ fate: 'applied' });
  await expect(panel).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(followUp);
  await ready();
  expect(replies).toEqual(['answers', 'declines', 'declines', 'declines']);
  await captureSuccess(page, 'decline-keeps-follow-up.png');

  // A listed answer can settle after the next message took the draft file.
  // Both kinds of question must leave that file available until the message goes.
  const savedAnswers = (requestId: string) => page.evaluate((id) => Object.keys(sessionStorage)
    .filter((key) => key.startsWith('panels:composer-draft:structured-answer:') && key.endsWith(id)).length, requestId);
  for (const [requestId, allowOther] of [['files-1', true], ['files-2', false]] as const) {
    await raise(requestId, [{ ...place, text_only: false, allow_other: allowOther }], true);
    const reply = Promise.withResolvers<void>();
    await page.route('**/user-input-answers', async (route) => {
      const response = await route.fetch();
      await reply.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await option('Staging').click();
      await expect(panel).toHaveCount(0, { timeout: WAIT_MS });
      await ready();
      await input.fill(`The next message after ${requestId}.`);
      const sent = page.waitForResponse((response) => response.url().endsWith(`/tickets/${ticketId}/conversation/send`));
      await input.press('Enter');
      const sentResponse = await sent;
      const pieces: JsonObject[] = sentResponse.request().postDataJSON().content;
      expect(pieces.filter((piece) => piece.piece === 'attachment_upload')).toHaveLength(1);
      expect(await sentResponse.json()).toMatchObject({ fate: 'accepted' });
      await expect(input).toHaveValue('');
      await expect(file).toHaveCount(0);
      expect(await savedAnswers(requestId)).toBe(1);
    } finally {
      reply.resolve();
    }
    // The page drops its copy of the answer in the same step that settles the box.
    await expect.poll(() => savedAnswers(requestId), { timeout: WAIT_MS }).toBe(0);
    await expect(file).toHaveCount(0);
    if (!allowOther) continue;
    await box.locator('[data-conversation-file-input]').setInputFiles({
      name: fileName, mimeType: 'text/plain', buffer: Buffer.from('Another follow-up.'),
    });
    await ready();
    await page.reload();
    await openConversationLayer(page);
    await ready();
  }
  await expect(input).toHaveValue('');
  expect(replies).toEqual(['answers', 'declines', 'declines', 'declines', 'answers', 'answers']);
  await captureSuccess(page, 'late-reply-keeps-unsent-file-only.png');

  // Stop ends the turn under an open question. The typed answer goes nowhere, and the unsent message
  // that the question set aside comes back whole.
  const unsent = 'Read this after the stop.';
  const stopFile = box.locator('.chat-att', { hasText: 'stop-notes.txt' });
  await input.fill(unsent);
  await box.locator('[data-conversation-file-input]').setInputFiles({
    name: 'stop-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes for after the stop.\n'),
  });
  await ready(stopFile);
  await raise('stop-1', [{ ...place, text_only: false }, { ...place, question_id: 'next', text_only: false }]);
  await ready(stopFile);
  await option('Staging').click();
  await expect(panel.locator('[data-user-input-back]')).toBeVisible();
  await expect(stopFile).toHaveCount(0);
  const answerFile = box.locator('.chat-att', { hasText: 'answer-notes.txt' });
  await box.locator('[data-conversation-file-input]').setInputFiles({
    name: 'answer-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Added while answering.'),
  });
  await ready(answerFile);
  await input.fill('An answer that never goes.');
  const messages: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/conversation/send')) messages.push(sent.url());
  });
  const { latest_sequence: before } = await getJson(server, recordPath);
  await page.locator('[data-stage-top-line] [data-page-actions]').click();
  const stopped = page.waitForResponse((response) => response.url().endsWith('/interrupt'));
  await page.locator('[data-page-action="conversation-stop"]').click();
  expect((await stopped).ok()).toBe(true);
  await expect(panel).toHaveCount(0, { timeout: WAIT_MS });
  await expect(input).toHaveValue(unsent);
  await ready(stopFile);
  await ready(answerFile);
  await expect(box.locator('.chat-att')).toHaveCount(2);
  await box.locator('[data-conversation-file-input]').setInputFiles({
    name: fileName, mimeType: 'text/plain', buffer: Buffer.from('After stop.'),
  });
  await ready();
  await page.reload();
  await openConversationLayer(page);
  await ready(stopFile);
  await ready(answerFile);
  await ready();
  await expect(input).toHaveValue(unsent);
  const { events } = await getJson(server, `${recordPath}/events?after=${before}`);
  expect(events.filter((event: JsonObject) => event.kind === 'turn_ended').map((event: JsonObject) => event.payload))
    .toMatchObject([{ ending: 'interrupted' }]);
  expect(events.filter((event: JsonObject) => event.kind === 'user_input_answered')).toEqual([]);
  for (const words of ['An answer that never goes.', unsent]) expect(JSON.stringify(events)).not.toContain(words);
  expect(messages).toEqual([]);
  expect(replies).toEqual(['answers', 'declines', 'declines', 'declines', 'answers', 'answers']);
});

test('test_canonical_queue_writes_refresh_the_mounted_pane', async ({ signalServer, newContext }) => {
  // Actual held IDs reach real writers and refresh the mounted pane.
  //
  // The owner moved same-profile multi-tab transport coverage to its own Ticket.
  // The original two-tab case and failure evidence remain runnable in that Ticket.
  const server = signalServer;
  const conversationId = 'e2e-ticket-canonical-queue';
  const ticketId = await createTicketConversation(server, {
    conversationId,
    title: 'Manage held prompts',
  });
  const path = `/api/conversation/conversations/${conversationId}`;
  await post(server, `/api/test/signals/${conversationId}/queue`);
  const view = await getJson(server, path);
  const held = view.held_prompts;
  expect(held.map((row: JsonObject) => row.text)).toEqual(['queued message 1', 'queued message 2']);
  const [discardId, promoteId] = held.map((row: JsonObject) => row.held_prompt_id);
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await openTicketConversation(server, ticketId, context, '[data-conversation-held-stack] [data-conversation-held-row]');
  const queue = page.locator('[data-conversation-held-stack]');
  await expect(queue.locator('[data-conversation-held-row]')).toHaveCount(2);
  await captureSuccess(page, 'ticket-busy-queue.png');
  const discardedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/held-prompts/${discardId}`) && response.request().method() === 'DELETE',
  );
  // The message must win over the conversation and the page. Escape leaves the inline controls usable.
  await queue.locator('[data-conversation-held-row]').filter({ hasText: 'queued message 1' }).click({ button: 'right' });
  await expect(queue.locator(`[data-conversation-held-menu] [data-conversation-held-discard="${discardId}"]`)).toBeVisible();
  await expect(page.locator('[data-page-actions-menu], [data-conversation-options-menu]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(queue.locator('[data-conversation-held-menu]')).toHaveCount(0);
  // A queued line carries its own actions.
  const discardControl = page.locator(`[data-conversation-held-discard="${discardId}"]`);
  await discardControl.click();
  const discarded = await discardedResponse;
  expect(await discarded.json()).toEqual({ discarded: true });
  await expect(page.locator('[data-conversation-held-row]')).toHaveCount(1, { timeout: WAIT_MS });
  expect((await getJson(server, path)).held_prompts[0].held_prompt_id).toBe(promoteId);
  const promotedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/held-prompts/${promoteId}/promote`) && response.request().method() === 'POST',
  );
  const promoteControl = page.locator(`[data-conversation-held-promote="send_now"][data-held-prompt-id="${promoteId}"]`);
  await promoteControl.click();
  const promoted = await promotedResponse;
  expect(promoted.request().postDataJSON()).toEqual({ mode: 'send_now' });
  expect(await promoted.json()).toEqual({ promoted: true, fate: 'started' });
  await expect(page.locator('[data-conversation-held-row]')).toHaveCount(0, { timeout: WAIT_MS });
  expect((await getJson(server, path)).held_prompts).toEqual([]);
  const events: JsonObject[] = (await getJson(server, path + '/events')).events;
  expect(
    events.some(
      (event) => event.kind === 'prompt_discarded' && event.payload.sender_message_id === 'sender-1',
    ),
  ).toBe(true);
  expect(
    events.some(
      (event) =>
        event.kind === 'prompt' &&
        event.payload.sender_message_id === 'sender-2' &&
        event.payload.mode === 'send_now',
    ),
  ).toBe(true);

  const sendPath = `**/api/tickets/${ticketId}/conversation/send`;
  const field = page.locator('[data-conversation-input]');
  const send = page.locator('[data-conversation-send]');
  const transcript = page.locator('[data-conversation-content]');
  // A send answers at acceptance. The record then says how it was delivered: a steer
  // joins the running turn, and the other two start a turn.
  for (const [mode, words, steered] of [
    ['steer', 'Add this to the running turn.', true],
    ['send_now', 'Start this in a new turn now.', false],
    ['queue', 'Send this to the idle agent.', false],
  ] as const) {
    await field.fill(words);
    if (mode === 'queue') {
      await post(server, `/api/test/signals/${conversationId}/finish`);
      await expect.poll(async () => (await getJson(server, path)).is_running).toBe(false);
      await expect(page.locator('[data-conversation-send-mode-trigger]')).toHaveCount(0);
    } else {
      await page.locator('[data-conversation-send-mode-trigger]').click();
      await page.locator(`[data-conversation-send-mode-choice="${mode}"]`).click();
    }
    const release = Promise.withResolvers<void>();
    await page.route(sendPath, async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    const response = page.waitForResponse(result => result.url().endsWith(`/tickets/${ticketId}/conversation/send`));
    try {
      await send.click();
      const pending = transcript.locator('[data-conversation-outgoing]').filter({ hasText: words });
      await expect(pending).toBeVisible();
      await expect(queue).toHaveCount(0);
      // The ledger owns the send before the request reaches home.
      await expect(field).toHaveValue('');
      await expect(field).toBeEnabled();
      await field.fill('The next draft');
      await captureSuccess(page, `ticket-${mode === 'queue' ? 'idle-send' : mode}.png`);
    } finally {
      release.resolve();
    }
    const answered = await response;
    await expect(field).toHaveValue('The next draft');
    await expect(field).toBeEnabled();
    const messageId = answered.request().postDataJSON().sender_message_id;
    expect(await answered.json()).toMatchObject({ conversation_id: conversationId, fate: 'accepted', message_id: messageId });
    await expect.poll(async () => {
      const recorded: JsonObject[] = (await getJson(server, path + '/events')).events;
      const prompt = recorded.find((event) => event.kind === 'prompt' && event.payload.sender_message_id === messageId);
      return prompt === undefined ? null : prompt.payload.mode === 'steer';
    }, { timeout: WAIT_MS }).toBe(steered);
  }

  const failed = 'This message receives a confirmed refusal.';
  await page.route(sendPath, route => route.fulfill({
    json: { conversation_id: conversationId, fate: 'refused', refusal_reason: 'write_to_backend_failed' },
  }), { times: 1 });
  await field.fill(failed);
  await send.click();
  // A refused send gives its words back to the box, with the reason under it.
  await expect(field).toHaveValue(failed);
  await expect(field).toBeEnabled();
  await expect(page.locator('[data-conversation-error]')).toHaveText('Not delivered. The backend did not receive it.');
  await expect(transcript.locator('[data-conversation-outgoing]').filter({ hasText: failed })).toHaveCount(0);
  await captureSuccess(page, 'ticket-failed-send.png');
  await field.fill('Edited after refusal');
  await expect(field).toHaveValue('Edited after refusal');

  // A receipt says that a message was refused, not why. The real Try again must ask home first and
  // send only when a copy can arrive. Home never gets these words, so no row explains the refusal.
  // The answers here belong to the test. Server tests prove the guard that names a missing session.
  const words = 'Synthetic words for one retry.';
  const sent: { id: string; words: string }[] = [];
  const refused = new Map<string, { reads: number; asked: PromiseWithResolvers<void> }>();
  const olderReply = Promise.withResolvers<void>();
  let home: 'silent' | 'ordinary' | 'missing' = 'silent';
  const retry = (id: string) => page.locator(`[data-conversation-held-send-again="${id}"]`);
  // Every send counts, with these words or not.
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/conversation/send')) return;
    const body = request.postDataJSON();
    sent.push({ id: body.sender_message_id, words: body.content[0]?.text });
  });
  await page.route(sendPath, route => {
    const body = route.request().postDataJSON();
    if (body.content[0]?.text !== words) return route.fallback();
    return route.fulfill({ json: { conversation_id: conversationId, fate: 'accepted', message_id: body.sender_message_id } });
  });
  await page.route('**/api/conversation/owner-sends/*', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const message = refused.get(id);
    if (!message) return route.fallback();
    const read = ++message.reads;
    message.asked.resolve();
    const answer = (outcome: JsonObject) => route.fulfill({
      json: { outcome: { message_id: id, conversation_id: conversationId, refusal_reason: null, reason: null, ...outcome } },
    });
    // The second message's first read left before the refusal, and lands after the press.
    if (id === sent[1]?.id && read === 1) {
      await olderReply.promise;
      return answer({ outcome: 'pending' });
    }
    if (home === 'silent') return route.abort('connectionreset');
    return answer({
      outcome: 'refused', refusal_reason: 'backend_did_not_start', reason: 'Synthetic refusal.',
      ...(home === 'missing' ? { saved_session_missing: true } : {}),
    });
  });
  await page.route(/\/view\/receipts\?/, async route => {
    const asked = JSON.parse(new URL(route.request().url()).searchParams.get('message_ids') ?? '[]') as string[];
    const ours = asked.filter(id => refused.has(id));
    if (ours.length === 0) return route.fallback();
    await Promise.all(ours.map(id => refused.get(id)!.asked.promise));
    const response = await route.fetch();
    const body = await response.json();
    body.receipts.push(...ours.map(id => ({ sender_message_id: id, source_sequence: 1, fate: 'prompt_refused' })));
    return route.fulfill({ response, json: body });
  });
  /** The tab comes back, so the pane asks home about the message and then reads its receipt. */
  const refuseByReceipt = async (id: string) => {
    // The pane asks about a message only after it has taken the answer to that message's own send.
    await expect(page.locator(`[data-conversation-outgoing="${id}"][data-conversation-accepted="true"]`)).toHaveCount(1, { timeout: WAIT_MS });
    refused.set(id, { reads: 0, asked: Promise.withResolvers<void>() });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(retry(id)).toHaveText('Try again', { timeout: WAIT_MS });
  };
  try {
    await field.fill(words);
    await send.click();
    await expect.poll(() => sent.length, { timeout: WAIT_MS }).toBe(1);
    const first = sent[0]!.id;
    await refuseByReceipt(first);
    // The read as the tab came back, and the one that the receipt asked for.
    await expect.poll(() => refused.get(first)!.reads, { timeout: WAIT_MS }).toBe(2);

    // Home does not answer: the button is ready again only when the press has ended.
    await retry(first).click();
    await expect.poll(() => refused.get(first)!.reads, { timeout: WAIT_MS }).toBe(3);
    await expect(retry(first)).toHaveText('Try again', { timeout: WAIT_MS });
    await expect(retry(first)).toBeEnabled();
    expect(sent).toHaveLength(1);

    // An ordinary refusal: the words go once, as a new message that takes over the bubble.
    home = 'ordinary';
    await retry(first).click();
    await expect.poll(() => sent.length, { timeout: WAIT_MS }).toBe(2);
    await expect(page.locator(`[data-conversation-outgoing="${first}"]`)).toHaveCount(0, { timeout: WAIT_MS });
    const second = sent[1]!.id;
    expect(second).not.toBe(first);
    expect(sent.map(message => message.words)).toEqual([words, words]);

    // The saved session is missing, and the older reply is still on its way at the press.
    home = 'missing';
    await refuseByReceipt(second);
    await retry(second).click();
    await expect(retry(second)).toHaveText('Sending…');
    expect(refused.get(second)!.reads).toBe(1);
    olderReply.resolve();
    // The older read, the one that the receipt asked for, and the press's own.
    await expect.poll(() => refused.get(second)!.reads, { timeout: WAIT_MS }).toBe(3);
    // The message's menu is shut while the press runs, so an open one means that it ended.
    const copy = page.locator(`[data-conversation-outgoing="${second}"]`);
    await expect(copy.locator('[data-conversation-message-more]')).toBeEnabled({ timeout: WAIT_MS });
    await expect(retry(second)).toHaveCount(0);
    await expect(copy).toHaveCount(1);
    expect(sent).toHaveLength(2);
  } finally {
    // A held answer would keep the page from closing.
    olderReply.resolve();
    for (const message of refused.values()) message.asked.resolve();
  }
});

test('test_private_credential_save_survives_reload_and_reaches_the_actual_wire', async ({
  signalServer,
  newContext,
}) => {
  // Only browser → private owner API → encrypted store → live card proves this wiring.
  //
  // Reuse the existing Signal host and backend wire. Component tests cover the state
  // matrix; this one case covers the connected save, durable replay and actual delivery.
  const server = signalServer;
  const conversationId = 'e2e-ticket-private-credential';
  const ticketId: string = (
    await cli(server, ['ticket', 'create', '--input-json', '-'], {
      stdin: JSON.stringify({
        worker_type: 'coding',
        title: 'Supply an API key',
        brief: 'Agreed brief.',
        manager: { kind: 'chief', id: 'chief' },
      }),
      settleBrief: true,
    })
  ).id;
  await post(server, `/api/test/signals/${conversationId}/start`, { ticket_id: ticketId });
  const requestId = randomUUID();
  const requestedName = 'Panels_provider_production';
  const response = await fetch(server.base + '/api/credentials/requests', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(await agentHeaders(server, 'worker', ticketId, { conversationId })),
    },
    body: JSON.stringify({
      request_id: requestId,
      name: requestedName,
      provider: 'Provider',
      use: 'Read the authorized production measurement',
      auth_kind: 'bearer',
      header_name: null,
      help: 'Create a read key in the provider settings.',
      help_url: 'https://example.com/api-keys',
      replacement: null,
    }),
  });
  const responseText = await response.text();
  expect(response.status, responseText).toBe(200);
  expect(JSON.parse(responseText).state).toBe('pending');
  await post(server, `/api/test/signals/${conversationId}/finish`);
  const context = await newContext();
  const cardSelector = `[data-credential-request="${requestId}"]`;
  const page = await openTicketConversation(server, ticketId, context, cardSelector);
  const card = page.locator(cardSelector);
  await page.reload();
  await page.waitForSelector('[data-conversation-rest-bar]', { timeout: WAIT_MS });
  // A key request lives in Chat only: the docked composer never takes it over.
  await expect(page.locator(cardSelector)).toHaveCount(0);
  await openConversationLayer(page);
  await expect(card).toHaveAttribute('data-credential-state', 'pending', { timeout: WAIT_MS });
  await expect(page.locator(`[data-conversation-box] ${cardSelector}`)).toHaveCount(0);
  // Three captures share this connected case; no repeated backend or state matrix.
  for (const [label, width, height] of [
    ['desktop', 1280, 900],
    ['phone', 390, 844],
    ['short', 320, 568],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(card).toBeVisible({ timeout: WAIT_MS });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await captureSuccess(page, `credential-request-connected-${label}.png`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const secret = 'synthetic-browser-owner-only-' + randomUUID().replaceAll('-', '');
  const posted: [string, string | null][] = [];
  page.on('request', (request) => posted.push([request.url(), request.postData()]));
  await card.getByRole('textbox', { name: 'Key name', exact: true }).fill(requestedName + '_edited');
  // A paste with spaces at the end: the card says what the save keeps, without the key.
  await card.getByLabel('API key', { exact: true }).fill(secret + '  ');
  await expect(card.locator('[data-credential-key-note]')).toHaveText(
    `${secret.length} characters · Removes spaces at the ends`,
  );
  await captureSuccess(page, 'credential-request-connected-pasted.png');
  const savedResponse = page.waitForResponse(
    (result) =>
      result.url().endsWith(`/credentials/requests/${requestId}/save`) && result.request().method() === 'POST',
  );
  await card.getByRole('button', { name: 'Save key', exact: true }).click();
  const saved = await savedResponse;
  await expectResponse(saved.status(), 200, saved);
  expect(saved.request().postDataJSON()).toEqual({
    name: requestedName + '_edited',
    value: secret + '  ',
    expected_revision: null,
  });
  const body = await saved.json();
  expect(body.state).toBe('saved');
  expect(body.delivery.status).toBe('started');
  expect(posted.filter(([, data]) => data && data.includes(secret)).map(([url]) => url)).toEqual([saved.url()]);
  await expect(card).toHaveAttribute('data-credential-state', 'saved', { timeout: WAIT_MS });
  await expect(card.locator('input')).toHaveCount(0);
  expect(await page.locator('[data-conversation-thread]').innerText()).not.toContain(secret);
  withDatabase(server, (database) =>
    database.read((sql) => {
      const metadata = read_metadata(sql, body.credential.id);
      expect(metadata.reference.name).toBe(requestedName + '_edited');
      expect(metadata.revision).toBe(1);
      expect(read_encrypted(sql, metadata.id).ciphertext.includes(Buffer.from(secret))).toBe(false);
    }),
  );
  const events = (await getJson(server, `/api/conversation/conversations/${conversationId}/events`)).events;
  expect(JSON.stringify(events)).not.toContain(secret);
  const delivered: string[] = (await getJson(server, `/api/test/signals/${conversationId}/delivered`)).texts;
  expect(delivered.length, JSON.stringify(delivered)).toBe(2);
  expect(delivered.at(-1)!.includes(requestId) && delivered.at(-1)!.includes('"outcome":"saved"')).toBe(true);
  expect(delivered.at(-1)).toContain(requestedName + '_edited');
  expect(delivered.join('')).not.toContain(secret);
  await post(server, `/api/test/signals/${conversationId}/finish`);
  await page.reload();
  await page.waitForSelector('[data-conversation-rest-bar]', { timeout: WAIT_MS });
  await openConversationLayer(page);
  await expect(card).toHaveAttribute('data-credential-state', 'saved', { timeout: WAIT_MS });
  await expect(card.locator('input')).toHaveCount(0);
  // The record is one row: "API key saved" and the provider.
  await expect(card.locator('[data-credential-record]')).toContainText('API key saved', { timeout: WAIT_MS });
  await captureSuccess(page, 'credential-request-connected-saved.png');
});

test('test_web_link_in_agent_message_opens_in_a_new_tab_and_panels_keeps_its_place', async ({
  signalServer,
  newContext,
}) => {
  // A same-tab link leaves Panels, and Back then returns to the first screen. Only a real
  // browser shows which tab a click opens and whether the Panels tab stays where it was.
  const server = signalServer;
  const conversationId = 'e2e-ticket-web-link';
  const ticketId = await createTicketConversation(server, { conversationId, title: 'Ticket with a web link' });
  await post(server, `/api/test/signals/${conversationId}/message`, {
    kind: 'ticket',
    id: ticketId,
    label: 'Proof Worker',
    text: 'The test copy runs at [this address](https://outside.example.org/copy).',
  });
  const context = await newContext();
  await context.route('https://outside.example.org/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Outside</title>' }),
  );
  const page = await openTicketConversation(server, ticketId, context, '.markdown-block a');
  const panelsUrl = page.url();
  const [outside] = await Promise.all([context.waitForEvent('page'), page.locator('.markdown-block a').click()]);
  await outside.waitForLoadState();
  expect(outside.url()).toBe('https://outside.example.org/copy');
  expect(page.url()).toBe(panelsUrl);
});

// One owner for a sent message: a Queue send behind a running turn is saved in the tab and
// held by the server. A reload brings both copies back, and the ledger draws it once, in the
// tray. When the agent takes it, it leaves the tray and its row draws it once in the thread.
// Only a real browser with a live server crosses the tab store, the server queue and the row.
test('test_queued_send_survives_a_reload_once_in_the_tray_then_once_in_the_thread', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const conversationId = 'e2e-ticket-queued-reload';
  const ticketId = await createTicketConversation(server, { conversationId, title: 'Queue across a reload' });
  const path = `/api/conversation/conversations/${conversationId}`;
  await expect.poll(async () => (await getJson(server, path)).is_running, { timeout: WAIT_MS }).toBe(true);
  const context = await newContext();
  const page = await openTicketConversation(server, ticketId, context, '[data-conversation-input]');
  const words = 'When this turn ends, write the release note.';
  await page.locator('[data-conversation-input]').fill(words);
  await page.locator('[data-conversation-send-mode-trigger]').click();
  await page.locator('[data-conversation-send-mode-choice="queue"]').click();
  await page.locator('[data-conversation-send]').click();
  const tray = page.locator('[data-conversation-held-stack] [data-conversation-held-row]').filter({ hasText: words });
  const thread = page.locator('[data-conversation-content]').getByText(words);
  await expect(tray).toHaveCount(1, { timeout: WAIT_MS });
  await expect.poll(async () => (await getJson(server, path)).held_prompts.length, { timeout: WAIT_MS }).toBe(1);

  await page.reload();
  await page.locator('[data-conversation-expand], [data-conversation-state="opened"]').first().waitFor({ timeout: WAIT_MS });
  if (await page.locator('[data-conversation-state="opened"]').count() === 0) await openConversationLayer(page);
  await expect(tray).toHaveCount(1, { timeout: WAIT_MS });
  await expect(thread).toHaveCount(0);
  await captureSuccess(page, 'ticket-queued-after-reload.png');

  await post(server, `/api/test/signals/${conversationId}/finish`);
  await expect(tray).toHaveCount(0, { timeout: WAIT_MS });
  await expect(thread).toHaveCount(1, { timeout: WAIT_MS });
  await captureSuccess(page, 'ticket-queued-delivered-once.png');
});

// The dock row works both ways: a click on its empty space opens the closed conversation and
// closes the open one, and its options are in the page's ••• menu. Where a click lands in the
// row, past Focus / Full, is real hit-testing in the full layout, which only a browser has.
// The menu's Earlier conversations reads the Ticket's real history from the server, and only
// the Ticket page can name the Ticket as that history's owner.
test('test_the_dock_row_closes_the_open_conversation_and_its_options_are_in_the_page_menu', async ({
  signalServer,
  newContext,
}) => {
  const earlierId = 'e2e-ticket-row-close-earlier';
  const ticketId = await createTicketConversation(signalServer, { conversationId: earlierId, title: 'Close from the row' });
  await post(signalServer, '/api/test/signals/e2e-ticket-row-close/start');
  await bindConversation(signalServer, 'ticket', ticketId, 'e2e-ticket-row-close');
  const page = await openTicketConversation(signalServer, ticketId, await newContext(), '[data-conversation-input]');
  const opened = page.locator('[data-conversation-pane][data-conversation-state="opened"]');
  const row = page.locator('[data-conversation-rest-bar]');
  await expect(row.locator('[aria-label="Conversation options"]')).toHaveCount(0);

  // The page's ••• carries the conversation's options. Pressing it, and its rows, keeps the conversation open.
  await page.locator('[data-stage-top-line] [data-page-actions]').click();
  const newConversation = page.locator('[data-page-action="conversation-new"]');
  await expect(newConversation).toHaveText('New conversation');
  await newConversation.click();
  await expect(newConversation).toHaveText('Confirm — this ends the current one');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-page-actions-menu]')).toHaveCount(0);
  // The Ticket type is plain text. The adjacent owner name is a link.
  const facts = page.locator('[data-stage-top-line] [data-page-facts]');
  await facts.getByText('Coding', { exact: true }).click();
  await expect(page.locator(`[data-screen="ticket"][data-ticket-id="${ticketId}"]`)).toBeVisible();
  await expect(opened).toHaveCount(1);

  // Focus / Full keeps its own job; the row's empty space closes, and the same place opens again.
  await chooseLens(row, 'full');
  await expect(page.locator('[data-conversation-pane][data-conversation-lens="full"]')).toHaveCount(1);
  await expect(opened).toHaveCount(1);
  await row.click({ position: { x: 8, y: 16 } });
  await expect(opened).toHaveCount(0);
  await row.click({ position: { x: 8, y: 16 } });
  await expect(opened).toHaveCount(1);

  // Earlier conversations opens the Ticket's earlier conversation read-only, and leads back.
  const readOnly = page.locator('[data-conversation-read-only-notice]');
  const pickFromHistory = async (value: string) => {
    await page.locator('[data-stage-top-line] [data-page-actions]').click();
    await page.locator('[data-page-action="conversation-history"]').click();
    await page.locator(`[data-history-picker] [data-listbox-picker-value="${value}"]`).click();
  };
  await pickFromHistory(earlierId);
  await expect(readOnly).toHaveCount(1, { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-input]')).toHaveCount(0);
  await captureSuccess(page, 'ticket-earlier-conversation.png');
  await pickFromHistory('__current__');
  await expect(readOnly).toHaveCount(0, { timeout: WAIT_MS });
  await expect(page.locator('[data-conversation-input]')).toHaveCount(1);

  // The owner link leaves the Ticket for the Chief's page.
  await facts.getByRole('link', { name: 'The Boss', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'The Boss', level: 1, exact: true })).toBeVisible();
});
