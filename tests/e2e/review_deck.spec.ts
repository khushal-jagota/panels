/**
 * Risk: the leaving card loses its padding and height, and every move jumps up before it slides
 * across.
 */
import type { Page } from '@playwright/test';
import {
  api,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openReviewPass,
  proposeAsWorker,
  reviewFront,
  reviewTakesPresses,
  settleAnimations,
  startReviewNew,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { ease } from '../../web/src/lib/motion/timings.ts';
import { post } from './support/conversation.ts';

/** A leaving page goes left by this part of its width, under the next one (DEPTH_SHIFT). */
const UNDER = 0.3;

const LONG_PROPOSAL = Array.from(
  { length: 40 },
  (_, index) => `Paragraph ${index + 1} of a long proposal that makes the card taller than the page.`,
).join('\n\n');

async function reviewTicket(server: ServerHandle, projectId: string, title: string, body?: string): Promise<string> {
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
  if (body) await proposeAsWorker(server, id, body);
  return id;
}

declare global {
  interface Window {
    readAtMoveEnd: (node: Element, read: () => void) => void;
  }
}

type Controls = { barInset: number; gap: number; approveLeft: number | null; noteLeft: number | null };
interface Frame {
  leaving: Controls & { left: number; top: number; width: number; height: number; opacity: number; titleTop: number; titleLeft: number } | null;
  arriving: Controls & { left: number; top: number; opacity: number; lastTitle: boolean } | null;
}

/** A busy page draws no frame at the end of a move, so the move itself says when it has ended. */
async function addMoveEndReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.readAtMoveEnd = (node, read) => {
      const follow = async () => {
        let last: Animation | undefined;
        // A turned move is a second animation, and the first can end before it.
        while (node.isConnected) {
          // The place of a whole card moves. A part of a card moves itself.
          const moved = node.matches('[data-deck-item]') ? node.parentElement! : node;
          const move = moved.getAnimations().find((animation) =>
            (animation.effect as KeyframeEffect).getKeyframes().some((frame) => 'transform' in frame));
          if (!move || move === last) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            continue;
          }
          last = move;
          if (await move.finished.then(() => true, () => false) && node.isConnected) read();
        }
      };
      new MutationObserver(() => void follow()).observe(node, { attributeFilter: ['data-deck-leaving'] });
    };
  });
}

test('test_deck_move_keeps_the_leaving_card_where_it_was', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Deck proof' });
  await reviewTicket(server, String(project.id), 'Card A', LONG_PROPOSAL);
  await reviewTicket(server, String(project.id), 'Card B', LONG_PROPOSAL);
  await reviewTicket(server, String(project.id), 'Card C', LONG_PROPOSAL);
  const queue = await api.get(server, '/api/review/queue');
  const [, next, slow] = queue.entries as { id: string; title: string }[];
  const context = await newContext();
  const workspace = (id: string) => (url: URL) => url.searchParams.get('key') === `/api/tickets/${id}/workspace`;
  let nextReads = 0;
  context.on('request', request => {
    if (workspace(next.id)(new URL(request.url()))) nextReads++;
  });
  const prepared = context.waitForEvent('requestfinished', request => workspace(next.id)(new URL(request.url())));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route(workspace(slow.id), async route => {
    await gate;
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-ticket-card] [data-accept]');
  await prepared;
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 720 });
  const scroller = page.locator('[data-deck-scroll]');
  const first = reviewFront(page);
  const title = first.locator('.review-ticket-title');
  await expect(title).toContainText(/Card [ABC]/);

  await page.evaluate(async () => {
    await document.fonts.ready;
    const running = document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const resting = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top };
  });
  await scroller.evaluate((node) => node.scrollTo(0, 200));
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(100);
  const before = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const title = node.querySelector('.review-ticket-title')!.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height, titleTop: title.top, titleLeft: title.left };
  });

  await addMoveEndReader(page);
  await page.evaluate(() => {
    const frames: Frame[] = [];
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckFrames = frames;
    state.__deckStop = false;
    const read = (node: Element) => {
      const box = node.getBoundingClientRect();
      const title = node.querySelector('.review-ticket-title')?.getBoundingClientRect();
      const bar = node.querySelector('[data-review-top-decisions]')!.getBoundingClientRect();
      const facts = node.querySelector('[data-page-facts]')!.getBoundingClientRect();
      return {
        left: box.left, top: box.top, width: box.width, height: box.height,
        barInset: box.right - bar.right, gap: bar.left - facts.right,
        // A hidden item can still have full opacity and a bounding box.
        opacity: title?.height && getComputedStyle(node).visibility === 'visible' ? Number(getComputedStyle(node).opacity) : 0,
        titleTop: title?.top ?? 0, titleLeft: title?.left ?? 0,
        lastTitle: node.querySelector('.page-line-name--shown') !== null,
        noteLeft: node.querySelector('.revision')?.getBoundingClientRect().left ?? null,
        approveLeft: node.querySelector('[data-accept]')?.getBoundingClientRect().left ?? null,
      };
    };
    const look = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      const arriving = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      frames.push({ leaving: leaving ? read(leaving) : null, arriving: arriving ? read(arriving) : null });
    };
    window.readAtMoveEnd(document.querySelector('[data-deck-item]')!, look);
    const tick = () => {
      look();
      if (!state.__deckStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.keyboard.press('ArrowRight');
  await expect(title).toHaveText(next.title);
  await expect(first.locator('[data-accept]')).toBeVisible();
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const recorded = await page.evaluate(() => {
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckStop = true;
    return state.__deckFrames;
  });
  const frames = recorded.slice(Math.max(0, recorded.findIndex((frame) => frame.leaving)));

  const leaving = frames.filter((frame) => frame.leaving).map((frame) => frame.leaving!);
  const away = before.left - UNDER * before.width;
  expect(leaving.some((frame) => frame.left < before.left - 2 && frame.left > away + 2), 'the card is seen on its way').toBe(true);
  for (const frame of leaving) {
    expect(frame.width).toBeCloseTo(before.width, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.top).toBeCloseTo(before.top, 1);
    expect(frame.titleTop).toBeCloseTo(before.titleTop, 1);
    expect(frame.titleLeft - frame.left).toBeCloseTo(before.titleLeft - before.left, 1);
    // It only slides left, at full strength, and slower than the page that covers it.
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(away - 0.01);
    expect(frame.opacity).toBe(1);
  }
  expect(Math.abs(leaving[0].left - before.left)).toBeLessThan(4);
  expect(leaving.at(-1)!.left).toBeCloseTo(away, 0);

  const arriving = frames.filter((frame) => frame.arriving).map((frame) => frame.arriving!);
  for (const frame of arriving) {
    expect(frame.top).toBeCloseTo(resting.top, 1);
    // It comes from the right edge of the page.
    expect(frame.left).toBeGreaterThanOrEqual(resting.left - 0.01);
    expect(frame.left).toBeLessThanOrEqual(resting.left + before.width + 0.01);
    expect(frame.lastTitle, 'the title of the scrolled card stays with it').toBe(false);
  }
  // The note and buttons must move with the card, even when both cards are visible.
  for (const card of [leaving, arriving]) {
    for (const frame of card) {
      expect(frame.barInset).toBeCloseTo(card.at(-1)!.barInset, 1);
      expect(frame.gap).toBeGreaterThanOrEqual(0);
    }
    const controls = card.filter((frame) => frame.approveLeft !== null && frame.noteLeft !== null);
    expect(controls.some((frame) => Math.abs(frame.left - resting.left) > 2)).toBe(true);
    const start = controls[0];
    for (const frame of controls) {
      expect(frame.approveLeft! - frame.left).toBeCloseTo(start.approveLeft! - start.left, 0);
      expect(frame.noteLeft! - frame.left).toBeCloseTo(start.noteLeft! - start.left, 0);
    }
  }
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
  for (const frame of frames)
    expect(Math.max(frame.leaving?.opacity ?? 0, frame.arriving?.opacity ?? 0)).toBeGreaterThan(0);
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);

  expect(nextReads, 'Skip reuses the prepared proposal').toBe(1);

  // A card that another device decides stays until the owner leaves it, and no empty page comes in between.
  await page.evaluate(() => {
    const state = window as unknown as { __blankPages: number };
    state.__blankPages = 0;
    new MutationObserver((changes) => {
      for (const node of changes.flatMap((change) => [...change.addedNodes])) {
        if (node instanceof Element && node.matches('[data-deck-place]') && !node.querySelector('.review-ticket-title')) state.__blankPages += 1;
      }
    }).observe(document.querySelector('[data-review-root]')!, { childList: true, subtree: true });
  });
  // The Ticket read catches up first. The card must request the queue again without another change.
  const beforeDecision = await api.get(server, '/api/review/queue');
  const queueRead = (url: URL) => url.searchParams.get('key') === '/api/review/queue';
  await page.route(queueRead, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), body: beforeDecision } });
  }, { times: 1 });
  await decide(server, next.id, `decided-elsewhere-${next.id}`, {
    decision: 'approve', field: 'what_changes',
    next_ceiling: 'needs_implementation', next_holder: { kind: 'owner', id: 'owner' },
  });
  await expect(first.locator('[data-review-ended]')).toHaveText('You approved this on another device.');
  await expect(title).toHaveText(next.title);
  await expect(first.locator('[data-accept]')).toHaveCount(0);
  await first.getByRole('button', { name: 'Next card' }).click();
  await expect(title).toHaveText(slow.title);
  expect(await page.evaluate(() => (window as unknown as { __blankPages: number }).__blankPages)).toBe(0);
  await expect(page.locator('[data-deck-leaving]')).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(first.locator('[data-accept]')).toHaveCount(0);
  await settleAnimations(page);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const seen = { leaving: [] as number[], arriving: [] as number[], stop: false };
    (window as unknown as { __reducedLefts: typeof seen }).__reducedLefts = seen;
    const tick = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      const arriving = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      if (leaving) seen.leaving.push(Math.round(leaving.getBoundingClientRect().left * 10) / 10);
      if (arriving?.querySelector('[data-review-empty]')) seen.arriving.push(Math.round(arriving.getBoundingClientRect().left * 10) / 10);
      if (!seen.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  try {
    await page.keyboard.press('ArrowRight');
    await expect(reviewFront(page).locator('[data-review-return]')).toBeVisible();
    await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  } finally {
    release();
  }
  await settleAnimations(page);
  const lefts = await page.evaluate(() => {
    const seen = (window as unknown as { __reducedLefts: { leaving: number[]; arriving: number[]; stop: boolean } }).__reducedLefts;
    seen.stop = true;
    return seen;
  });
  expect(lefts.leaving.length, 'the last card fades out over several frames').toBeGreaterThan(1);
  expect(new Set(lefts.leaving).size).toBe(1);
  expect(lefts.arriving.length, 'the final page fades in over several frames').toBeGreaterThan(1);
  expect(new Set(lefts.arriving).size).toBe(1);
});

test('test_resolved_part_keeps_its_place_while_it_leaves_and_the_gap_closes', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Deck part proof' });
  const id = await reviewTicket(server, String(project.id), 'Mixed card', 'A short proposal.');
  async function addMessage(ticket: string, conversation: string) {
    await post(server, `/api/test/signals/${conversation}/start`);
    await bindConversation(server, 'ticket', ticket, conversation);
    await connectedMessage(server, conversation, ticketPrincipal(ticket), 'A message that waits for the owner.');
  }
  await addMessage(id, 'deck-part');

  const page = await openReviewPass(await newContext(), server, '[data-review-item-type="message"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 720 });
  const part = page.locator('[data-deck-part]:has([data-review-item-type="message"])');
  await expect(part.locator('[data-review-mark-read]')).toBeEnabled();
  const before = await part.evaluate(async (node, timeout) => {
    const deadline = performance.now() + timeout;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const item = node.closest('[data-deck-item]') ?? node;
    const read = () => {
      const box = node.getBoundingClientRect();
      const card = node.querySelector('.review-message-card')!.getBoundingClientRect();
      const keys = document.querySelector('.review-keys')!.getBoundingClientRect();
      return { left: box.left, top: box.top, height: box.height, cardTop: card.top, cardLeft: card.left, keysTop: keys.top };
    };
    let previous = '';
    let stableFrames = 0;
    while (performance.now() < deadline) {
      const animations = item.getAnimations({ subtree: true }).filter((animation) =>
        Number.isFinite(animation.effect?.getComputedTiming().endTime) && animation.playState !== 'finished');
      await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
      await frame();
      const measured = read();
      const geometry = JSON.stringify(measured);
      stableFrames = animations.length === 0 && geometry === previous ? stableFrames + 1 : 0;
      previous = geometry;
      if (stableFrames >= 2) return measured;
    }
    throw new Error('The mixed Review card did not settle before the removal baseline.');
  }, WAIT_MS);

  await addMoveEndReader(page);
  await page.evaluate(() => {
    const frames: unknown[] = [];
    (window as unknown as { __partFrames: unknown[] }).__partFrames = frames;
    const started = performance.now();
    const look = () => {
      const leaving = document.querySelector('[data-deck-part][data-deck-leaving]:has(.review-message-card)');
      if (!leaving) return;
      const box = leaving.getBoundingClientRect();
      const card = leaving.querySelector('.review-message-card')!.getBoundingClientRect();
      frames.push({
        left: box.left, top: box.top, height: box.height, cardTop: card.top, cardLeft: card.left,
        opacity: Number(getComputedStyle(leaving).opacity), keysTop: document.querySelector('.review-keys')!.getBoundingClientRect().top,
      });
    };
    window.readAtMoveEnd(document.querySelector('[data-deck-part]:has(.review-message-card)')!, look);
    const tick = () => {
      look();
      if (performance.now() - started < 1200) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await part.locator('[data-review-mark-read]').click();
  await expect(page.locator('[data-deck-part][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const frames = (await page.evaluate(() => (window as unknown as { __partFrames: unknown[] }).__partFrames)) as Array<{
    left: number; top: number; height: number; cardTop: number; cardLeft: number; opacity: number; keysTop: number;
  }>;

  expect(frames.at(-1)!.left, 'the part leaves to its end').toBeLessThan(before.left - 24);
  for (const frame of frames) {
    expect(frame.cardTop).toBeCloseTo(before.cardTop, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(before.left - 32.01);
    expect(frame.keysTop).toBeLessThanOrEqual(before.keysTop + 0.01);
  }
  const after = await page.evaluate(() => document.querySelector('.review-keys')!.getBoundingClientRect().top);
  expect(after).toBeLessThan(before.keysTop);

  for (const title of ['Harbour', 'Orchard']) {
    await addMessage(await reviewTicket(server, String(project.id), title), title.toLowerCase());
  }
  const front = reviewFront(page);
  await expect(front.locator('[data-review-count]')).toHaveText('3');
  const moves = await page.evaluateHandle(() => {
    type Sample = {
      at: number; left: number; leaving: boolean;
      /** How far the entry is, from 0 to 1: at the last frame, and at the moment of the read. */
      entry?: { width: number; frame: number; live: [number, number] };
    };
    const cards = new Map<Element, Sample[]>();
    const read = (node: Element): Sample => ({
      at: performance.now(),
      left: node.getBoundingClientRect().left,
      leaving: node.hasAttribute('data-deck-leaving'),
    });
    let asked = false;
    let skipped = false;
    // A key or a click runs in its own task, between two frames.
    const skip = (node: Element, samples: Sample[]) => {
      samples.push(read(node));
      const entry = node.getAnimations().find((animation) =>
        (animation.effect as KeyframeEffect).getKeyframes().some((frame) => 'transform' in frame));
      // On a slow page the entry can end before the click.
      const started = entry ? Number(entry.startTime) : -Infinity;
      const duration = entry ? Number(entry.effect!.getComputedTiming().duration) : 1;
      const observer = new MutationObserver(() => {
        observer.disconnect();
        queueMicrotask(() => {
          const from = performance.now();
          const sample = read(node);
          const part = (time: number) => (time - started) / duration;
          sample.entry = {
            width: node.clientWidth,
            frame: part(Number(document.timeline.currentTime)),
            // The clock of WebKit has steps of 1 ms.
            live: [part(from - 1), part(performance.now() + 1)],
          };
          samples.push(sample);
        });
      });
      observer.observe(node, { attributeFilter: ['data-deck-leaving'] });
      skipped = true;
      node.querySelector<HTMLButtonElement>('[data-skip]')!.click();
    };
    const tick = () => {
      for (const node of document.querySelectorAll('[data-deck-item]:not(:has([data-review-empty]))')) {
        const samples = cards.get(node) ?? [];
        if (!cards.has(node)) window.readAtMoveEnd(node, () => samples.push(read(node)));
        cards.set(node, samples);
        const frame = read(node);
        samples.push(frame);
        if (cards.size === 3 && !asked && !frame.leaving && frame.left < window.innerWidth * 0.8) {
          asked = true;
          setTimeout(skip, 0, node, samples);
        }
      }
      if (!skipped || document.querySelector('[data-deck-item][data-deck-leaving]')) requestAnimationFrame(tick);
    };
    tick();
    return cards;
  });
  await front.locator('[data-accept]').click();
  await page.locator('[data-ceiling-picker-choice="needs_implementation"]:visible').click();
  await page.locator('[data-scope-holder="owner"]:visible').click();
  await front.locator('[data-review-reply]').fill('Please go ahead.');
  await reviewTakesPresses(page);
  await front.locator('[data-review-send]').click();
  await expect(front.locator('[data-review-empty]')).toBeVisible();
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);

  const tracks = await moves.evaluate(cards => [...cards.values()]);
  expect(tracks).toHaveLength(3);
  const rest = tracks[0][0].left;
  const away = rest - UNDER * (await front.evaluate((node) => node.clientWidth));
  for (const [index, samples] of tracks.entries()) {
    const action = ['Approve', 'Reply', 'Rapid Skip'][index];
    const exit = samples.filter(sample => sample.leaving);
    // A card is midway for more than 150 ms. A page that draws no frame for so long cannot show it there.
    const drew = (part: typeof samples, check: string) => {
      const longest = Math.max(...part.slice(1).map((sample, k) => sample.at - part[k].at));
      if (longest >= 150) console.log(`LEFT OUT: ${check} of ${action}. The page drew no frame for ${Math.round(longest)} ms.`);
      return longest < 150;
    };
    if (index > 0) expect(samples[0].left, action).toBeGreaterThan(rest + 16);
    if (index === 2) {
      const start = samples.findLast(frame => !frame.leaving)!;
      if (drew(samples.filter(sample => !sample.leaving), 'the Skip midway')) expect(start.left, 'Skip is pressed while the card still arrives').toBeGreaterThan(rest + 2);
      // The entry goes on under the Skip. Until the next frame, Chromium gives the place of the last frame and WebKit the live place.
      const entry = exit[0].entry!;
      const place = (part: number) => rest + entry.width * (1 - ease(part));
      const off = Math.min(
        Math.abs(exit[0].left - place(entry.frame)),
        Math.max(0, exit[0].left - place(entry.live[0]), place(entry.live[1]) - exit[0].left),
      );
      expect(off, 'the card goes on from its place at Skip').toBeLessThan(1);
    }
    if (drew(exit, 'the card midway')) expect(exit.some(frame => frame.left < rest - 2 && frame.left > away + 2), action).toBe(true);
    expect(exit.at(-1)!.left, action).toBeCloseTo(away, 0);
  }

  // What arrives goes below the message on screen, and the half-typed reply stays.
  const late = await reviewTicket(server, String(project.id), 'Late proposal');
  await addMessage(late, 'late');
  await startReviewNew(page);
  const message = front.locator('[data-review-item-type="message"]');
  const reply = message.locator('[data-review-reply]');
  await message.locator('input[type=file]').setInputFiles({ name: 'map.txt', mimeType: 'text/plain', buffer: Buffer.from('A map.') });
  await reply.pressSequentially('Half a reply');
  await expect(message.getByText('map.txt')).toBeVisible();
  await settleAnimations(page);
  const top = () => message.evaluate((node) => node.getBoundingClientRect().top);
  const messageTop = await top();
  await captureSuccess(page, 'late-parts-1-message.png');
  await post(server, '/api/test/signals/late/questions');
  const question = front.locator('[data-review-ask="question"]');
  await expect(question).toBeVisible();
  await settleAnimations(page);
  await captureSuccess(page, 'late-parts-2-question.png');
  expect(await top()).toBeCloseTo(messageTop, 0);
  const questionTop = (await question.boundingBox())!.y;
  expect(questionTop).toBeGreaterThan(messageTop);
  await proposeAsWorker(server, late, LONG_PROPOSAL);
  const accept = front.locator('[data-accept]');
  await expect(accept).toBeVisible();
  await settleAnimations(page);
  await captureSuccess(page, 'late-parts-3-proposal.png');
  expect(await top()).toBeCloseTo(messageTop, 0);
  expect((await question.boundingBox())!.y).toBeCloseTo(questionTop, 0);
  expect((await accept.boundingBox())!.y).toBeGreaterThan(questionTop);
  await expect(reply).toBeFocused();
  await page.keyboard.type(', then the rest');
  await expect(reply).toHaveValue('Half a reply, then the rest');
  await expect(message.getByText('map.txt')).toBeVisible();
  // From the page, the key still sends the reply and does not approve what is out of sight.
  await reply.evaluate((node) => (node as HTMLElement).blur());
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(message).toHaveCount(0);
  await settleAnimations(page);
  await captureSuccess(page, 'late-parts-4-replied.png');
  // The question is the top part now. The key does not approve the proposal below it.
  await expect(front.locator('.review-keys')).not.toContainText('decide');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('[data-ceiling-picker-choice]:visible')).toHaveCount(0);
  await question.locator('[data-review-ask-choice="Composer"]').click();
  await question.locator('[data-review-ask-choice="Transcript"]').click();
  await question.locator('[data-review-ask-own-words]').last().fill('Recorded replay');
  await question.locator('[data-review-ask-send]').click();
  await expect(question).toHaveCount(0);
  await expect(page.locator('[data-deck-part][data-deck-leaving]')).toHaveCount(0);
  await expect(accept).toBeVisible();
  await expect(front.locator('.review-keys')).toContainText('decide');

  // A form in a late proposal gives its answer to the decision, while a message still stands above it.
  const form = await reviewTicket(server, String(project.id), 'Late form');
  await addMessage(form, 'late-form');
  await expect(front.locator('[data-review-count]')).toHaveText('2');
  await page.locator('[data-stage-top-line] [data-skip]').click();
  await expect(front.locator(`[data-ticket-id="${form}"]`)).toBeVisible();
  await expect(message.locator('[data-review-mark-read]')).toBeEnabled();
  await proposeAsWorker(server, form, '<form data-answers><button name="Layout" value="Tabs">Tabs</button> <button name="Layout" value="Cards">Cards</button> <input name="Reason" aria-label="Reason"></form>');
  await front.frameLocator('iframe.sp-frame').getByRole('button', { name: 'Cards' }).click();
  const answers = front.locator('.chat-attachments [data-answers-tile]');
  await expect(answers).toHaveText(/Layout\s*Cards/);
  await answers.click();
  await expect(page.locator('[data-media-viewer] [data-answers-sheet]')).toHaveText(/Layout\s*Cards/);
  await page.keyboard.press('Escape');
  await expect(answers).toBeFocused();
  await expect(message).toBeVisible();
  expect((await accept.boundingBox())!.y).toBeGreaterThan((await message.boundingBox())!.y);
  await captureSuccess(page, 'late-parts-5-form.png');
  const decided = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes(`/api/tickets/${form}/decision-operations/`));
  // Risk: a person presses ⌘↩ in a field to send the answers, and that approves the proposal.
  await message.locator('[data-review-mark-read]').click();
  await expect(message).toHaveCount(0);
  const decisions: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/decision-operations/')) decisions.push(request.url()); });
  const reason = front.frameLocator('iframe.sp-frame').getByLabel('Reason');
  // The page takes back a focus that a script gave, so each press starts with a click.
  await reason.click();
  await page.keyboard.type('Less to read');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(front.locator('[data-send-back]')).toBeFocused();
  await reason.click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(accept).toBeFocused();
  await settleAnimations(page);
  expect(decisions).toEqual([]);
  await page.keyboard.press('ControlOrMeta+Enter');
  const decision = await decided;
  expect((await decision.json()).receipt.outcome).toBe('applied');
  const saved = await (await page.request.get(decision.url())).text();
  expect(saved).toContain('- Layout: Cards');
  expect(saved).toContain('- Reason: Less to read');
});

test('a pasted proposal note keeps the artifact decisions at the bottom', async ({ railServer, newContext }) => {
  const project = await api.post(railServer, '/api/projects', { name: 'Paste proof' });
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  async function cardWithFile(title: string): Promise<void> {
    const ticket = await reviewTicket(railServer, String(project.id), title);
    const folder = join(railServer.root, 'files', 'tickets', ticket, 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'proof.md'), `# ${title}`);
    await proposeAsWorker(railServer, ticket, `Review [the artifact](/files/tickets/${ticket}/artifacts/proof.md).`);
  }
  await cardWithFile('Paste proof');
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await openReviewPass(context, railServer, '[data-review-ticket-card]');
    await page.locator('a[href*="proof.md"]').first().click();
    const input = page.locator('[data-artifact-bar] [data-review-revision-input]');
    await input.waitFor();
    if (viewport.width > 720) await page.locator('[data-stage-sidebar-button]').click();
    await settleAnimations(page);
    await input.click();
    await page.evaluate(async () => navigator.clipboard.writeText(Array.from({ length: 150 }, (_, i) => `Pasted line ${i}: words in the note.`).join('\n')));
    const initial = await page.locator('[data-artifact-bar] [data-accept]').evaluate(el => el.getBoundingClientRect().bottom);
    await page.evaluate(() => {
      const state = window as unknown as { pasteBottoms: number[]; pasteStop: boolean };
      state.pasteBottoms = [];
      state.pasteStop = false;
      const frame = () => {
        state.pasteBottoms.push(document.querySelector('[data-artifact-bar] [data-accept]')!.getBoundingClientRect().bottom);
        if (!state.pasteStop) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.keyboard.press('ControlOrMeta+V');
    await expect.poll(async () => (await input.inputValue()).length).toBeGreaterThan(1000);
    await settleAnimations(page);
    const bottoms = await page.evaluate(() => {
      const state = window as unknown as { pasteBottoms: number[]; pasteStop: boolean };
      state.pasteStop = true;
      return state.pasteBottoms;
    });
    expect(bottoms.length).toBeGreaterThan(3);
    expect(Math.max(...bottoms.map(bottom => Math.abs(bottom - initial)))).toBeLessThan(3);
    if (viewport.width > 720) continue;
    // Skip right after the file closes: the card leaves on screen, not hidden as under a file.
    const seen = await page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>('[data-ticket-artifact-close]')!.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
      document.querySelector<HTMLButtonElement>('[data-review-phone-line] [data-skip]')!.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return getComputedStyle(document.querySelector('[data-deck-item][data-deck-leaving]')!).visibility;
    });
    expect(seen).toBe('visible');
  }

  // The last card of the pass, with a file that opens on a phone's width and closes on a wide one.
  await cardWithFile('Last card');
  const context = await newContext({ viewport: { width: 390, height: 844 } });
  const page = await openReviewPass(context, railServer, '[data-review-ticket-card]');
  const file = page.locator('[data-review-artifact]');
  const open = async () => {
    await expect(page.locator('[data-page-swipe]')).toHaveCount(0);
    await reviewFront(page).locator('a[href*="proof.md"]').first().click();
    await expect(file.locator('[data-send-back]')).toBeVisible();
    await expect(page.locator('[data-artifact-waiting]')).toHaveCount(0);
    await settleAnimations(page);
  };
  await open();
  await page.setViewportSize({ width: 1280, height: 800 });
  await file.locator('[data-ticket-artifact-close]').click();
  await expect(file).toHaveCount(0);
  await open();
  await page.evaluate(() => {
    const state = window as unknown as { __lastCard: { overFile: boolean; oldCardSeen: boolean } };
    state.__lastCard = { overFile: false, oldCardSeen: false };
    const frame = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      if (document.querySelector('[data-review-empty]') && document.querySelector('[data-review-artifact][data-deck-leaving]')) state.__lastCard.overFile = true;
      if (leaving ? getComputedStyle(leaving).visibility !== 'hidden' : !document.querySelector('[data-review-artifact], [data-review-empty]')) state.__lastCard.oldCardSeen = true;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await file.locator('[data-review-revision-input]').fill('Shorter, please.');
  await file.locator('[data-send-back]').click();
  await expect(reviewFront(page).locator('[data-review-empty]')).toBeVisible();
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  const last = await page.evaluate(() => (window as unknown as { __lastCard: object }).__lastCard);
  // The final page comes in over the open file, and the card behind the file does not show again.
  expect(last).toEqual({ overFile: true, oldCardSeen: false });
});
