import {
  api,
  decide,
  bindConversation,
  captureSuccess,
  expect,
  openReviewPass,
  proposeAsWorker,
  settleAnimations,
  test,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

async function ticketWithConversation(server: ServerHandle, projectId: string, title: string, conversationId: string): Promise<string> {
  const ticket = await api.post(server, '/api/tickets', {
    title,
    worker_type: 'coding',
    brief: 'Approved task.',
    project_id: projectId,
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(ticket.id);
  await decide(server, id, `approve-brief-${id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await post(server, `/api/test/signals/${conversationId}/start`);
  await bindConversation(server, 'ticket', id, conversationId);
  return id;
}

test('test_review_answers_a_question_and_a_permission_ask', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Review ask proof' });
  const questionTicket = await ticketWithConversation(server, String(project.id), 'Answer a question', 'review-ask-question');
  await proposeAsWorker(server, questionTicket, 'The plan waits beside the question.');
  await post(server, '/api/test/signals/review-ask-question/questions');
  const permissionTicket = await ticketWithConversation(server, String(project.id), 'Answer a permission ask', 'review-ask-permission');
  await post(server, '/api/test/signals/review-ask-permission/backend-news', {
    events: [
      {
        kind: 'permission_asked',
        ask_id: 'ask-1',
        title: 'Run the fixture clean-up?',
        detail: 'rm -r tests/fixtures',
        options: [
          { option_id: 'once', label: 'Allow once', option_kind: 'allow_once' },
          { option_id: 'session', label: 'Allow for this session', option_kind: 'allow_always' },
          { option_id: 'deny', label: 'Deny', option_kind: 'reject_once' },
        ],
      },
    ],
  });

  const page = await openReviewPass(await newContext(), server, '[data-review-ticket-card]');
  page.setDefaultTimeout(WAIT_MS);
  await expect(page.locator('[data-review-badge]').first()).toHaveText('2');

  const card = (ticketId: string) => page.locator(`[data-review-ticket-card][data-ticket-id="${ticketId}"]`);
  const answerQuestion = async () => {
    const shown = card(questionTicket);
    // An answered question keeps its words while it leaves.
    const question = shown.locator('[data-deck-part]:not([data-deck-leaving]) [data-review-ask="question"]');
    await expect(question).toBeVisible();
    await expect(shown.locator('[data-accept]')).toBeVisible();
    await settleAnimations(page);
    await shown.locator('[data-review-ask-choice="Composer"]').click();
    await shown.locator('[data-review-ask-choice="Transcript"]').click();
    const words = question.locator('[data-review-ask-own-words]').last();
    const sendAnswer = shown.locator('[data-review-ask-send]');
    await page.route('**/user-input-answers', (route) =>
      route.fulfill({ status: 422, json: { detail: 'The answer was refused.' } }), { times: 1 });
    await words.fill('First draft');
    await sendAnswer.click();
    await expect(shown.getByText('The answer was refused.', { exact: true })).toBeVisible();
    await expect(words).toHaveValue('First draft');
    await words.fill('Recorded replay');
    // The next question comes while the answered one still leaves. The slowed clock holds that moment,
    // and it slows only while the answer is on its way, so no press waits on a slowed move.
    const clock = await page.context().newCDPSession(page);
    await page.route('**/user-input-answers', async (route) => {
      await clock.send('Animation.setPlaybackRate', { playbackRate: 0.02 });
      await route.continue();
    }, { times: 1 });
    await sendAnswer.click();
    await expect(question).toHaveCount(0);
    await expect(shown.locator('[data-deck-leaving]')).toHaveCount(1);
    // A question that can be declined asks first when the answer has words. Cancel and a refusal keep
    // them. An empty answer declines with one press.
    await post(server, '/api/test/signals/review-ask-question/backend-news', {
      events: [{ kind: 'UserInputRequested', values: { request: { request_id: 'form-1', can_decline: true, questions: [{
        question_id: 'place', header: 'Place', question: 'Where does it go first?', options: [],
        multi_select: false, allow_other: true, text_only: true,
      }, {
        question_id: 'start', header: 'Start', question: 'May it start?',
        options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }],
        multi_select: false, allow_other: false,
      }] } } }],
    });
    await expect(question).toBeVisible();
    // Choices alone say nothing about files, because no file can go in here.
    await expect(question.locator('[data-review-ask-question="start"]')).not.toContainText('attach');
    await clock.send('Animation.setPlaybackRate', { playbackRate: 1 });
    const declines: string[] = [];
    page.on('request', (sent) => { if (sent.method() === 'POST' && sent.url().endsWith('/user-input-declines')) declines.push(sent.url()); });
    const decline = shown.locator('[data-review-ask-decline]');
    const confirm = page.locator('[data-decline-confirm]');
    await words.fill('After the review.');
    await decline.click();
    await expect(confirm.getByRole('heading', { name: 'Decline this question?' })).toBeVisible();
    await captureSuccess(page, 'review-decline-asks-first.png');
    await confirm.locator('[data-decline-cancel]').click();
    await expect(confirm).toBeHidden();
    await expect(words).toHaveValue('After the review.');
    expect(declines).toHaveLength(0);
    await page.route('**/user-input-declines', (route) => route.fulfill({ json: { fate: 'refused' } }), { times: 1 });
    await decline.click();
    await confirm.locator('[data-decline-confirmed]').click();
    // The dialog holds the page until it has left.
    await expect(confirm).toBeHidden();
    await expect(shown.locator('[data-review-ask-note]')).toContainText('The backend did not take that decline.');
    await expect(words).toHaveValue('After the review.');
    expect(declines).toHaveLength(1);
    await words.fill('');
    await decline.click();
    await expect(question).toHaveCount(0);
    expect(declines).toHaveLength(2);
    await expect(shown.locator('[data-accept]')).toBeVisible();
    const note = shown.locator('[data-review-revision-input]');
    const decisions = '**/decision-operations/*';
    const refuseNextDecision = async (reason: string) => {
      await page.route(decisions, (route) => route.request().method() === 'POST'
        ? route.fulfill({ status: 422, json: { error: { code: 'validation', message: reason, detail: {} } } })
        : route.fallback(), { times: 2 });
    };
    await refuseNextDecision('Send-back note was refused.');
    await note.fill('Keep this send-back note');
    await shown.locator('[data-send-back]').click();
    await expect(shown.locator('[data-decision-returned]')).toHaveText('Not sent back. Send-back note was refused.');
    await expect(note).toHaveValue('Keep this send-back note');
    await note.fill('Keep this approval note');
    await refuseNextDecision('Approval note was refused.');
    await shown.locator('[data-accept]').click();
    await page.locator('[data-ceiling-picker-choice="needs_implementation"]:visible').click();
    await page.locator('[data-scope-holder="owner"]:visible').click();
    await expect(shown.locator('[data-decision-returned]')).toHaveText('Not approved. Approval note was refused.');
    await expect(note).toHaveValue('Keep this approval note');
    // Risk: ⌘↩ approves a note that was meant to send the card back.
    await note.click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(shown.locator('[data-accept]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(note).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-ceiling-picker-panel]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-ceiling-picker-panel]')).toHaveCount(0);
    await shown.locator('[data-accept]').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-ceiling-part="holder"]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Enter');
  };
  const answerPermission = async () => {
    const shown = card(permissionTicket);
    await expect(shown.locator('[data-review-ask="permission"]')).toBeVisible();
    // A press in the first moment of a card does nothing.
    await settleAnimations(page);
    // Escape must close the answer menu and keep focus on this card in Review.
    const more = shown.getByRole('button', { name: 'More answers' });
    await shown.getByRole('button', { name: 'Allow once' }).focus();
    await page.keyboard.press('Tab');
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    const session = shown.getByRole('menuitem', { name: 'Allow for this session' });
    await expect(session).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await shown.getByRole('button', { name: 'Allow once' }).click();
  };
  const first = await page.locator('[data-review-ticket-card]').first().getAttribute('data-ticket-id');
  if (first === questionTicket) {
    await answerQuestion();
    await answerPermission();
  } else {
    await answerPermission();
    await answerQuestion();
  }
  await expect(page.locator('[data-review-ticket-card]')).toHaveCount(0);

  const received = await (await fetch(server.base + '/api/test/signals/review-ask-question/answers')).json();
  expect(received).toEqual({
    'input-1': {
      scope: { answers: ['Composer', 'Transcript'] },
      proof: { answers: ['Recorded replay'] },
    },
  });
  const events = (await (await fetch(server.base + '/api/conversation/conversations/review-ask-permission/history?limit=100')).json()).events;
  expect(events.filter((event: { kind: string }) => event.kind === 'permission_answered').map((event: { payload: { option_id: string } }) => event.payload.option_id)).toEqual(['once']);
});
