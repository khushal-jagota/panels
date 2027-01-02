// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationDock } from '../src/lib/conversation/layout/dock';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('conversation dock ignores inner thread scroll and message DOM mutations', () => {
  it('does not re-measure the dock when .chat-thread scrolls or receives new message nodes', async () => {
    const host = document.createElement('div');
    const layer = document.createElement('div');
    layer.className = 'conversation-layer';
    const pane = document.createElement('div');
    pane.setAttribute('data-conversation-pane', '');
    pane.dataset.conversationState = 'opened';
    const thread = document.createElement('div');
    thread.className = 'chat-thread';
    const content = document.createElement('div');
    content.setAttribute('data-conversation-content', '');
    thread.appendChild(content);
    pane.appendChild(thread);
    layer.appendChild(pane);
    host.appendChild(layer);
    document.body.appendChild(host);

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const dock = conversationDock(host);
    // Flush initial scheduled measure.
    while (rafCallbacks.length) rafCallbacks.shift()!(performance.now());

    // Scrolling inside .chat-thread must not schedule a dock re-measure.
    for (let i = 0; i < 20; i += 1) {
      thread.dispatchEvent(new Event('scroll', { bubbles: false }));
    }
    expect(rafCallbacks).toHaveLength(0);

    // Appending message nodes inside .chat-thread / [data-conversation-content] must not schedule a dock re-measure.
    for (let i = 0; i < 20; i += 1) {
      const row = document.createElement('div');
      row.textContent = `msg-${i}`;
      content.appendChild(row);
    }
    await Promise.resolve();
    expect(rafCallbacks).toHaveLength(0);

    // Structural change outside .chat-thread (e.g. host scroll) still schedules a measure.
    host.dispatchEvent(new Event('scroll', { bubbles: false }));
    expect(rafCallbacks).toHaveLength(1);

    dock.destroy();
  });
});
