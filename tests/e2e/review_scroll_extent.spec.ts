import {
  api,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openReviewPass,
  proposeAsWorker,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const LONG_PROPOSAL = Array.from(
  { length: 30 },
  (_, index) => `Paragraph ${index + 1} of a long proposal that makes the card taller than the page, with enough words to wrap.`,
).join('\n\n');

test('test_review_scroll_past_card_end_moves_nothing_above_it', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Scroll proof' });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Card A',
    worker_type: 'coding',
    brief: 'Approved task.',
    project_id: String(project.id),
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(ticket.id);
  await decide(server, id, `approve-brief-${id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await proposeAsWorker(server, id, LONG_PROPOSAL);
  await post(server, '/api/test/signals/sig-a/start');
  await post(server, '/api/test/signals/sig-a/finish');
  await bindConversation(server, 'ticket', id, 'sig-a');
  await connectedMessage(server, 'sig-a', ticketPrincipal(id), 'Done. The plan waits for your approval.');

  for (const desktopWindow of [false, true]) {
    const context = await newContext();
    if (desktopWindow) {
      await context.addInitScript(() => {
        const mark = () => document.documentElement.toggleAttribute('data-desktop-window', true);
        if (document.documentElement) mark();
        else document.addEventListener('readystatechange', mark, { once: true });
      });
    }
    const page = await openReviewPass(context, server, '[data-review-ticket-card]');
    page.setDefaultTimeout(WAIT_MS);
    await page.setViewportSize({ width: 1512, height: 949 });
    const scroller = page.locator('[data-deck-scroll]');
    await expect(scroller).toBeVisible();

    await page.evaluate(() => {
      const state = window as unknown as { __wheels: number; __scrolling: Set<EventTarget> };
      state.__wheels = 0;
      state.__scrolling = new Set();
      addEventListener('wheel', () => { state.__wheels += 1; }, { capture: true, passive: true });
      document.addEventListener('scroll', (event) => state.__scrolling.add(event.target!), { capture: true, passive: true });
      document.addEventListener('scrollend', (event) => state.__scrolling.delete(event.target!), { capture: true });
    });
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let step = 1; step <= 20; step += 1) {
      await page.mouse.wheel(0, 400);
      await page.waitForFunction((step) => (window as unknown as { __wheels: number }).__wheels >= step, step);
    }
    await expect.poll(() => scroller.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForFunction(() => (window as unknown as { __scrolling: Set<EventTarget> }).__scrolling.size === 0);

    const result = await scroller.evaluate((node) => {
      const moved: string[] = [];
      for (let box = node.parentElement; box; box = box.parentElement) {
        if (box.scrollTop !== 0 || box.scrollLeft !== 0) {
          moved.push(`${box.tagName}.${String(box.className).slice(0, 80)} top=${box.scrollTop} left=${box.scrollLeft}`);
        }
      }
      const root = document.scrollingElement;
      if (root && (root.scrollTop !== 0 || root.scrollLeft !== 0)) moved.push(`document top=${root.scrollTop}`);
      return { moved, own: node.scrollTop, end: node.scrollHeight - node.clientHeight };
    });
    expect(result.end).toBeGreaterThan(0);
    expect(result.own).toBeGreaterThanOrEqual(result.end - 1);
    expect(result.moved, 'no box above the card scroll area has a scroll position').toEqual([]);
    if (!desktopWindow) continue;

    // Risk: something in the background moves the text that the owner reads. Each step starts where
    // the last paragraph stands, and only the owner's press changes the place.
    const front = page.locator('[data-deck-item]:not([data-deck-leaving])');
    const versions = front.locator('[data-review-item-type="proposal"]');
    const lastWords = versions.first().getByText('Paragraph 30 of');
    const place = async () => (await lastWords.boundingBox())!.y;
    const note = versions.first().locator('[data-review-revision-input]');
    await note.fill('Half a note');
    const before = await place();
    // HTML that scrolls by itself, in the version that comes in below.
    const moves = `/files/tickets/${id}/filed/moves/moves.html`;
    const moving = Buffer.from('<p id="start">Start</p><div style="height:300px"></div>'
      + '<script>let runs = 0; setInterval(() => { document.querySelector("#start").scrollIntoView(); if (++runs === 5) console.log("Tried often"); }, 100)</script>');
    await page.route(`**${moves}*`, (route) => route.fulfill({ json: { size: moving.length, base64: moving.toString('base64'), version: '1' } }));
    // A look inside the frame counts as a press there, and then the HTML can scroll. So it says itself that it tried.
    const tried = page.waitForEvent('console', { predicate: (line) => line.text() === 'Tried often', timeout: WAIT_MS });
    await proposeAsWorker(server, id, `![Moves](${moves})\n\n${LONG_PROPOSAL}`);
    await expect(versions).toHaveCount(2);
    await expect(versions.last().getByRole('heading', { name: 'New version' })).toBeAttached();
    await tried;
    expect(await place(), 'a new version and its HTML leave the old text in place').toBeCloseTo(before, 0);
    await expect(note).toHaveValue('Half a note');
    // The keys decide nothing on an old version.
    await note.press('ControlOrMeta+Enter');
    await expect(versions).toHaveCount(2);

    await versions.first().getByRole('button', { name: 'Go to the new version' }).click();
    await expect(versions).toHaveCount(1);
    await expect(note).toHaveValue('Half a note');
    await expect(versions.getByText('Paragraph 1 of')).toBeAttached();

    await lastWords.scrollIntoViewIfNeeded();
    await settleAnimations(page);
    const beforeEnd = await place();
    const { stage, stage_reviewers } = await api.get(server, `/api/tickets?id=${id}&detail=full`);
    await api.patch(server, `/api/tickets/${id}`, {
      stage_reviewers: { ...stage_reviewers, [stage]: { kind: 'chief', id: 'chief' } }, expected_stage_reviewers: stage_reviewers,
    });
    await expect(versions.locator('[data-review-ended]')).toHaveText('The Boss reviews this now.');
    expect(await place(), 'a card that another Reviewer gets stays').toBeCloseTo(beforeEnd, 0);
    // A picture counts as a press in the frame for about 5 s, and then the HTML can scroll. So it comes last.
    await captureSuccess(page, 'review-ended-card-stays.png');
  }
});
