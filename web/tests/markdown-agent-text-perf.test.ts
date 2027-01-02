// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lineBreaksKept } from '../src/lib/markdown/agentText';
import { parseMarkdown } from '../src/lib/markdownPipeline';
import { createManagedMarkdownSurface } from '../src/lib/managedMarkdown';
import type { MarkdownParseReply, MarkdownParseRequest } from '../src/lib/markdown/contracts';

type WorkerRequest = MarkdownParseRequest & { agentText?: boolean; streaming?: boolean };

class StreamingFakeWorker {
  static instances: StreamingFakeWorker[] = [];
  onmessage: ((event: MessageEvent<MarkdownParseReply>) => void) | null = null;
  onerror: (() => void) | null = null;
  calls: WorkerRequest[] = [];
  terminated = false;
  constructor() { StreamingFakeWorker.instances.push(this); }
  postMessage(request: WorkerRequest) { this.calls.push(request); }
  terminate() { this.terminated = true; }
  completeLatest() {
    const req = this.calls[this.calls.length - 1];
    // Keep the stand-in worker fast: this test verifies job ordering, coalescing, and paints.
    const tail = req.source.slice(-24).trim() || 'frame';
    const doc = parseMarkdown(tail);
    this.onmessage?.({ data: { id: req.id, document: doc } } as MessageEvent<MarkdownParseReply>);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  StreamingFakeWorker.instances = [];
  document.body.innerHTML = '';
});

describe('agentText O(N) rewrites and frozen markdown pipeline', () => {
  it('preserves exact lineBreaksKept semantics across quotes, lists, sentence endings, and hard breaks', () => {
    const sample = [
      'First sentence.\nSecond line without end\nThird line  \nHard backslash\\\nFourth line.',
      '',
      '> Quoted sentence!\n> Next quoted line\n> Continuation.',
      '',
      '1. List item one?\n   Second line of item.',
      '',
      'Smart quote "Done."\nAfter smart quote.'
    ].join('\n');
    const out = lineBreaksKept(sample);
    expect(out).toContain('First sentence.\n\nSecond line without end\\\nThird line  \nHard backslash\\\nFourth line.');
    expect(out).toContain('> Quoted sentence!\n>\n> Next quoted line\\\n> Continuation.');
    expect(out).toContain('1. List item one?\n   \n   Second line of item.');
    expect(out).toContain('Smart quote "Done."\n\nAfter smart quote.');
  });

  it('keeps parseMarkdown isolated across sequential calls with frozen processor', () => {
    const first = parseMarkdown('[a](/one) and `t_abc12345`');
    const second = parseMarkdown('Plain paragraph only.');
    expect(JSON.stringify(first)).toContain('dataMarkdownSourceToken');
    expect(JSON.stringify(second)).not.toContain('dataMarkdownSourceToken');
  });
});

describe('very long streaming answers (>64 KB) update continuously without worker starvation', () => {
  it('coalesces rapid streaming deltas while a worker parse is in flight and paints every completed frame', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', StreamingFakeWorker);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));

    const thread = document.createElement('div');
    thread.className = 'chat-thread';
    const wrapper = document.createElement('div');
    wrapper.className = 'chat-a c2-streaming';
    const host = document.createElement('div');
    wrapper.appendChild(host);
    thread.appendChild(wrapper);
    document.body.appendChild(thread);

    let paintCount = 0;
    const surface = createManagedMarkdownSurface(host, {
      mode: 'read-only',
      onRendered: () => { paintCount += 1; }
    });

    const base = 'a'.repeat(66_000) + '\n\n';
    expect(base.length).toBeGreaterThan(65_536);

    // First delta starts worker job 1.
    surface.update({ source: base + 'delta-0', emptyText: '', depth: 0, visited: [] });
    expect(StreamingFakeWorker.instances).toHaveLength(1);
    const worker = StreamingFakeWorker.instances[0];
    expect(worker.calls).toHaveLength(1);
    expect(worker.calls[0]).toMatchObject({ agentText: true, streaming: true });

    // Rapid deltas 1..5 arrive while job 1 is still running: worker must NOT be terminated/aborted.
    for (let i = 1; i <= 5; i += 1) {
      surface.update({ source: base + `delta-${i}`, emptyText: '', depth: 0, visited: [] });
    }
    expect(worker.terminated).toBe(false);
    expect(StreamingFakeWorker.instances).toHaveLength(1);
    expect(worker.calls).toHaveLength(1);

    // Job 1 completes -> screen paints delta-0 AND immediately dispatches coalesced delta-5.
    worker.completeLatest();
    await vi.runAllTimersAsync();
    expect(paintCount).toBe(1);
    expect(host.querySelector('.markdown-block')).not.toBeNull();
    expect(worker.calls).toHaveLength(2);
    expect(worker.calls[1].source.endsWith('delta-5')).toBe(true);

    // Rapid deltas 6..10 arrive while job 2 is in flight.
    for (let i = 6; i <= 10; i += 1) {
      surface.update({ source: base + `delta-${i}`, emptyText: '', depth: 0, visited: [] });
    }
    expect(worker.terminated).toBe(false);
    expect(worker.calls).toHaveLength(2);

    // Job 2 completes -> screen paints delta-5 AND dispatches coalesced delta-10.
    worker.completeLatest();
    await vi.runAllTimersAsync();
    expect(paintCount).toBe(2);
    expect(host.querySelector('.markdown-block')).not.toBeNull();
    expect(worker.calls).toHaveLength(3);
    expect(worker.calls[2].source.endsWith('delta-10')).toBe(true);

    // Streaming ends before job 3 completes -> non-streaming final update takes over immediately.
    wrapper.classList.remove('c2-streaming');
    surface.update({ source: base + 'delta-final', emptyText: '', depth: 0, visited: [] });
    expect(StreamingFakeWorker.instances).toHaveLength(2);
    const finalWorker = StreamingFakeWorker.instances[1];
    expect(finalWorker.calls[0]).toMatchObject({ agentText: true, streaming: false });
    finalWorker.completeLatest();
    await vi.runAllTimersAsync();
    expect(paintCount).toBe(3);
    expect(host.querySelector('.markdown-block')).not.toBeNull();

    surface.destroy();
  });
});
