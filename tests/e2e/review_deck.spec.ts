/**
 * Prove the review page's deck move keeps the leaving card exactly where it was.
 *
 * The first version of this design copied the card, lost its padding and height, and made
 * every move jump up before it slid across. Layout does not exist outside a real browser,
 * so only a real browser can show that the leaving card keeps its position and size and
 * that nothing moves vertically. The test reads the page on every frame of a move.
 */
import type { Page } from '@playwright/test';
import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openReviewPass,
  proposeAsWorker,
  reviewFront,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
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
    /** Call `read` when a move of the leaving `node` has run to its end. */
    readAtMoveEnd: (node: Element, read: () => void) => void;
  }
}

interface Frame {
  leaving: { left: number; top: number; width: number; height: number; opacity: number; titleTop: number; titleLeft: number } | null;
  arriving: { left: number; top: number; opacity: number } | null;
}

/**
 * Give the page `readAtMoveEnd`. The page can be busy while a card ends its move, and then no frame
 * shows the end. So the move itself says when it has ended, and the card is read there. A move that
 * is cancelled and not replaced never ends, and gives no such reading. The last reading is the end.
 */
async function addMoveEndReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.readAtMoveEnd = (node, read) => {
      const follow = async () => {
        let last: Animation | undefined;
        // A turned move is a second animation, and the first can end before it. Follow every one.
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
  // All three cards are tall, so the first can scroll in any queue order.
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

  // The page enters with a short slide. Where a card stands is only fixed once that has ended.
  await page.evaluate(async () => {
    await document.fonts.ready;
    const running = document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  // Where a card stands when it is at the top of the scroll area.
  const resting = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top };
  });
  // Scroll the first card, so that going back to the top is a move the test can see.
  await scroller.evaluate((node) => node.scrollTo(0, 200));
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(100);
  const before = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const title = node.querySelector('.review-ticket-title')!.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height, titleTop: title.top, titleLeft: title.left };
  });

  await addMoveEndReader(page);
  // Record every frame of the move, starting before the key is pressed, until the test stops it.
  await page.evaluate(() => {
    const frames: Frame[] = [];
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckFrames = frames;
    state.__deckStop = false;
    const read = (node: Element) => {
      const box = node.getBoundingClientRect();
      // The card's own title: its place inside the leaving item must not change either.
      const title = node.querySelector('.review-ticket-title')?.getBoundingClientRect();
      return {
        left: box.left, top: box.top, width: box.width, height: box.height,
        // A hidden item can still have full opacity and a bounding box.
        opacity: title?.height && getComputedStyle(node).visibility === 'visible' ? Number(getComputedStyle(node).opacity) : 0,
        titleTop: title?.top ?? 0, titleLeft: title?.left ?? 0,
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
  await page.keyboard.press('s');
  await expect(title).toHaveText(next.title);
  await expect(first.locator('[data-accept]')).toBeVisible();
  // The move has ended once the leaving card is gone and the arrival has finished.
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const recorded = await page.evaluate(() => {
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckStop = true;
    return state.__deckFrames;
  });
  // The move starts at the first frame that has a card leaving. Frames before the key press are not part of it.
  const frames = recorded.slice(Math.max(0, recorded.findIndex((frame) => frame.leaving)));

  const leaving = frames.filter((frame) => frame.leaving).map((frame) => frame.leaving!);
  const away = before.left - UNDER * before.width;
  expect(leaving.some((frame) => frame.left < before.left - 2 && frame.left > away + 2), 'the card is seen on its way').toBe(true);
  for (const frame of leaving) {
    // Same size and same height from the screen's top: nothing moves vertically.
    expect(frame.width).toBeCloseTo(before.width, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.top).toBeCloseTo(before.top, 1);
    // The title inside it stands at the same height, and moves with the card across.
    expect(frame.titleTop).toBeCloseTo(before.titleTop, 1);
    expect(frame.titleLeft - frame.left).toBeCloseTo(before.titleLeft - before.left, 1);
    // It only slides left, at full strength, and slower than the page that covers it.
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(away - 0.01);
    expect(frame.opacity).toBe(1);
  }
  // Its first drawn frame is where it stood, before any slide has taken it away.
  expect(Math.abs(leaving[0].left - before.left)).toBeLessThan(4);
  expect(leaving.at(-1)!.left).toBeCloseTo(away, 0);

  const arriving = frames.filter((frame) => frame.arriving).map((frame) => frame.arriving!);
  for (const frame of arriving) {
    // The next card starts at the top of the scroll area and never moves vertically.
    expect(frame.top).toBeCloseTo(resting.top, 1);
    // It comes from the right edge of the page.
    expect(frame.left).toBeGreaterThanOrEqual(resting.left - 0.01);
    expect(frame.left).toBeLessThanOrEqual(resting.left + before.width + 0.01);
  }
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
  // The screen is never blank: something is drawn in every frame of the move.
  for (const frame of frames)
    expect(Math.max(frame.leaving?.opacity ?? 0, frame.arriving?.opacity ?? 0)).toBeGreaterThan(0);
  // Nothing is left behind when the move ends.
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);

  expect(nextReads, 'Skip reuses the prepared proposal').toBe(1);

  // The next body cannot arrive yet. Its own title must remain after the old
  // card leaves, with no way to approve the previous proposal.
  await page.keyboard.press('s');
  await expect(title).toHaveText(slow.title);
  await expect(page.locator('[data-deck-leaving]')).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(first.locator('[data-accept]')).toHaveCount(0);
  await settleAnimations(page);

  // For a person who prefers reduced motion every change is a fade, and nothing travels.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const seen = { leaving: [] as number[], arriving: [] as number[], stop: false };
    (window as unknown as { __reducedLefts: typeof seen }).__reducedLefts = seen;
    const tick = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      const arriving = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      if (leaving) seen.leaving.push(Math.round(leaving.getBoundingClientRect().left * 10) / 10);
      // The sampler starts before the keypress. Track the final scene's arrival only.
      if (arriving?.querySelector('[data-review-empty]')) seen.arriving.push(Math.round(arriving.getBoundingClientRect().left * 10) / 10);
      if (!seen.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // Remove a pending card. The final screen must arrive before that read resolves.
  try {
    await page.keyboard.press('s');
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
  // The part of a mixed Ticket that is decided leaves left, in the place it stood. The card
  // below it only moves when the gap closes. Only a real browser lays this out.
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
      // Arrival and viewport layout must finish before this test measures a removal.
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
  // The gap closes after the part has gone. Read the keys line once that has finished.
  await settleAnimations(page);
  const frames = (await page.evaluate(() => (window as unknown as { __partFrames: unknown[] }).__partFrames)) as Array<{
    left: number; top: number; height: number; cardTop: number; cardLeft: number; opacity: number; keysTop: number;
  }>;

  expect(frames.at(-1)!.left, 'the part leaves to its end').toBeLessThan(before.left - 24);
  for (const frame of frames) {
    // The card inside the part stays at its height and only slides left, by at most 32px.
    expect(frame.cardTop).toBeCloseTo(before.cardTop, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(before.left - 32.01);
    // What follows it starts where it was and never goes below that.
    expect(frame.keysTop).toBeLessThanOrEqual(before.keysTop + 0.01);
  }
  // The gap has closed at the end: the keys line sits higher than it did.
  const after = await page.evaluate(() => document.querySelector('.review-keys')!.getBoundingClientRect().top);
  expect(after).toBeLessThan(before.keysTop);

  // Approval normally measures before the switch. A reply can switch first. Follow each
  // actual node until removal, since two cards can leave together after a quick Skip.
  for (const title of ['Harbour', 'Orchard']) {
    await addMessage(await reviewTicket(server, String(project.id), title), title.toLowerCase());
  }
  const front = reviewFront(page);
  await expect(front.locator('[data-review-count]')).toHaveText('3');
  const moves = await page.evaluateHandle(() => {
    type Sample = { at: number; left: number; leaving: boolean };
    const cards = new Map<Element, Sample[]>();
    const read = (node: Element): Sample => ({
      at: performance.now(),
      left: node.getBoundingClientRect().left,
      leaving: node.hasAttribute('data-deck-leaving'),
    });
    let asked = false;
    let skipped = false;
    // Press as a key or a click does: in its own task, between two frames.
    const skip = (node: Element, samples: Sample[]) => {
      // Sample both sides of the switch in the same task, before the next step of the move.
      samples.push(read(node));
      const observer = new MutationObserver(() => {
        observer.disconnect();
        // Let the layout settle before paint.
        queueMicrotask(() => samples.push(read(node)));
      });
      observer.observe(node, { attributeFilter: ['data-deck-leaving'] });
      skipped = true;
      document.querySelector<HTMLButtonElement>('[data-stage-top-line] [data-skip]')!.click();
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
    // A card is midway for more than 150 ms. A page that draws no frame for so long cannot show it
    // there, and then only the start and the end are checked.
    const drawn = samples.slice(1).every((sample, k) => sample.at - samples[k].at < 150);
    if (index > 0) expect(samples[0].left, action).toBeGreaterThan(rest + 16);
    if (index === 2) {
      const start = samples.findLast(frame => !frame.leaving)!;
      if (drawn) expect(start.left, 'Skip is pressed while the card still arrives').toBeGreaterThan(rest + 2);
      expect(exit[0].left, 'the card keeps its position at Skip').toBeCloseTo(start.left, 0);
    }
    if (drawn) expect(exit.some(frame => frame.left < rest - 2 && frame.left > away + 2), action).toBe(true);
    expect(exit.at(-1)!.left, action).toBeCloseTo(away, 0);
  }
});

// The artifact footer is bottom anchored. A large paste must not lift its decisions while
// the note changes rows. DOM-only tests cannot observe the browser's animated layout.
test('a pasted proposal note keeps the artifact decisions at the bottom', async ({ railServer, newContext }) => {
  const project = await api.post(railServer, '/api/projects', { name: 'Paste proof' });
  const created = await api.post(railServer, '/api/tickets', {
    title: 'Paste proof', worker_type: 'coding', brief: 'Approved task.', project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  const ticket = String(created.id);
  await decide(railServer, ticket, `approve-brief-${ticket}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' },
  });
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const folder = join(railServer.root, 'files', 'tickets', ticket, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'proof.md'), '# Paste proof');
  await proposeAsWorker(railServer, ticket, `Review [the artifact](/files/tickets/${ticket}/artifacts/proof.md).`);
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await openReviewPass(context, railServer, '[data-review-ticket-card]');
    await page.locator('a[href*="proof.md"]').first().click();
    const input = page.locator('[data-artifact-bar] [data-review-revision-input]');
    await input.waitFor();
    // The artifact layer opens with a slide. Its footer stands still only once that has ended.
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
    await page.keyboard.press('Control+V');
    await expect.poll(async () => (await input.inputValue()).length).toBeGreaterThan(1000);
    // Sample until the note's change of rows has finished.
    await settleAnimations(page);
    const bottoms = await page.evaluate(() => {
      const state = window as unknown as { pasteBottoms: number[]; pasteStop: boolean };
      state.pasteStop = true;
      return state.pasteBottoms;
    });
    expect(bottoms.length).toBeGreaterThan(3);
    expect(Math.max(...bottoms.map(bottom => Math.abs(bottom - initial)))).toBeLessThan(3);
  }
});
