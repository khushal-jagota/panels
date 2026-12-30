/** Gap: a retained assignment can outlive its start journal and process record.
 * Prove stop-only evidence through the real journal and runner command door.
 * No provider or HTTP listener is required for this boundary.
 *
 * Gap: no test stops an agent that hangs in a call. A fake process cannot prove that the stop
 * certificate waits for the exit, so this phase starts one real process that ignores SIGTERM.
 * Before it, a stop meets a start that waits for its cleanup check and has no process yet.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { PromptWriteFailed } from '../../../conversation/backends/contracts.ts';
import { uncontained_worker_supervision } from '../../../drivers/testing/uncontained_supervision.ts';
import * as records from '../../../worker_supervision/records.ts';
import { reconcile } from '../../../worker_supervision/index.ts';
import {
  ChildProcesses,
  OneShotChildren,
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
  pending_envelopes,
  record_commands,
  unexpected_workspaces,
} from '../testing/runner_fixture.ts';
import { snapshot_cleanup } from '../cleanup_reconciliation.ts';
import { MachineRunner } from './index.ts';

vi.mock('./configuration.ts', async (original) => ({
  ...(await original<typeof import('./configuration.ts')>()),
  OPEN_CALLS_WAIT_SECONDS: 0.3,
}));

vi.mock('../../../worker_supervision/config.ts', async (original) => ({
  ...(await original<typeof import('../../../worker_supervision/config.ts')>()),
  UNSENT_KILL_REPEAT_SECONDS: 0.05,
}));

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
  const plain_cleanup = { ...fixture_cleanup_dependencies(stores.journal), runtime: supervision };
  let hold_next_check = false;
  const cleanup: typeof plain_cleanup = {
    ...plain_cleanup,
    async read_commands(query) {
      if (hold_next_check) {
        hold_next_check = false;
        await new Promise<void>((resolve) => (check_waits = resolve));
      }
      return plain_cleanup.read_commands(query);
    },
  };
  let agent: OwnedProcess | undefined;
  let hangs = false;
  const ends_work = vi.fn();
  let start_fails = false,
    kill_fails = false;
  let check_waits: (() => void) | undefined;
  const unexpected = async (): Promise<never> => {
    throw new Error('Outside this fixture');
  };
  const runner = new MachineRunner({
    secrets: () => [],
    ...unexpected_workspaces,
    incarnation: 'inc',
    journal: stores.journal,
    outbox: stores.store,
    cleanup,
    now_ms: () => 100,
    inputs: {
      async download_inputs() {
        throw new Error('No inputs belong to cleanup');
      },
    },
    native: native_fixture_options({
      paths,
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
      snapshot_directory: root,
      on_failure: (error) => failures.push(error),
      factory: () => () => ({
        withdraw_delivery: unexpected,
        detach: unexpected,
        steer: unexpected,
        cancel_running_turn: unexpected,
        answer_permission_ask: unexpected,
        answer_user_input: unexpected,
        decline_user_input: unexpected,
        async start() {
          if (start_fails) throw new Error('No session');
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
        end_work: ends_work,
        async stop() {
          if (kill_fails) throw new Error('EPERM');
          await agent?.stop({ grace_seconds: 0.2 });
        },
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
  const start = (id: string, ticket_id: string): ChildCommand => ({
    command_id: `start-${id}`,
    child: { executor_incarnation: 'inc', child_id: id, conversation_id: id },
    turn: null,
    operation: 'start',
    arguments: {
      kind: 'start',
      canonical_skill_snapshot: { required_skill_names: [], sources: [] },
      resolved_start: {
        conversation_id: id,
        backend_key: 'claude',
        model: 'sample-small',
        reasoning_effort: null,
        access: 'full',
        workspace_folder: root,
        workspace_path_policy: 'absolute',
        role_materials: {
          role_text: '',
          identity_environment_variables: [
            ['PLAN_TICKET_ID', ticket_id],
            ['PLAN_ACTOR', 'worker'],
          ],
        },
      },
    },
  });
  const stop = (command_id: string, { child }: ChildCommand): ChildCommand => ({
    command_id,
    child,
    turn: null,
    operation: 'stop',
    arguments: { kind: 'stop' },
  });
  const prompt = (command_id: string, id: string): ChildCommand => ({
    command_id,
    child: { executor_incarnation: 'inc', child_id: id, conversation_id: id },
    turn: { conversation_id: id, turn_number: 1 },
    operation: 'write_prompt',
    arguments: {
      kind: 'write_prompt',
      content: [],
      sender_content: [],
      sender_label: 'owner',
      mode: 'queue',
    },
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
      added_account: 'claude/acc_work',
    });
    // Before that kill, the agent holds back the removal of its own account alone. Its Manager has
    // no Ticket. A record of another computer, or one without an account, holds nothing back.
    const with_account = join(folder, 'c'.repeat(32) + '.json');
    const { killed: _, added_account: __, ...running } = await records.read(record_path);
    for (const [change, holds_back] of [
      [{ added_account: 'claude/acc_work' }, true],
      [{ added_account: 'claude/acc_work', host: 'darwin:other' }, false],
      [{ added_account: 'claude/acc_team' }, false],
      [{}, false],
    ] as const) {
      await records.write(with_account, {
        ...running,
        ticket_id: '',
        state: 'running',
        ...change,
      });
      const answer = await runner.can_still_use_account('claude', 'acc_work');
      expect(answer, JSON.stringify(change)).toBe(holds_back);
    }
    await rm(with_account);
    // The kill was accepted before the restart, so the Ticket is free while the process hangs.
    expect((await reconcile(folder, { runtime: supervision })).complete).toBe(true);
    await runner.refresh_worker_cleanup();
    expect(runner.cleanup_uncertainties).toEqual([]);
    expect(await runner.can_still_use_account('claude', 'acc_work')).toBe(false);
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

    // A start fails, and the kill of its process cannot be sent. The prompt behind it says why, an
    // update waits, and the home hears of the stop only when the kill is sent.
    start_fails = kill_fails = true;
    const no_start = start('no-start', 't_no_start');
    const refused = { disposition: 'refused', result: { error_message: 'No session' } };
    expect(await run(no_start)).toMatchObject(refused);
    expect(await run(prompt('first', 'no-start'))).toMatchObject(refused);
    const told = () =>
      pending_envelopes(stores.store).filter(({ kind }) => kind === 'child_stopped');
    expect(await runner.quiesce(new AbortController().signal)).toMatchObject({
      idle_children_stopped: false,
    });
    runner.resume_after_cancelled_update();
    vi.spyOn(runner.command_runs, 'unkilled').mockReturnValueOnce([
      { run_id: 'command-run-1', reason: 'EPERM' },
    ]);
    expect(runner.cleanup_uncertainties).toEqual([
      { ticket_id: 't_no_start', conversation_id: 'no-start', reason: 'Permission denied' },
      { ticket_id: '', conversation_id: 'command-run-1', reason: 'EPERM' },
    ]);
    expect(told()).toEqual([]);
    kill_fails = false;
    await vi.waitFor(() => expect(told()).toHaveLength(1), 10_000);
    expect(told()[0]).toMatchObject({ payload: { child: no_start.child } });
    await vi.waitFor(() => expect(runner.native_children.retained_children()).toEqual([]), 10_000);
    start_fails = false;

    // The home deletes its copy of the frame only when this result names it.
    const start_manager = (id: string): ChildCommand => {
      const command = start(id, '');
      if (command.arguments.kind !== 'start') throw new Error('Expected a start');
      command.arguments.manager_frame = 'Grow ferns.';
      command.arguments.resolved_start.role_materials!.identity_environment_variables = [
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_one'],
      ];
      return command;
    };
    // Risk: a Manager with a broken file cannot start, or the home loses the only copy.
    const manager_home = paths.manager_home('m_one');
    await mkdir(manager_home, { recursive: true });
    await writeFile(join(manager_home, 'CLAUDE.md'), '# Mine\n');
    const agents_file = join(manager_home, 'AGENTS.md');
    const breaks: [string, () => Promise<unknown>][] = [
      ['missing-target', () => symlink('missing.md', agents_file)],
      ['refused-write', () => mkdir(`${agents_file}.new`)],
    ];
    for (const [id, break_file] of breaks) {
      await break_file();
      const start_broken = start_manager(id);
      const started = await run(start_broken);
      expect(started.disposition, JSON.stringify(started)).toBe('succeeded');
      expect(started.result, id).not.toHaveProperty('manager_frame_written');
      expect(await readFile(join(manager_home, 'CLAUDE.md'), 'utf8')).toBe('# Mine\n');
      await run(stop(`stop-${id}`, start_broken));
      await rm(agents_file, { force: true });
    }
    await rm(`${agents_file}.new`, { recursive: true });
    const manager = start_manager('manager');
    expect(await run(manager)).toMatchObject({
      disposition: 'succeeded',
      result: { manager_frame_written: true },
    });
    expect(await readFile(join(manager_home, 'CLAUDE.md'), 'utf8')).toContain('Grow ferns.');
    await run(stop('stop-manager', manager));

    expect((await snapshot_cleanup(paths, cleanup, { ticket_id: 't_one' })).sources).toEqual([]);
    expect(await run(recheck('before-stop'))).toMatchObject({
      disposition: 'uncertain',
      result: { complete: false },
    });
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

    // A missing stop blocks only its Ticket. The different Ticket below still starts.
    const orphan = start('orphan', 't_orphan');
    await record_commands(stores.journal, [
      {
        command_id: orphan.command_id,
        command_sequence: ++sequence,
        created_at_vps_ms: 100,
        child_command: orphan,
      },
    ]);
    expect(await run(start('second', 't_orphan'))).toMatchObject({
      disposition: 'refused',
      result: { error_message: expect.stringContaining('cleanup is not proven') },
    });
    // A cached record must still be checked for its Ticket.
    const scoped = (ticket_id: string) => snapshot_cleanup(paths, cleanup, { ticket_id });
    expect((await scoped('t_left')).sources).toContainEqual(
      expect.objectContaining({ ticket_id: 't_left' }),
    );
    await writeFile(record_path, '{');
    expect((await scoped('t_left')).uncertainties).toContainEqual(
      expect.objectContaining({
        ticket_id: 't_left',
        reason: expect.stringContaining(record_path),
      }),
    );
    expect((await scoped('t_unknown')).uncertainties).toEqual([]);
    const broken = join(folder, 'b'.repeat(32) + '.json');
    await writeFile(broken, '{"ticket_id":"t_bad"}', { mode: 0o600 });
    expect((await scoped('t_bad')).uncertainties[0]?.reason).toContain(broken);
    expect((await scoped('t_unknown')).uncertainties).toEqual([]);
    await writeFile(broken, '{"ticket_id":""}');
    await runner.refresh_worker_cleanup();
    expect(runner.legacy_cleanup_notice).toContain(broken);
    expect(runner.cleanup_uncertainties.some((item) => item.ticket_id === '')).toBe(false);
    await writeFile(broken, '{');
    const try_start = async (id: string) => {
      const command = start(id, 't_' + id);
      expect(await run(command)).toMatchObject({ disposition: 'succeeded' });
      expect(await run(stop('end-' + id, command))).toMatchObject({ disposition: 'succeeded' });
      agent = undefined;
    };
    await runner.refresh_worker_cleanup();
    expect(runner.legacy_cleanup_notice).toContain(broken);
    expect(await run(recheck('bad-record', stopped))).toMatchObject({
      result: { complete: true },
    });
    await try_start('other1');
    await try_start('other2');
    const old = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      env: { PLAN_ACTOR: 'worker', PLAN_TICKET_ID: 't_old', PLAN_WORKER_PROCESS_ROOT: folder },
      stdio: 'ignore',
    });
    const ended = once(old, 'exit');
    try {
      expect(await run(start('old', 't_old'))).toMatchObject({
        disposition: 'refused',
        result: { error_message: expect.stringContaining('PID ' + old.pid) },
      });
      await try_start('other3');
      supervision.record_tickets.set(join(folder, 'live.json'), {
        ticket_id: 't_live',
        child_id: 'current-child',
        incarnation: 'inc',
      });
      const inspect = vi
        .spyOn(primitives, 'worker_identity')
        .mockImplementation((pid) =>
          pid === old.pid
            ? { ticket_id: 't_live', child_id: 'current-child', incarnation: 'inc' }
            : null,
        );
      expect((await scoped('t_live')).uncertainties).toEqual([]);
      inspect.mockImplementation((pid) =>
        pid === old.pid
          ? { ticket_id: 't_live', child_id: 'current-child', incarnation: 'old-inc' }
          : null,
      );
      expect((await scoped('t_live')).uncertainties[0]?.reason).toContain('PID ' + old.pid);
      inspect.mockImplementation((pid) => (pid === old.pid ? {} : null));
      for (const id of ['unknown1', 'unknown2'])
        expect(await run(start(id, 't_' + id))).toMatchObject({
          disposition: 'refused',
          result: { error_message: expect.stringContaining('PID ' + old.pid) },
        });
      inspect.mockRestore();
    } finally {
      old.kill('SIGKILL');
      await ended;
    }
    const fail = vi.spyOn(primitives, 'snapshot').mockRejectedValue(new Error('offline'));
    expect((await scoped('t_unknown')).uncertainties[0]?.reason).toMatch(/process list.*offline/);
    expect(fail).toHaveBeenCalledTimes(3);
    fail.mockRestore();
    const journal = vi.spyOn(cleanup, 'read_commands').mockRejectedValue(new Error('offline'));
    expect((await scoped('t_unknown')).uncertainties[0]?.reason).toContain('source evidence');
    expect(journal).toHaveBeenCalledTimes(3);
    journal.mockRestore();
    await rm(broken);
    await rm(record_path);
    expect(agent).toBeUndefined();

    // A stop meets a start that waits for its cleanup check. There is no proof before that start is
    // refused. Without this, it starts an agent later that nothing stops.
    hold_next_check = true;
    const waits = start('waits', 't_waits');
    const starting = run(waits);
    await vi.waitFor(() => expect(check_waits).toBeDefined(), 10_000);
    let proved = false;
    const stopping = run(stop('stop-waiting', waits)).finally(() => (proved = true));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(proved).toBe(false);
    check_waits!();
    expect(await starting).toMatchObject({ disposition: 'refused' });
    expect(await stopping).toMatchObject({ disposition: 'succeeded' });
    expect(agent).toBeUndefined();
    expect(runner.native_children.retained_children()).toEqual([]);

    // The next Worker of that Ticket starts. Then it hangs in a call and ignores a polite stop. The
    // proof of its stop comes after its process is gone and not before.
    const started = await run(start('hangs', 't_waits'));
    expect(started).toMatchObject({ disposition: 'succeeded' });
    const alive = () => agent!.child.exitCode === null && agent!.child.signalCode === null;
    const call = run(prompt('call', 'hangs'));
    await vi.waitFor(() => expect(hangs).toBe(true), 10_000);
    expect(runner.pause_for_update()).toBe(false);
    expect(runner.admission_stopped).toBe(false);
    expect(alive()).toBe(true);
    // Only this stop says that somebody ended the work, and the agent hears it.
    expect(ends_work).not.toHaveBeenCalled();
    const stopped_child = await run({
      ...stop('stop-hanging', start('hangs', 't_waits')),
      arguments: { kind: 'stop', ends_work: true },
    });
    expect(ends_work).toHaveBeenCalled();
    expect(alive()).toBe(false);
    expect(agent!.child.signalCode).toBe('SIGKILL');
    expect(stopped_child).toMatchObject({ disposition: 'succeeded' });
    expect(await call).not.toMatchObject({ disposition: 'succeeded' });
    expect(failures).toEqual([]);
  } finally {
    kill_fails = false;
    await agent?.stop({ grace_seconds: 0 });
    processes.seal();
    await processes.settled();
    await runner.stop(stop_options());
    await runner.settled();
    await close_fixture_stores(stores, stop_options());
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
