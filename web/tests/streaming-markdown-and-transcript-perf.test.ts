// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { linkLabels, markdownLinks } from '../src/lib/markdownLinks';
import { isWorkingNote } from '../src/lib/conversation/view/presentation';
import { createManagedMarkdownSurface, presentsAgentText } from '../src/lib/managedMarkdown';
import type { ConversationViewItem, ConversationViewRow } from '../src/lib/conversation/view/contracts';

describe('streaming markdown, linkLabels, large document layout, and transcript lookups', () => {
  it('activates incremental repaintStreaming for data-conversation-row="streaming"', () => {
    const thread = document.createElement('div');
    thread.className = 'chat-thread';
    const row = document.createElement('div');
    row.setAttribute('data-conversation-row', 'streaming');
    const host = document.createElement('div');
    row.appendChild(host);
    thread.appendChild(row);
    document.body.appendChild(thread);

    expect(presentsAgentText(host)).toBe(true);

    const surface = createManagedMarkdownSurface(host, { mode: 'read-only' });
    const origReplace = host.replaceChildren.bind(host);
    let replaceCount = 0;
    host.replaceChildren = (...nodes: (string | Node)[]) => {
      replaceCount += 1;
      return origReplace(...nodes);
    };

    let source = '';
    for (let i = 0; i < 15; i++) {
      source += `Paragraph ${i} with steady streaming words.\n\n`;
      surface.update({ source, emptyText: '', depth: 0, visited: [] });
    }
    const firstParagraph = host.querySelector('p');
    source += 'Final appended paragraph.';
    surface.update({ source, emptyText: '', depth: 0, visited: [] });

    // Initial paint + first block boundary establishment replace the root; all later chunks update incrementally.
    expect(replaceCount).toBeLessThanOrEqual(2);
    expect(host.querySelector('p')).toBe(firstParagraph);
    expect(host.textContent).toContain('Final appended paragraph.');

    surface.destroy();
    thread.remove();
  });

  it('preserves exact markdownLinks and linkLabels semantics across plain brackets, links, and autolinks', () => {
    const plain = '[10WH] Investigate items[0] and [WIP]';
    expect(markdownLinks(plain)).toEqual([{ text: plain }]);
    expect(linkLabels(plain)).toBe(plain);

    const inline = 'See [managedMarkdown.ts](/files/managedMarkdown.ts) and [PR](https://example.com/1)';
    expect(linkLabels(inline)).toBe('See managedMarkdown.ts and PR');
    expect(markdownLinks(inline)).toEqual([
      { text: 'See ' },
      { text: 'managedMarkdown.ts', href: '/files/managedMarkdown.ts', title: undefined },
      { text: ' and ' },
      { text: 'PR', href: 'https://example.com/1', title: undefined },
    ]);
    // Cache hit returns equal data without sharing a mutable array.
    const a = markdownLinks(inline);
    const b = markdownLinks(inline);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);

    const refLink = 'Check [the docs][1]\n\n[1]: https://example.com/docs';
    expect(linkLabels(refLink)).toBe('Check the docs\n\n');

    const withAutolink = '[tag] see https://example.com/page';
    expect(markdownLinks(withAutolink)).toEqual([
      { text: '[tag] see ' },
      { text: 'https://example.com/page', href: 'https://example.com/page', title: undefined },
    ]);
    expect(linkLabels(withAutolink)).toBe(withAutolink);
  });

  it('matches isWorkingNote identically with O(1) itemsByKey map lookup', () => {
    const items: ConversationViewItem[] = [
      {
        kind: 'turn',
        key: 't1',
        order: { sequence: 1, subindex: 0 },
        settled: true,
        stopped: false,
        ending: 'completed',
        latest_message_key: 'm2',
        duration_seconds: 5,
        started_at_unix_milliseconds: 1000,
      } as unknown as ConversationViewItem,
      {
        kind: 'row',
        key: 'm1',
        row_kind: 'agent_message',
        turn_key: 't1',
        order: { sequence: 2, subindex: 0 },
      } as unknown as ConversationViewRow,
      {
        kind: 'row',
        key: 'm2',
        row_kind: 'agent_message',
        turn_key: 't1',
        order: { sequence: 3, subindex: 0 },
      } as unknown as ConversationViewRow,
      {
        kind: 'row',
        key: 'm3',
        row_kind: 'agent_message',
        turn_key: 'missing',
        order: { sequence: 4, subindex: 0 },
      } as unknown as ConversationViewRow,
    ];
    const reader = { lens: 'full' as const, pages: [{ items }] };
    const everyItem = new Map(items.map((item) => [item.key, item]));

    for (const item of items) {
      if (item.kind !== 'row') continue;
      expect(isWorkingNote(reader, item, everyItem)).toBe(isWorkingNote(reader, item));
    }
    expect(isWorkingNote(reader, items[1] as ConversationViewRow, everyItem)).toBe(true);
    expect(isWorkingNote(reader, items[2] as ConversationViewRow, everyItem)).toBe(false);
    expect(isWorkingNote(reader, items[3] as ConversationViewRow, everyItem)).toBe(true);
  });
});
