/** Gap: a retained assignment can outlive its start journal and process record.
 * Prove stop-only evidence through the real journal and runner command door.
 * No provider, process, or HTTP listener is required for this boundary.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { uncontained_worker_supervision } from '../../../drivers/testing/uncontained_supervision.ts';
import * as records from '../../../worker_supervision/records.ts';
import { reconcile } from '../../../worker_supervision/index.ts';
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

const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });

test('cleanup of a killed process goes on after a restart, and stop evidence releases only its exact source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stopped-cleanup-'));
  const failures: Error[] = [];
  const stores = await open_fixture_stores(
    join(root, 'spool'),
    100,
    (e) => failures.push(e),
    stop_options(),
  );
  const paths = new ExecutorPaths(join(root, 'executor'));
  const processes = new ChildProcesses();
  const supervision = uncontained_worker_supervision(new OneShotChildren(processes));
  const cleanup = { ...fixture_cleanup_dependencies(stores.journal), runtime: supervision };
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
      factory: () => () => {
        throw new Error('No provider belongs to cleanup');
      },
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
    // An earlier machine process killed this agent, and the process still hangs.
    const leftover = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    const exited = once(leftover, 'exit');
    const { primitives } = supervision;
    const { host } = await supervision.context(supervision.clock() + 5);
    const root_process = (await primitives.snapshot(supervision.clock() + 5)).get(leftover.pid!)!;
    const folder = join(paths.run, 'worker-processes');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const record_path = join(folder, 'a'.repeat(32) + '.json');
    await records.write(record_path, {
      version: 1,
      ticket_id: 't_left',
      ...host,
      owner: { ...root_process, birth: '1' },
      root: root_process,
      processes: [root_process],
      isolated: true,
      killed: true,
      state: 'not_proven',
      conversation_id: 'left',
      source_child_id: 'left-child',
      source_incarnation: 'old-inc',
    });
    // The kill was accepted before the restart, so the Ticket is free while the process hangs.
    expect((await reconcile(folder, { runtime: supervision })).complete).toBe(true);
    await runner.refresh_worker_cleanup();
    expect(runner.cleanup_uncertainties).toEqual([]);
    const repeat = async () => {
      supervision.unfinished.set(record_path, { delay: 60, due: 0 });
      await runner.repeat_open_cleanups();
      return (await records.read(record_path)).state;
    };
    expect(await repeat()).toBe('not_proven');
    expect(leftover.exitCode).toBeNull();
    leftover.kill('SIGKILL');
    await exited;
    expect(await repeat()).toBe('complete');
    expect(supervision.unfinished.size).toBe(0);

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
    expect(failures).toEqual([]);
  } finally {
    await runner.stop(stop_options());
    await runner.settled();
    await close_fixture_stores(stores, stop_options());
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
