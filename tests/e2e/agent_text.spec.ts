import { WAIT_MS, captureSuccess, expect, test } from './support/fixtures.ts';
import { createTicketConversation, openTicketConversation, post } from './support/conversation.ts';
import { mostRestyled, settled } from './support/styles.ts';

const MESSAGE = [
  'Made: the video Ticket. It finds the video and proves the cause.',
  'Model: Codex, high.',
  'Frames:',
  '/files/tickets/t_dr3z8y22/artifacts/frames.html',
  '![](/files/tickets/t_dr3z8y22/artifacts/kite.png)',
  '',
  'After the paywall',
  '5. The kite is off-centre.',
  '6. The placeholder.',
  'Options:',
  '1. New Ticket ([the brief](/tickets/t_k8hwjfv9)), made as t_k8hwjfv9.',
  '- Recording at normal speed.',
  '- Review after.',
  '2. Or revert the whole commit.',
  'Which?',
  '',
  'I recommend the one under the recap: [open the design](/files/tickets/t_wwv780s9/artifacts/design.html).',
  '',
  '| Line | Sign-in usable | Bird settled |',
  '|---|---|---|',
  '| His version, 2 screen widths (780 points) | about 4.2 s | about 6.5 s |',
].join('\n');

test('test_agent_text_reads_as_written_in_focus_and_full', async ({ signalServer, newContext }) => {
  const conversationId = 'e2e-agent-text';
  const ticketId = await createTicketConversation(signalServer, { conversationId, title: 'Agent text as written' });
  await post(signalServer, `/api/test/signals/${conversationId}/message`, { kind: 'ticket', id: ticketId, label: 'Proof Worker', text: MESSAGE });

  for (const lens of ['focus', 'full'] as const) {
    const context = await newContext();
    await context.addInitScript(({ id, lens }) => window.localStorage.setItem(`panels.conversation.lens.${id}`, lens), { id: conversationId, lens });
    const page = await openTicketConversation(signalServer, ticketId, context, '[data-conversation-to-owner] .markdown-block');
    const message = page.locator('[data-conversation-to-owner]').last();
    const text = message.locator('.markdown-block');

    await expect(text.first().locator(':scope > p').first()).toHaveText('Made: the video Ticket. It finds the video and proves the cause.', { timeout: WAIT_MS });
    await expect(message.locator('[data-message-card-open][href*="frames.html"]')).toHaveCount(1);
    await expect(message.locator('[data-message-part="media"]')).toHaveCount(1);

    const drawn = await message.evaluate((root) => ({
      linkSentence: [...root.querySelectorAll('p')].find((p) => p.textContent?.includes('open the design'))?.textContent?.trim(),
      lineHeight: getComputedStyle(root.querySelector('.markdown-block p')!).lineHeight,
      shortCellWraps: getComputedStyle(root.querySelector('td.cv-cell-short')!).whiteSpace !== 'nowrap',
    }));
    expect(drawn).toEqual({ linkSentence: 'I recommend the one under the recap: open the design.', lineHeight: '22px', shortCellWraps: false });

    // A new word in a message must not restyle the table cells and the actions of the messages around it.
    expect(await mostRestyled(page, () => message.evaluate((root) => {
      const row = root.querySelector('td.cv-cell-short')!.parentElement!;
      for (let i = 0; i < 100; i++) row.after(row.cloneNode(true));
      getComputedStyle(root).color;
    }))).toBeGreaterThan(300);
    expect(await mostRestyled(page, () => message.evaluate((root) => { root.querySelector('.markdown-block')!.append(document.createElement('span')); }))).toBeLessThan(100);
    await message.evaluate((root) => { const row = root.querySelector('td.cv-cell-short')!.parentElement!; while (row.nextElementSibling) row.nextElementSibling.remove(); });

    // One key lays the hidden measure of the message field out once.
    const field = page.locator('textarea.chat-ta').first();
    await field.fill('Water');
    await settled(page);
    await page.locator('[data-composer-measurement]').first().evaluate((measure) => {
      const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!;
      Object.defineProperty(measure, 'scrollHeight', { get() {
        measure.setAttribute('data-layouts', String(Number(measure.getAttribute('data-layouts')) + 1));
        return height.get!.call(measure);
      } });
    });
    await field.press('s');
    await expect(field).toHaveValue('Waters');
    await expect(page.locator('[data-composer-measurement]').first()).toHaveAttribute('data-layouts', '1');
    await field.fill('');

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await message.scrollIntoViewIfNeeded();
      await captureSuccess(page, `agent-text-${lens}-${width}.png`);
    }
  }

  // A chart has no width of its own, so alone in a message it must still get the full bubble.
  const chart = JSON.stringify({ kind: 'bar', series: [{ name: 'Panels', points: [{ label: 'Week 1', value: 4 }] }] });
  await post(signalServer, `/api/test/signals/${conversationId}/message`, { kind: 'ticket', id: ticketId, label: 'Proof Worker', text: '```panels-chart\n' + chart + '\n```' });
  const context = await newContext({ viewport: { width: 390, height: 900 } });
  const page = await openTicketConversation(signalServer, ticketId, context, '.chat-chart');
  await expect.poll(async () => (await page.locator('.chat-chart').boundingBox())?.width, { timeout: WAIT_MS }).toBeGreaterThan(200);
  await post(signalServer, `/api/test/signals/${conversationId}/finish`);
});
