/** Gap: a retained assignment can outlive its start journal and process record.
 * Prove stop-only evidence through the real journal and runner command door.
 * No provider or HTTP listener is required for this boundary.
 *
 * Gap: no test stops an agent that hangs in a call. A fake process cannot prove that the stop
 * certificate waits for the exit, so this phase starts one real process that ignores SIGTERM.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { PromptWriteFailed } from '../../../conversation/backends/contracts.ts';
import {
  ChildProcesses,
  spawn_owned_process,
  type OwnedProcess,
} from '../../../lifecycle/owned_processes.ts';
import type { ChildCommand, ChildReference } from '../../wire.generated.ts';
import { ExecutorPaths } from '../configuration.ts';
import {
  close_fixture_stores,
  fixture_cleanup_dependencies,
  native_fixture_options,
  open_fixture_stores,
  record_commands,
  unexpected_workspaces,
} from '../testing/runner_fixture.ts';
import { snapshot_cleanup } from '../cleanup_reconciliation.ts';
import { MachineRunner } from './index.ts';

vi.mock('./configuration.ts', async (original) => ({
  ...(await original<typeof import('./configuration.ts')>()),
  OPEN_CALLS_WAIT_SECONDS: 0.3,
}));

const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });

test('stop-only journal evidence releases only the exact source and uncertainty stays blocked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stopped-cleanup-'));
  const failures: Error[] = [];
  const stores = await open_fixture_stores(
    join(root, 'spool'),
    100,
    (e) => failures.push(e),
    stop_options(),
  );
  const paths = new ExecutorPaths(join(root, 'executor'));
  const cleanup = fixture_cleanup_dependencies(stores.journal);
  const processes = new ChildProcesses();
  let agent: OwnedProcess | undefined;
  let hangs = false;
  const unexpected = async (): Promise<never> => {
    throw new Error('Outside this fixture');
  };
  const runner = new MachineRunner({
    ...unexpected_workspaces,
    incarnation: 'inc',
    journal: stores.journal,
    outbox: stores.store,
    cleanup,
    now_ms: () => 100,
    live: null,
    inputs: {
      async download_inputs() {
        throw new Error('No inputs belong to cleanup');
      },
    },
    native: native_fixture_options({
      paths,
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
      snapshot_directory: root,
      on_failure: (error) => failures.push(error),
      factory: () => () => ({
        stop_outside_lock: false,
        withdraw_delivery: unexpected,
        detach: unexpected,
        steer: unexpected,
        cancel_running_turn: unexpected,
        answer_permission_ask: unexpected,
        answer_user_input: unexpected,
        async start() {
          const program =
            "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('ready')";
          agent = await spawn_owned_process([process.execPath, '-e', program], {
            child_processes: processes,
            environment: {},
            working_directory: root,
          });
          await new Promise((resolve) => agent!.child.stdout.once('data', resolve));
        },
        // The call ends only when its process is gone.
        async write_prompt() {
          hangs = true;
          await agent!.exited;
          throw new PromptWriteFailed('the agent ended');
        },
        stop: () => agent!.stop({ grace_seconds: 0.2 }),
      }),
    }),
  });
  let sequence = 0;
  const run = async (command: ChildCommand) => {
    await record_commands(stores.journal, [
      {
        command_id: command.command_id,
        command_sequence: ++sequence,
        created_at_vps_ms: 100,
        child_command: command,
      },
    ]);
    return runner.run(command, new AbortController().signal);
  };
  const source: ChildReference = {
    executor_incarnation: 'old-inc',
    child_id: 'old-child',
    conversation_id: 'old-conversation',
  };
  const recheck = (id: string, reference = source): ChildCommand => ({
    command_id: id,
    child: { executor_incarnation: 'inc', child_id: 'control', conversation_id: 'control' },
    turn: null,
    operation: 'recheck_cleanup',
    arguments: { kind: 'recheck_cleanup', source: reference, ticket_id: 't_one' },
  });
  try {
    expect((await snapshot_cleanup(paths, cleanup, { ticket_id: 't_one' })).sources).toEqual([]);
    expect(await run(recheck('before-stop'))).toMatchObject({
      disposition: 'uncertain',
      result: { complete: false },
    });
    // Stop reaches an empty native owner. The retained assignment still names its exact identity.
    expect(
      await run({
        command_id: 'stop',
        child: { ...source, executor_incarnation: 'inc' },
        turn: null,
        operation: 'stop',
        arguments: { kind: 'stop' },
      }),
    ).toMatchObject({ disposition: 'succeeded' });
    const stopped = { ...source, executor_incarnation: 'inc' };
    expect((await snapshot_cleanup(paths, cleanup, { ticket_id: 't_one' })).sources).toEqual([]);
    expect(await run(recheck('after-stop', stopped))).toMatchObject({
      disposition: 'succeeded',
      result: { complete: true },
    });
    for (const key of ['executor_incarnation', 'child_id', 'conversation_id'] as const) {
      expect(await run(recheck(`mismatch-${key}`, { ...stopped, [key]: 'other' }))).toMatchObject({
        disposition: 'uncertain',
        result: { complete: false },
      });
    }
    const unresolved: ChildCommand = {
      command_id: 'uncertain-stop',
      child: { executor_incarnation: 'inc', child_id: 'unresolved', conversation_id: 'unresolved' },
      turn: null,
      operation: 'stop',
      arguments: { kind: 'stop' },
    };
    await record_commands(stores.journal, [
      {
        command_id: unresolved.command_id,
        command_sequence: ++sequence,
        created_at_vps_ms: 100,
        child_command: unresolved,
      },
    ]);
    await stores.journal.finish(
      unresolved.command_id,
      JSON.stringify({
        command_id: unresolved.command_id,
        child_outcome: {
          command_id: unresolved.command_id,
          child: unresolved.child,
          disposition: 'uncertain',
          result: { reason: 'native cleanup unresolved' },
        },
      }),
      false,
    );
    expect(await run(recheck('after-uncertain-stop', unresolved.child))).toMatchObject({
      disposition: 'uncertain',
      result: { complete: false },
    });

    // An agent hangs in a call and ignores a polite stop. The proof of its stop, which lets a
    // restart start the next Worker, comes after its process is gone and not before.
    const child = { executor_incarnation: 'inc', child_id: 'hangs', conversation_id: 'hangs' };
    const turn = { conversation_id: 'hangs', turn_number: 1 };
    const started = await run({
      command_id: 'start',
      child,
      turn: null,
      operation: 'start',
      arguments: {
        kind: 'start',
        canonical_skill_snapshot: { required_skill_names: [], sources: [] },
        resolved_start: {
          conversation_id: 'hangs',
          backend_key: 'claude',
          model: 'sample-small',
          reasoning_effort: null,
          access: 'full',
          workspace_folder: root,
          workspace_path_policy: 'absolute',
          role_materials: { role_text: '', identity_environment_variables: [] },
        },
      },
    });
    expect(started).toMatchObject({ disposition: 'succeeded' });
    const alive = () => agent!.child.exitCode === null && agent!.child.signalCode === null;
    const call = run({
      command_id: 'call',
      child,
      turn,
      operation: 'write_prompt',
      arguments: {
        kind: 'write_prompt',
        content: [],
        sender_content: [],
        sender_label: 'owner',
        mode: 'queue',
      },
    });
    await vi.waitFor(() => expect(hangs).toBe(true));
    expect(alive()).toBe(true);
    const stopped_child = await run({
      command_id: 'stop-hanging',
      child,
      turn: null,
      operation: 'stop',
      arguments: { kind: 'stop' },
    });
    expect(alive()).toBe(false);
    expect(agent!.child.signalCode).toBe('SIGKILL');
    expect(stopped_child).toMatchObject({ disposition: 'succeeded' });
    expect(await call).not.toMatchObject({ disposition: 'succeeded' });
    expect(failures).toEqual([]);
  } finally {
    await agent?.stop({ grace_seconds: 0 });
    processes.seal();
    await processes.settled();
    await runner.stop(stop_options());
    await runner.settled();
    await close_fixture_stores(stores, stop_options());
    await rm(root, { recursive: true, force: true });
  }
});
