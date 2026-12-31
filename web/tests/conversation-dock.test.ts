// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ConversationTranscript from '../src/components/conversation/ConversationTranscript.svelte';
import { rowForBody } from '../src/lib/conversation/view/presentation';
import { dockPreviewText, latestUnreadReply } from '../src/lib/conversation/dockPresentation';
import type { TranscriptRow } from '../src/lib/conversation/transcript';
import { createComposerTextareaMeasurement } from '../src/components/conversation/composer/textareaMeasurement';
import { conversationDock, dockEdgeOpacity, DOCK_EDGE_FADE_SHARE, DOCK_TRANSITION_END } from '../src/lib/conversation/layout/dock';

describe('dock unread reply', () => {
  it('separates Markdown blocks and preserves link text without markup', () => {
    expect(dockPreviewText('\n# First **answer**\n\nA [document](/files/report.html).\n\n- One\n- Two\n\n```js\nconst x = 1\n```'))
      .toBe('First answer\nA document.\nOne\nTwo\nconst x = 1');
    expect(dockPreviewText('  ')).toBeNull();
  });
  it('uses only the newest unread owner reply despite later activity and attachment-only replies', () => {
    const base = { createdAt: 0, key: 'reply', sequence: 4 };
    const reply: TranscriptRow = { ...base, kind: 'agent_message', toOwner: true, content: [{ piece: 'text', text: 'Owner answer' }] };
    const rows: TranscriptRow[] = [reply, { ...base, key: 'later', sequence: 5, kind: 'turn_stopped' }];
    expect(latestUnreadReply(rows, 3)).toBe('Owner answer');
    expect(latestUnreadReply(rows, 4)).toBeNull();
    expect(latestUnreadReply([...rows, { ...reply, sequence: 6, content: [] }], 3)).toBe('');
    expect(dockPreviewText(latestUnreadReply([...rows, { ...reply, sequence: 6, content: [] }], 3))).toBeNull();
  });
});

describe('the dock edge', () => {
  it('fades out at the start of opening and in over the end of the return', () => {
    const half = DOCK_EDGE_FADE_SHARE / 2;
    expect(dockEdgeOpacity(1, 0, 0)).toBe(1);
    expect(dockEdgeOpacity(1, 0, half)).toBeCloseTo(0.5);
    expect(dockEdgeOpacity(1, 0, DOCK_EDGE_FADE_SHARE)).toBe(0);
    expect(dockEdgeOpacity(1, 0, 1)).toBe(0);
    const start = 1 - DOCK_EDGE_FADE_SHARE;
    expect(dockEdgeOpacity(0, 1, start)).toBe(0);
    expect(dockEdgeOpacity(0, 1, start + half)).toBeCloseTo(0.5);
    expect(dockEdgeOpacity(0, 1, 1)).toBe(1);
  });
});

it('ends its move when a file opens over a conversation that is still opening', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 100));
  document.body.innerHTML = '<main><div class="conversation-layer"><div data-conversation-pane data-conversation-state="rest"></div></div></main>';
  const host = document.querySelector('main')!, pane = document.querySelector<HTMLElement>('[data-conversation-pane]')!;
  const ended = vi.fn();
  host.addEventListener(DOCK_TRANSITION_END, ended);
  const dock = conversationDock(host);
  await vi.waitFor(() => expect(host.dataset.conversationDockState).toBe('rest'));
  pane.dataset.conversationState = 'opened';
  await vi.waitFor(() => expect(host.hasAttribute('data-conversation-dock-transition')).toBe(true));
  // The file's fade puts the conversation away at once, without a move.
  document.documentElement.setAttribute('data-artifact-viewer-swap', '');
  pane.dataset.conversationState = 'rest';
  await vi.waitFor(() => expect(host.dataset.conversationDockState).toBe('rest'));
  expect(host.hasAttribute('data-conversation-dock-transition')).toBe(false);
  expect(ended).toHaveBeenCalledTimes(1);
  dock.destroy();
  document.documentElement.removeAttribute('data-artifact-viewer-swap');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens and closes a file-only answer, drawn as the existing file card with the conversation file address", () => {
  const row = rowForBody(
    { key: "answer", source_sequence: 4, created_at: 4 },
    {
      kind: "user_input",
      request_id: "request",
      state: "answered",
      dead_reason: null,
      failure_detail: null,
      answer_fate: "applied",
      questions: [
        {
          question_id: "proof",
          header: "Proof",
          question: "Show the evidence",
          options: [],
          multi_select: false,
          allow_other: true,
        },
      ],
      answers: [
        {
          question_id: "proof",
          answers: [],
          attachments: [
            {
              piece: "file",
              stored_file_id: "f_answer",
              file_name: "evidence.txt",
              media_type: "text/plain",
              byte_count: 13,
            },
          ],
        },
      ],
    },
  );
  const thread = mount(ConversationTranscript, {
    target: document.body,
    props: { lens: "focus", conversationId: "question-conversation", projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }] },
  });
  const line = document.querySelector<HTMLButtonElement>('[data-conversation-row="user_input"] > button')!;
  const press = () => { line.click(); flushSync(); return line.getAttribute("aria-expanded"); };
  expect(document.body.innerHTML).not.toContain("evidence.txt");
  expect(press()).toBe("true");
  const answers = document.querySelector("[data-conversation-user-input-answers]")!;
  expect(answers.innerHTML).toContain("evidence.txt");
  expect(answers.innerHTML).toContain("/conversations/question-conversation/files/f_answer");
  expect(press()).toBe("false");
  expect(answers.closest("[inert]")).not.toBeNull();
  void unmount(thread);
});

it('lays out the measure of the message field once for each key', async () => {
  const field = document.createElement('textarea');
  field.style.cssText = 'line-height: 20px; padding: 0; border-width: 0; box-sizing: border-box; width: 200px';
  document.body.append(field);
  const measurement = createComposerTextareaMeasurement(field);
  const layouts = vi.spyOn(field.nextElementSibling as HTMLTextAreaElement, 'scrollHeight', 'get').mockReturnValue(40);
  // One key asks before the text is written, and again after it.
  const press = (text: string) => { const before = measurement.measure(getComputedStyle(field), text); field.value = text; return [before, measurement.measure(getComputedStyle(field))]; };
  const [before, after] = press('two lines');
  expect(before).toEqual({ height: 40, overflowY: 'hidden', growth: 20 });
  expect(after).toEqual(before);
  expect(layouts).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  press('two lines');
  expect(layouts).toHaveBeenCalledTimes(2);
  measurement.dispose();
  field.remove();
});
