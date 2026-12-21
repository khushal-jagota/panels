/**
 * The shared ACP driver through the real conversation core and its SQLite store, across a restart.
 *
 * Risk: a zero-length marker opens a turn that the store persists as an unresolved run, so the next
 * prompt stalls in the queue and a restart recovers finished work. The unit peer in child.test.ts
 * sends two updates and then calls the driver directly; it reaches neither the persisted state nor
 * the queue. This fixture wires the real driver into the core over in-memory streams, drives a real
 * session/prompt, reads the persisted lifecycle facts that restart recovery consumes, exercises the
 * queue, and restarts the store to run the real recovery coordinator.
 *
 * Isolation: AcpLauncher.start is replaced, so no agent process is spawned. The ACP wire is a pair
 * of in-memory streams, so no socket is opened and nothing external is reached. The store is a
 * disposable SQLite database in a temporary directory that the fixture removes after each test.
 *
 * Capture: a crash captures the runs that read_unresolved_turns reports at the interruption. This
 * test takes that snapshot from the real driver's persisted runs, then, as
 * tests/deploy_interruptions.test.ts does, reconciles it into the restarted store so the real
 * coordinator can act. A completed reply with both markers captures nothing, so the restart sends
 * no recovery prompt; real unsolicited content captures one run, so the restart sends one.
 */
import { afterEach, expect, test, vi } from 'vitest';
import type { AnyMessage } from '@agentclientprotocol/sdk/unstable';
import { setup } from '../../tests/conversation_core_fixture.ts';
import { AcpClient, AcpLauncher } from './client.ts';
import type { AcpHandlers } from './client.ts';
import { create_acp_child_factory } from './child.ts';
import type { AcpFlavor } from './flavor.ts';
import { registry_of_factories, for_every_built_in_backend } from '../testing/registry.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../lifecycle/configuration.ts';
import { read_unresolved_turns } from '../../conversation/deploy_interruptions/capture.ts';
import { recover_conversations } from '../../conversation/deploy_interruptions/coordinator.ts';
import { reconcile, select_recoveries } from '../../conversation/deploy_interruptions/data.ts';
import { deployment_participants } from '../../conversation/deploy_interruptions/participants.ts';
import type { CapturedTurn } from '../../conversation/deploy_interruptions/contracts.ts';

const SESSION = 'recovery-session';
const MODEL = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'model',
  options: [{ value: 'model', name: 'model' }],
};
interface Peer {
  prompt_writes(): number;
  update(update: Record<string, unknown>): void;
  reply(outcome: { result: unknown }): void;
}
/** Each process start gets one in-memory ACP peer. `current` is the peer the launcher hands out. */
let current: Peer | null = null;
const peers: Peer[] = [];
/** session/prompt writes across every peer, so a count survives a restart that makes a new peer. */
const total_prompt_writes = () => peers.reduce((n, peer) => n + peer.prompt_writes(), 0);
function install_launcher() {
  vi.spyOn(AcpLauncher.prototype, 'start').mockImplementation(async (_spawn, _start, handlers) => {
    const peer = make_peer(handlers!);
    current = peer.facade;
    peers.push(peer.facade);
    return peer.client;
  });
  vi.spyOn(AcpLauncher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(AcpLauncher.prototype, 'standard_error_tail').mockReturnValue(null);
}
function make_peer(handlers: AcpHandlers) {
  let input!: ReadableStreamDefaultController<AnyMessage>;
  const writes: AnyMessage[] = [];
  const answer = (method: string): { result: unknown } | null =>
    method === 'session/prompt'
      ? null
      : {
          result:
            method === 'initialize'
              ? { protocolVersion: 1 }
              : method === 'session/new'
                ? { sessionId: SESSION, configOptions: [MODEL] }
                : { configOptions: [MODEL] },
        };
  const client = new AcpClient(
    {
      readable: new ReadableStream<AnyMessage>({
        start(controller) {
          input = controller;
        },
      }),
      writable: new WritableStream<AnyMessage>({
        write(message) {
          writes.push(message);
          if (!('method' in message) || !('id' in message)) return;
          const reply = answer(message.method);
          if (reply !== null)
            queueMicrotask(() => input.enqueue({ jsonrpc: '2.0', id: message.id, ...reply }));
        },
      }),
    },
    handlers,
  );
  const facade: Peer = {
    prompt_writes: () =>
      writes.filter((m) => 'method' in m && m.method === 'session/prompt').length,
    update(update) {
      input.enqueue({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: SESSION, update },
      });
    },
    reply(outcome) {
      const request = writes.filter((m) => 'method' in m && m.method === 'session/prompt').at(-1);
      if (!request || !('id' in request)) throw new Error('no session/prompt request');
      input.enqueue({ jsonrpc: '2.0', id: request.id, ...outcome });
    },
  };
  return { client, facade };
}

afterEach(() => {
  current = null;
  peers.length = 0;
  vi.restoreAllMocks();
});

const flavor: AcpFlavor = {
  label: 'Scripted',
  use_agent_defaults: true,
  launch: () => ({ argv: ['scripted'], environment_overrides: [] }),
};
function acp_backend() {
  const child_processes = new ChildProcesses();
  const factory = create_acp_child_factory(flavor, {
    child_processes,
    worker_supervision: uncontained_worker_supervision(new OneShotChildren(child_processes)),
  });
  return registry_of_factories(for_every_built_in_backend(() => factory));
}
function boot() {
  install_launcher();
  return setup({ core: { backend_registry: acp_backend() } });
}
const NOW = 1783166400;
const ended_turns = (f: ReturnType<typeof setup>) =>
  f.store.read_events_after('core', 0).filter((event) => event.kind === 'turn_ended').length;
const unresolved = (f: ReturnType<typeof setup>) =>
  f.database.read((sql) => read_unresolved_turns(sql, { conversation_ids: ['core'] }));
async function complete_prompt(
  f: ReturnType<typeof setup>,
  text: string,
  id: string,
  turns: number,
) {
  const sent = f.send(text, id);
  await vi.waitFor(() => expect(current?.prompt_writes()).toBeGreaterThanOrEqual(turns));
  current!.reply({ result: { stopReason: 'end_turn' } });
  await sent;
  await vi.waitFor(() => expect(ended_turns(f)).toBe(turns));
}
/**
 * Restart the store on the same database, capture the runs the driver left unresolved, and run the
 * real recovery coordinator. Return how many prompt writes recovery produced.
 */
async function restart_and_recover(f: ReturnType<typeof setup>): Promise<number> {
  const captured = unresolved(f) as CapturedTurn[];
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  const restarted = setup({
    restart_of: f.database,
    record: deployment_participants(f.database_path),
    core: { backend_registry: acp_backend() },
  });
  restarted.database.write((tx) =>
    reconcile(
      tx,
      captured.length
        ? [
            {
              version: 1,
              deployment_id: 'restart',
              capture_id: 'restart',
              captured_at: NOW,
              state: 'captured',
              detail: null,
              turns: captured,
            },
          ]
        : [],
      NOW,
    ),
  );
  expect(restarted.database.read(select_recoveries).has('core')).toBe(captured.length > 0);
  const before = total_prompt_writes();
  try {
    await recover_conversations(restarted.core, restarted.database, { startup: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return total_prompt_writes() - before;
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
}

test('a completed reply with both markers leaves nothing to recover, and the next prompt goes once', async () => {
  const f = boot();
  await f.start();
  await complete_prompt(f, 'remember orange', 'first', 1);
  // The two memory-extraction markers of Qwen Code 0.30.0, after the completed reply.
  current!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
  current!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The markers opened no turn, so the store holds no unresolved run for a restart to capture.
  expect(unresolved(f)).toEqual([]);
  expect(ended_turns(f)).toBe(1);
  // The queue moves at once: the follow-up reaches the agent without waiting.
  const prompts_before = total_prompt_writes();
  await complete_prompt(f, 'next question', 'second', 2);
  expect(total_prompt_writes() - prompts_before).toBe(1);
  // A restart captures the markers' nothing, so the recovery coordinator sends no prompt.
  expect(await restart_and_recover(f)).toBe(0);
});

test('a genuine interrupted turn is captured and recovered with one prompt after a restart', async () => {
  const f = boot();
  await f.start();
  await complete_prompt(f, 'do the work', 'first', 1);
  // Unlike a marker, real content opens an agent turn. It stays open, so a restart captures it.
  current!.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'still working' },
  });
  await vi.waitFor(() => expect(unresolved(f)).toHaveLength(1));
  expect(unresolved(f)[0]).toMatchObject({ turn_number: 2, original_status: 'running' });
  // The restart captures that run, so the recovery coordinator sends exactly one prompt.
  expect(await restart_and_recover(f)).toBe(1);
});
