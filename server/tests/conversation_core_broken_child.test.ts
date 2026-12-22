/** Stop and its recovery decide when a held message can reach an agent.
 * Core unit: the real record and the shared scripted process, through the core fixture.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { current_attention } from '../conversation/publication/attention.ts';
import { setup } from './conversation_core_fixture.ts';
import { PromptDeliveryQueued } from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { VendorSessionCursorRebound } from '../conversation/backends/contracts.ts';
import { Deferred } from '../core/deferred.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

// A final report can outlive Stop. Both the drain and Send now must wait for one release.
test('Stop holds queued and immediate messages until the original report completes', async () => {
  const f = setup();
  const report = new Deferred<'published'>();
  try {
    await f.start();
    await f.send();
    const child: import('../conversation/backends/contracts.ts').BackendChild = await f.child;
    const cancel = vi
      .spyOn(child, 'cancel_running_turn')
      .mockResolvedValue({ completion: report.promise });
    await f.send('queued', 'second');
    await f.core.interrupt('core');
    expect(
      await f.core.send('core', text_message_content('immediate'), {
        sender_message_id: 'third',
        sender_label: 'Owner',
        mode: 'send_now',
      }),
    ).toBeInstanceOf(PromptDeliveryQueued);
    expect((await f.children[0].inspect()).delivered_text).toHaveLength(1);
    report.resolve('published');
    await vi.waitFor(async () =>
      expect((await f.children[0].inspect()).delivered_text).toHaveLength(2),
    );
    expect((await f.children[0].inspect()).delivered_text[1]).toMatch(/queued[\s\S]*immediate/);
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.children).toHaveLength(1);
  } finally {
    report.resolve('published');
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

// A successful load proves neither process ownership nor that an external agent stopped.
// Reopen the private record to check that losing the in-memory child cannot release work.
test.each(['match', 'missing', 'mismatch', 'empty history'])(
  'Stop recovery with %s session evidence',
  async (evidence) => {
    const f = setup();
    const instance = f.core.options.backend_registry.require_live('codex');
    Object.assign(instance.capabilities.turns, { requiresCancellationResult: true });
    const create = instance.child_factory;
    const starts: (string | null)[] = [];
    const writes = vi.fn();
    vi.spyOn(instance, 'child_factory').mockImplementation((options) => {
      const child = create(options);
      if (evidence !== 'missing')
        Object.assign(child, {
          process_session_identity:
            starts.length && evidence === 'mismatch' ? 'different workspace' : 'original workspace',
        });
      if (evidence === 'match' || evidence === 'empty history') {
        child.check_resume = async (start, cursor) => {
          expect(start.workspace_folder).toBe('/workspace');
          expect(cursor).toBe('original');
          if (evidence === 'empty history') throw new Error('Saved history is empty.');
        };
      }
      const write = child.write_prompt.bind(child);
      child.write_prompt = (...args) => {
        writes();
        return write(...args);
      };
      const start = child.start.bind(child);
      child.start = async (resolved, options) => {
        await start(resolved, options);
        starts.push(options.vendor_session_cursor);
      };
      child.cancel_running_turn = async () => 'unconfirmed' as const;
      return child;
    });
    await f.start();
    await f.send();
    const first = await f.child;
    await first.emit(new VendorSessionCursorRebound({ vendor_session_cursor: 'original' }), null);
    await first.flush_events();
    await f.send('queued', 'second');
    const retired = new Deferred<void>();
    const stop = first.stop.bind(first);
    vi.spyOn(first, 'stop').mockImplementation(async () => {
      await retired.promise;
      await stop();
    });
    try {
      expect(
        await f.core.send('core', text_message_content('immediate'), {
          sender_label: 'Owner',
          sender_message_id: 'third',
          mode: 'send_now',
        }),
      ).toBeInstanceOf(PromptDeliveryQueued);
      expect(starts).toEqual([null]);
      retired.resolve();
      await vi.waitFor(() => expect(f.children.length).toBe(2));
      await f.core.wait_until_quiescent();
      expect(starts).toEqual(evidence === 'empty history' ? [null] : [null, 'original']);
      expect(
        f.database.read((sql) => current_attention(sql, ['core']).get('core')?.last_turn_failed),
      ).toBe(evidence === 'empty history');
      if (evidence === 'empty history')
        expect(f.store.read_events_after('core', 0).at(-1)?.payload).toMatchObject({
          kind: 'turn_ended',
          ending: 'failed',
          error_summary: expect.stringContaining('Saved history is empty.'),
        });
      if (evidence === 'match') {
        expect((await f.children[1].inspect()).delivered_text).toEqual([
          expect.stringMatching(/queued[\s\S]*immediate/),
        ]);
      } else {
        expect(writes).toHaveBeenCalledOnce();
        expect(
          f.core.conversation_state('core')?.held_prompts.map((entry) => entry.sender_message_id),
        ).toEqual(['second', 'third']);
        if (evidence !== 'missing') return;
        await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
        const reopened = setup({ restart_of: f.database });
        try {
          expect(await reopened.send('later', 'fourth')).toMatchObject({ queue_position: 3 });
          await reopened.core.wait_until_quiescent();
          expect(reopened.children).toHaveLength(0);
        } finally {
          await reopened.core.shutdown({
            deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS,
          });
        }
      }
    } finally {
      retired.resolve();
      await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    }
  },
);
