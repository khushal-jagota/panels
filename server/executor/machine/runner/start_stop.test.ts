/** New gap: one native start command must own bounded retries and exact failed-child cleanup.
 * Reuse the synthetic native options; no provider, command journal, or listener starts.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { setTimeout as pause } from 'node:timers/promises';
import {
  BackendInitializationTimeout,
  BackendPromptAccepted,
  BackendSpawnFailed,
  BackendSteerAccepted,
} from '../../../conversation/backends/contracts.ts';
import { git } from '../../../ticket_workspaces/filesystem/shared.ts';
import { cleanup_local_workspaces } from '../../../ticket_workspaces/filesystem.ts';
import {
  added_repository_notice,
  RETENTION_SECONDS,
} from '../../../ticket_workspaces/contracts.ts';
import { failure_reason } from './logic/failure_reason.ts';
import { Deferred } from '../../../core/deferred.ts';
import { ChildProcess, type SpawnOptions } from 'node:child_process';
import { BackendLaunchGuard } from './backend_launch_guard.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import {
  prune_ticket_scratch,
  snapshot_ticket_scratch,
  WorkerScratch,
} from '../../../conversation/worker_scratch.ts';
import { ExecutorPaths } from '../configuration.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { launch_server_folders } from '../server_folders.ts';
import { old_server_database } from '../testing/old_server.ts';
import { native_fixture_options } from '../testing/runner_fixture.ts';
import type { MessageContent } from '../../../conversation/message_content.ts';
import type { MachineCommandDependencies, MachineCommandWork } from './command_contracts.ts';
import { dispatch_command } from './commands.ts';
import { MachineChildState } from './state.ts';
import { MachineNativeChildren } from './start_stop.ts';
import { localize_start } from './localization.ts';
import { answer_ticket_code } from './ticket_code.ts';
import { agent_home_text } from '../../../agent_homes/agent_home.ts';
import type { ChildCommand, StartRun } from '../../wire.generated.ts';
import { worker_ticket_id } from '../../../worker_supervision/logic/worker_launch.ts';

vi.mock('node:timers/promises', async (original) => ({
  ...(await original<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn(async () => undefined),
}));

test('initialization retries wait for exact cleanup, stay bounded and protect the process from updates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-start-retry-'));
  const reference = {
    executor_incarnation: 'inc',
    child_id: 'child',
    conversation_id: 'conversation',
  };
  const input: StartRun = {
    canonical_skill_snapshot: { required_skill_names: [], sources: [] },
    resolved_start: {
      conversation_id: reference.conversation_id,
      backend_key: 'claude',
      model: 'sample-small',
      reasoning_effort: null,
      access: 'full',
      workspace_folder: root,
      workspace_path_policy: 'absolute',
      role_materials: {
        role_text: '',
        identity_environment_variables: [['PLAN_TICKET_ID', 't_one']],
      },
    },
    vendor_session_cursor: 'retained-session',
  };
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt belongs to native start');
  };
  try {
    for (const mode of ['recover', 'exhaust', 'other'] as const) {
      vi.mocked(pause).mockClear();
      const events: string[] = [];
      const setup_reports: string[] = [];
      let attempts = 0;
      const cleanup_started = new Deferred<void>();
      const cleanup_release = new Deferred<void>();
      const guard = new BackendLaunchGuard();
      guard.register('claude', () => '/same/tool');
      guard.register('custom', () => '/same/tool');
      const launches: string[] = [];
      const recovered_process = new ChildProcess();
      const owner = new MachineNativeChildren({
        backend_launch_guard: guard,
        on_backend_launch: (backend) => launches.push(backend),
        ...native_fixture_options({
          paths: new ExecutorPaths(join(root, mode)),
          workspace_home: root,
          native_skill_home: () => ({
            path: root,
            skills_directory: 'skills',
            skill_form: 'links',
          }),
          snapshot_directory: root,
          on_failure: (error) => {
            throw error;
          },
          factory: (_start, launch) => () => {
            const attempt = ++attempts;
            return {
              withdraw_delivery: unexpected,
              detach: unexpected,
              write_prompt: unexpected,
              steer: unexpected,
              cancel_running_turn: unexpected,
              answer_permission_ask: unexpected,
              answer_user_input: unexpected,
              decline_user_input: unexpected,
              async check_resume(resolved, cursor) {
                expect(resolved.workspace_folder).toBe(root);
                expect(cursor).toBe('retained-session');
                events.push('checked');
              },
              async start(_resolved, options) {
                expect(options.vendor_session_cursor).toBe('retained-session');
                events.push(`start${attempt}`);
                if (mode === 'other') throw new BackendSpawnFailed('ordinary startup failure');
                if (mode === 'exhaust' || attempt < 3)
                  throw new BackendInitializationTimeout('initialize');
                const processes = new ChildProcesses();
                vi.spyOn(processes, 'spawn').mockReturnValue(recovered_process);
                guard.launch_processes('claude', processes, launch).spawn('synthetic', [], {});
              },
              async stop() {
                events.push(`stop${attempt}`);
                if (attempt === 1) {
                  cleanup_started.resolve();
                  await cleanup_release.promise;
                }
              },
            };
          },
        }),
        event_sink: () => ({ async report() {} }),
        async report_worker_setup(child, step) {
          setup_reports.push(step);
        },
      });
      const starting = owner.start(reference, input, () => {});
      const outcome = starting.then(
        () => null,
        (error) => error,
      );
      await cleanup_started.promise;
      expect(attempts).toBe(1);
      expect(vi.mocked(pause)).not.toHaveBeenCalled();
      // A retry must retain the backend through failed start cleanup. A cancelled
      // updater must never run later or send a stop to the child.
      const cancelled = new AbortController();
      const write = vi.fn(async () => {});
      const pending = guard.write_when_idle('claude', cancelled.signal, write);
      cancelled.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      cleanup_release.resolve();
      const error = await outcome;
      if (mode === 'recover') expect(error).toBeNull();
      else
        expect(error).toBeInstanceOf(
          mode === 'other' ? BackendSpawnFailed : BackendInitializationTimeout,
        );
      if (mode !== 'recover')
        expect(failure_reason(error)).toBe(
          mode === 'other' ? 'Cause unknown' : 'Backend initialization timed out',
        );
      expect(attempts).toBe(mode === 'other' ? 1 : 3);
      expect(launches).toEqual(Array(attempts).fill('claude'));
      expect(write).not.toHaveBeenCalled();
      expect(setup_reports).toEqual(
        Array.from({ length: attempts }, () => ['preparing_workspace', 'starting_worker']).flat(),
      );
      expect(vi.mocked(pause).mock.calls.map((call) => call[0])).toEqual(
        mode === 'other' ? [] : [5000, 5000],
      );
      expect(events.slice(0, 6)).toEqual(
        mode === 'other'
          ? ['checked', 'start1', 'stop1']
          : ['checked', 'start1', 'stop1', 'checked', 'start2', 'stop2'],
      );
      if (mode === 'recover') {
        const signal = AbortSignal.timeout(2000);
        const writing = new Deferred<void>();
        const finish = new Deferred<void>();
        const update = guard.write_when_idle('custom', signal, async () => {
          writing.resolve();
          await finish.promise;
        });
        const during_wait = await guard.begin_launch('claude', signal, () => {
          throw new Error('A waiting update held a start');
        });
        await expect(guard.write_when_idle('claude', signal, write)).rejects.toThrow(
          'already has an update',
        );
        await guard.write_when_idle('other', signal, write);
        recovered_process.emit('close', 0);
        await new Promise((resolve) => setImmediate(resolve));
        expect(writing.settled).toBe(false);
        // The moment comes when the last of them ends, the ones that started meanwhile too.
        during_wait();
        await writing.promise;
        const blocked = {
          ...reference,
          child_id: 'blocked',
          conversation_id: 'blocked',
        };
        setup_reports.length = 0;
        const held = owner.start(
          blocked,
          {
            ...input,
            resolved_start: {
              ...input.resolved_start,
              conversation_id: 'blocked',
              role_materials: {
                role_text: '',
                identity_environment_variables: [['PLAN_TICKET_ID', 't_two']],
              },
            },
          },
          () => {},
        );
        await vi.waitFor(() =>
          expect(setup_reports).toEqual(['preparing_workspace', 'waiting_for_program']),
        );
        expect(launches).toHaveLength(attempts);
        finish.resolve();
        await Promise.all([update, held]);
        expect(setup_reports.slice(2)).toEqual(['preparing_workspace', 'starting_worker']);
        recovered_process.emit('close', 0);
        const active = await guard.begin_launch('claude', signal);
        const stale = guard.write_when_idle('claude', signal, write);
        guard.register('claude', () => '/another/installation');
        active();
        await expect(stale).rejects.toThrow('installation changed');
        expect(write).toHaveBeenCalledOnce();
      }
      await owner.stop({ deadline: performance.now() / 1000 + 2 });
      await owner.settled();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Gap: on 22 Nov a scratch folder that another process kept writing failed a Worker stop, and
// the runner faulted and stopped every Mac Worker. Reuse the synthetic native options; the
// fixture backend stops through a real WorkerScratch whose folder cannot be deleted.
test('a kill that could not be sent holds only its own Ticket or Manager, and a sent one holds nobody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-busy-scratch-'));
  const processes = new ChildProcesses();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failures: Error[] = [];
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'child' };
  const scratch = await WorkerScratch.create(
    { PLAN_TICKET_ID: 't_one' },
    { home: root, processes },
  );
  const locked = join(scratch.directory, 'build');
  await mkdir(locked);
  await writeFile(join(locked, 'output.log'), 'busy');
  await chmod(locked, 0o500);
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt belongs to this stop');
  };
  try {
    const report_failure = vi.fn();
    // A repeated stop waits a real, short time here.
    vi.mocked(pause).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const ignoring = new Set<string>(),
      accepted = new Set<string>();
    let tries = 0;
    const owner: MachineNativeChildren = new MachineNativeChildren({
      report_failure,
      ...native_fixture_options({
        paths: new ExecutorPaths(join(root, 'executor')),
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
        snapshot_directory: root,
        on_failure: (error) => failures.push(error),
        factory: (resolved) => () => ({
          withdraw_delivery: unexpected,
          detach: unexpected,
          write_prompt: unexpected,
          steer: unexpected,
          cancel_running_turn: unexpected,
          answer_permission_ask: unexpected,
          answer_user_input: unexpected,
          decline_user_input: unexpected,
          async start() {
            if (resolved.conversation_id === 'no-start') throw new Error('No session');
          },
          async stop() {
            tries++;
            if (ignoring.has(resolved.conversation_id)) throw new Error('EPERM');
            await scratch.close();
          },
        }),
      }),
      event_sink: () => ({ async report() {} }),
      async report_worker_setup() {},
      kill_accepted: (child_id) => accepted.has(child_id),
      // The runner tells the home first, and then it retires the child.
      finish_stop: (child) => owner.retire(child),
    });
    const start = (
      child = 'child',
      identity: [string, string][] = [['PLAN_TICKET_ID', 't_one']],
    ) => {
      const reference = { executor_incarnation: 'inc', child_id: child, conversation_id: child };
      return owner.start(
        reference,
        {
          canonical_skill_snapshot: { required_skill_names: [], sources: [] },
          resolved_start: {
            conversation_id: reference.conversation_id,
            backend_key: 'claude',
            model: 'sample-small',
            reasoning_effort: null,
            access: 'full',
            workspace_folder: root,
            workspace_path_policy: 'absolute',
            role_materials: { role_text: '', identity_environment_variables: identity },
          },
        },
        () => {},
      );
    };
    await start();
    await owner.stop_child(reference, () => {});
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Worker scratch folder stays in place'),
    );
    expect(failures).toEqual([]);
    expect(report_failure).not.toHaveBeenCalled();
    owner.retire(reference);

    const manager: [string, string][] = [
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_one'],
    ];
    const child = (id: string) => ({ ...reference, child_id: id, conversation_id: id });
    await start();
    await start('manager', manager);
    await start('sibling', [['PLAN_TICKET_ID', 't_sibling']]);
    ignoring.add('child').add('manager');
    let answered = 0;
    const stops = ['child', 'manager'].map((id) =>
      owner.stop_child(child(id), () => {}).then(() => answered++),
    );
    // The first answer waits for a sent kill. The machine code stays open meanwhile.
    await vi.waitFor(() => expect(tries).toBeGreaterThanOrEqual(6), 10_000);
    expect(answered).toBe(0);
    expect(failures).toEqual([]);
    expect(owner.admission_stopped).toBe(false);
    expect(owner.is_retiring('sibling')).toBe(false);
    expect(owner.unkilled_children()).toEqual([
      { ticket_id: 't_one', conversation_id: 'child', reason: 'Permission denied' },
      { ticket_id: '', conversation_id: 'manager', reason: 'Permission denied' },
    ]);
    expect(report_failure.mock.calls).toEqual([
      ['worker_stop_failed', 'Permission denied'],
      ['command_failed', 'Stop agent: Permission denied'],
    ]);
    // Only these two owners wait. Another Ticket starts as usual.
    await expect(start('child-2')).rejects.toThrow('already has a retained source child');
    await expect(start('manager-2', manager)).rejects.toThrow('already has retained agent process');
    await start('other', [['PLAN_TICKET_ID', 't_other']]);
    // One driver can stop its process now. The other still waits for the exit of a killed one.
    accepted.add('manager');
    ignoring.delete('child');
    await Promise.all(stops);
    expect(owner.unkilled_children()).toEqual([]);
    for (const id of ['child', 'manager']) owner.retire(child(id));
    await start('child-2');
    await start('manager-2', manager);

    // A failed start answers at once, so the home frees its start place. Its owner still waits.
    ignoring.add('no-start');
    const third: [string, string][] = [['PLAN_TICKET_ID', 't_third']];
    const failed = await start('no-start', third).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(BackendSpawnFailed);
    expect(failed).toHaveProperty('message', 'No session');
    await expect(start('third', third)).rejects.toThrow('already has a retained source child');
    ignoring.clear();
    await vi.waitFor(() => expect(owner.get('no-start')).toBeNull(), 10_000);
    await start('third', third);
    await owner.stop({ deadline: performance.now() / 1000 + 2 });
    await owner.settled();
    expect(failures).toEqual([]);
  } finally {
    vi.mocked(pause).mockImplementation(async () => undefined);
    await chmod(locked, 0o700);
    warn.mockRestore();
    processes.seal();
    await processes.settled();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

// Gap: native retry coverage uses an unmanaged folder and does not prove managed launch localization.
// Reuse the synthetic native options without a provider, listener, or Git child.
test('managed Mac launch starts in the Ticket folder and names its prepared checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-ticket-launch-'));
  try {
    const paths = new ExecutorPaths(root);
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    const options = native_fixture_options({
      paths,
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
      snapshot_directory: root,
      factory: () => () => {
        throw new Error('No native process belongs to localization');
      },
      on_failure: (error) => {
        throw error;
      },
    });
    // After Done, a reopen and a move here, the logs can hold the checkout record of another
    // machine, which older machine code sent to the home. It is not about this workspace.
    mkdirSync(join(paths.ticket_folders, 't_one/logs'), { recursive: true });
    writeFileSync(
      join(paths.ticket_folders, 't_one/logs/.panels-checkout.json'),
      JSON.stringify({
        ticket_id: 't_one',
        machine_id: 'another-machine',
        branch: 'ticket/t_one-work',
        revision: 'a'.repeat(40),
      }),
    );
    const launch = (identity: [string, string][]) =>
      localize_start(
        {
          canonical_skill_snapshot: { required_skill_names: [], sources: [] },
          resolved_start: {
            conversation_id: reference.conversation_id,
            backend_key: 'codex',
            model: 'test',
            reasoning_effort: null,
            access: 'full',
            workspace_folder: '/',
            workspace_path_policy: 'executor_default',
            role_materials: {
              role_text: '',
              identity_environment_variables: [
                ['PLAN_TICKET_ID', 't_one'],
                ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
                ...identity,
              ],
            },
          },
        },
        reference,
        'capability',
        root,
        { ...options, event_sink: () => ({ async report() {} }) },
      );
    const localized = await launch([]);
    const folder = join(paths.ticket_folders, 't_one');
    expect(localized.workspace_folder).toBe(folder);
    expect((await stat(join(folder, 'worktree'))).isDirectory()).toBe(true);
    expect(localized.role_materials!.role_text).toContain(
      `Use the supplied worktree at ${join(folder, 'worktree')}.`,
    );
    expect(localized.role_materials!.role_text).toContain(
      `Write reviewable artifacts and evidence under ${join(folder, 'artifacts')}, ` +
        'and link them as /files/tickets/t_one/artifacts/<relative-path>. ' +
        'To open a file that your Brief or a message names, run `panels file get <link>`.',
    );
    expect(
      new Map(localized.role_materials!.identity_environment_variables).get(
        'PLAN_TICKET_ARTIFACTS_DIR',
      ),
    ).toBe(join(folder, 'artifacts'));
    // An agent that reviews starts there too, but it is not told to work there.
    const review = await launch([['PLAN_ACTOR', 'reviewer']]);
    expect(review.workspace_folder).toBe(folder);
    expect(review.role_materials!.role_text).toContain('change nothing in it');
    expect(review.role_materials!.role_text).not.toContain('Workers commit');
    // A sub-agent works there too, and it does not get the task of the Worker.
    const subagent = await launch([['PLAN_ACTOR', 'subagent']]);
    expect(subagent.workspace_folder).toBe(folder);
    expect(subagent.role_materials!.role_text).toContain('next to the Worker that asked for you');
    expect(subagent.role_materials!.role_text).not.toContain('Workers commit');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Gap: project-less localization never proves remote repository cloning or refusal when repository metadata is missing.
// Reuse the local runner and Git remote to check that both cleanup stages allow the
// same managed start to rebuild its checkout and leave backend stores outside cleanup.
test('managed remote launch restores its checkout after cleanup and requires Project repository metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-ticket-repo-'));
  const children = new ChildProcesses();
  try {
    const remote = join(root, 'origin.git');
    const source = join(root, 'source');
    mkdirSync(remote);
    mkdirSync(source);
    for (const [cwd, args] of [
      [remote, ['init', '--bare']],
      [remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']],
      [source, ['init', '-b', 'main']],
      [source, ['config', 'user.email', 'proof@example.test']],
      [source, ['config', 'user.name', 'Synthetic proof']],
    ] as const) {
      const result = await git(cwd, [...args], { checkout_asks_first: false });
      expect(result.returncode, result.stderr).toBe(0);
    }
    writeFileSync(join(source, 'README.md'), 'hello\n');
    for (const args of [
      ['add', '.'],
      ['commit', '-m', 'init'],
      ['remote', 'add', 'origin', remote],
      ['push', 'origin', 'main'],
    ]) {
      const result = await git(source, args, { checkout_asks_first: false });
      expect(result.returncode, result.stderr).toBe(0);
    }
    const paths = new ExecutorPaths(join(root, 'exec'));
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    let gate: string | null = null;
    const switches: { locked: boolean }[] = [];
    const options = {
      ...native_fixture_options({
        paths,
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
        snapshot_directory: root,
        factory: () => () => {
          throw new Error('No native process belongs to localization');
        },
        on_failure: (error) => {
          throw error;
        },
      }),
      workspace_git: {
        children: {
          signal: new AbortController().signal,
          spawn: ((command: string, args: string[], spawn_options: SpawnOptions) => {
            if (gate === null || !args.includes('switch'))
              return children.spawn(command, args, spawn_options);
            switches.push({ locked: options.workspace_lock.locked });
            const held = 'while [ ! -e "$0" ]; do sleep 0.02; done; exec "$@"';
            return children.spawn('sh', ['-c', held, gate, command, ...args], spawn_options);
          }) as typeof children.spawn,
          seal: children.seal.bind(children),
          settled: children.settled.bind(children),
        },
        environment: process.env,
      },
      event_sink: () => ({ async report() {} }),
    };
    const missing_repo_start: StartRun = {
      canonical_skill_snapshot: { required_skill_names: [], sources: [] },
      resolved_start: {
        conversation_id: reference.conversation_id,
        backend_key: 'codex',
        model: 'test',
        reasoning_effort: null,
        access: 'full',
        workspace_folder: '/',
        workspace_path_policy: 'executor_default',
        role_materials: {
          role_text: '',
          identity_environment_variables: [
            ['PLAN_TICKET_ID', 't_missing1'],
            ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
            ['PLAN_TICKET_PROJECT_ID', 'project_wren'],
          ],
        },
      },
    };
    await expect(
      localize_start(missing_repo_start, reference, 'capability', root, options),
    ).rejects.toThrow(BackendSpawnFailed);
    expect(existsSync(join(paths.ticket_folders, 't_missing1', 'worktree'))).toBe(false);

    const ticket_id = 't_c1aned01';
    const start_for = (id: string): StartRun => ({
      ...missing_repo_start,
      workspace_repository: { repository_url: remote, default_branch: 'main' },
      resolved_start: {
        ...missing_repo_start.resolved_start,
        role_materials: {
          role_text: '',
          identity_environment_variables: [
            ['PLAN_TICKET_ID', id],
            ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
            ['PLAN_TICKET_PROJECT_ID', 'project_wren'],
          ],
        },
      },
    });
    const managed_start = start_for(ticket_id);
    const worktree = join(paths.ticket_folders, ticket_id, 'worktree');
    // Gap: a first clone can fail after transport initialization. Neither a thread nor
    // a durable registration may escape, and a retry must get the latest branch.
    const events: string[] = [];
    const unexpected = async (): Promise<never> => {
      throw new Error('Unexpected native call');
    };
    const register = vi.fn(async () => {
      expect(await readFile(join(worktree, 'README.md'), 'utf8')).toBe('hello\n');
      events.push('registered');
    });
    const bring = vi.fn(async (_ticket_id: string) => {});
    const reported: unknown[] = [];
    const owner = new MachineNativeChildren({
      ...options,
      bring_ticket_files: bring,
      event_sink: () => ({
        async report(_turn, event) {
          reported.push(event);
        },
      }),
      register_workspace: register,
      factory: () =>
        Object.assign(
          () => ({
            withdraw_delivery: unexpected,
            detach: unexpected,
            write_prompt: unexpected,
            steer: unexpected,
            cancel_running_turn: unexpected,
            answer_permission_ask: unexpected,
            answer_user_input: unexpected,
            decline_user_input: unexpected,
            async start(_resolved: unknown, launch: { before_thread?: () => Promise<void> }) {
              events.push('transport');
              await launch.before_thread?.();
              events.push('thread');
            },
            async stop() {
              events.push('stop');
            },
          }),
          { can_overlap_checkout: true },
        ),
    });
    const invoke = () => {
      events.push('admitted');
    };
    if (process.platform === 'linux') {
      await expect(
        owner.start(
          reference,
          {
            ...managed_start,
            workspace_repository: { repository_url: remote, default_branch: 'missing' },
          },
          invoke,
        ),
      ).rejects.toThrow('Ticket worktree unavailable');
      expect(register).not.toHaveBeenCalled();
      expect(events.splice(0)).toEqual(['transport', 'stop']);
      expect(existsSync(worktree)).toBe(false);
      // A retirement during the home acknowledgement must still fence thread creation.
      register.mockImplementationOnce(async () => {
        events.push('retired');
        owner.begin_retirement(reference);
      });
      const retired = start_for('t_c1aned02');
      await expect(owner.start(reference, retired, invoke)).rejects.toThrow('retiring');
      expect(events.splice(0)).toEqual(['transport', 'retired', 'stop']);
    }
    // A moved Ticket: a failure names its reason and starts no process, and the next start
    // tries again. The Worker and the person then hear the words that the arrival left.
    const moved_start = { ...managed_start, bring_ticket_files: true, move_id: 'move-1' };
    const ticket_home = join(paths.ticket_folders, ticket_id);
    bring.mockRejectedValueOnce(new Error('"artifacts/plan.html": home is away'));
    await expect(owner.start(reference, moved_start, invoke)).rejects.toThrow(
      /files did not arrive.*Restart the Ticket to try again.*plan\.html.*home is away/,
    );
    expect(events).toEqual([]);
    expect(existsSync(worktree)).toBe(false);
    bring.mockImplementationOnce(async () => {
      mkdirSync(join(ticket_home, 'artifacts'), { recursive: true });
      writeFileSync(join(ticket_home, 'artifacts/plan.html'), 'plan');
      writeFileSync(join(ticket_home, '.arrival-notice'), 'Look in earlier-files.');
    });
    const child = await owner.start(reference, moved_start, invoke);
    expect(await readFile(join(ticket_home, 'artifacts/plan.html'), 'utf8')).toBe('plan');
    expect(child.notice!.text).toBe('Look in earlier-files.');
    // Risk: a message that is out clears a notice that came after it, and the Worker never hears it.
    const heard: string[] = [];
    const out = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const take = async (content: MessageContent) => {
      heard.push(content.map((part) => ('text' in part ? part.text : '')).join(''));
      await out[heard.length - 1]?.promise;
    };
    Object.assign(child.native, {
      async write_prompt(_turn: unknown, content: MessageContent) {
        await take(content);
        return new BackendPromptAccepted({ composed_content_delivered: true });
      },
      async steer(_turn: unknown, content: MessageContent) {
        await take(content);
        return new BackendSteerAccepted();
      },
    });
    const send = (kind: 'write_prompt' | 'steer', text: string) =>
      dispatch_command(
        {
          incarnation: 'inc',
          state: new MachineChildState(),
          native_children: owner,
        } as unknown as MachineCommandDependencies,
        {
          command_id: text,
          child: reference,
          turn: { conversation_id: 'conversation', turn_number: 1 },
          operation: kind,
          arguments: {
            kind,
            content: [{ text }],
            sender_content: [{ text }],
            sender_label: null,
            sender_message_count: 1,
          },
        } as unknown as ChildCommand,
        new Map(),
        {} as MachineCommandWork,
        () => {},
      );
    const notice_path = join(ticket_home, '.arrival-notice');
    const saved = async () => (existsSync(notice_path) ? readFile(notice_path, 'utf8') : null);
    const first = send('write_prompt', 'first');
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    await owner.tell_worker(ticket_id, 'Repository one.');
    out[0]!.resolve();
    await first;
    await vi.waitFor(async () => expect(await saved()).toBe('Repository one.'));
    const second = send('steer', 'second');
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    await owner.tell_worker(ticket_id, 'Repository two.');
    out[1]!.resolve();
    await second;
    await vi.waitFor(async () => expect(await saved()).toBe('Repository two.'));
    await send('write_prompt', 'third');
    await vi.waitFor(async () => expect(await saved()).toBeNull());
    await send('write_prompt', 'fourth');
    expect(heard).toEqual([
      'Look in earlier-files.\n\nfirst',
      'Repository one.\n\nsecond',
      'Repository two.\n\nthird',
      'fourth',
    ]);
    expect(reported).toEqual([
      { notice_text: 'Look in earlier-files.' },
      { notice_text: 'Repository one.' },
      { notice_text: 'Repository two.' },
    ]);
    // Risk: a Reviewer that starts during an add downloads it again inside the lock that every start
    // needs, and the running Worker never hears of the repository.
    const before_adds = events.splice(0);
    const further: { name: string; repository_url: string; default_branch: string }[] = [];
    const added = (name: string) =>
      answer_ticket_code(
        {
          ticket_id,
          operation: 'prepare',
          repository: { ...managed_start.workspace_repository!, further },
          notice: added_repository_notice(name),
        },
        new AbortController().signal,
        {
          ticket_folders: paths.ticket_folders,
          workspace_lock: options.workspace_lock,
          workspace: { git_execution: options.workspace_git },
          tell_worker: (id, words) => owner.tell_worker(id, words),
        },
      );
    const review = async (conversation_id: string) => {
      const reviewer = { ...reference, child_id: conversation_id, conversation_id };
      const materials = managed_start.resolved_start.role_materials!;
      await owner.start(
        reviewer,
        {
          ...managed_start,
          workspace_repository: { ...managed_start.workspace_repository!, further: [...further] },
          resolved_start: {
            ...managed_start.resolved_start,
            conversation_id,
            role_materials: {
              ...materials,
              identity_environment_variables: [
                ...materials.identity_environment_variables!,
                ['PLAN_ACTOR', 'reviewer'],
              ],
            },
          },
        },
        () => {},
      );
      await owner.stop_child(reviewer, () => {});
      owner.retire(reviewer);
    };
    for (const first of ['add', 'review'] as const) {
      const name = `during-${first}`;
      further.push({ name, repository_url: remote, default_branch: 'main' });
      gate = join(root, `gate-${name}`);
      switches.length = 0;
      const begin = { add: () => added(name), review: () => review(name) };
      const one = begin[first]();
      await vi.waitFor(() => expect(switches).toHaveLength(1), 5_000);
      const other = begin[first === 'add' ? 'review' : 'add']();
      // Long enough for a second download to begin. It would wait at the gate too.
      await new Promise((resolve) => setTimeout(resolve, 500));
      writeFileSync(gate, '');
      const results = await Promise.all([one, other]);
      gate = null;
      expect(results[first === 'add' ? 0 : 1]).toMatchObject({ error: null });
      expect(switches).toEqual([{ locked: false }]);
      expect(await readFile(join(ticket_home, name, 'README.md'), 'utf8')).toBe('hello\n');
      expect(await saved()).toBe(added_repository_notice(name));
      await send('write_prompt', name);
      expect(heard.at(-1)).toBe(`${added_repository_notice(name)}\n\n${name}`);
      await vi.waitFor(async () => expect(await saved()).toBeNull());
    }
    events.splice(0, events.length, ...before_adds);
    const cloned = child.localized_start;
    expect(events).toEqual(
      process.platform === 'linux'
        ? ['transport', 'registered', 'admitted', 'thread']
        : ['registered', 'admitted', 'transport', 'thread'],
    );
    await owner.stop_child(reference, () => {});
    expect(bring.mock.calls.map(([id]) => id)).toEqual([ticket_id, ticket_id]);
    owner.retire(reference);
    // Nobody could check the starting branch before the move, and it is gone. A moved Ticket
    // starts from the default branch, and its Worker hears that after the other words.
    const elsewhere = start_for('t_c1aned03');
    bring.mockImplementationOnce(async (id) => {
      const home = join(paths.ticket_folders, id);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, '.arrival-notice'), 'Nobody could check them.');
    });
    const on_default = await owner.start(
      reference,
      {
        ...elsewhere,
        bring_ticket_files: true,
        move_id: 'move-1',
        workspace_repository: { ...elsewhere.workspace_repository!, starting_branch: 'gone' },
      },
      invoke,
    );
    expect(on_default.notice!.text).toMatch(/^Nobody could check them\.\n\nBranch gone is not on/);
    await owner.stop_child(reference, () => {});
    expect(cloned.workspace_folder).toBe(join(paths.ticket_folders, 't_c1aned01'));
    expect(existsSync(join(worktree, 'README.md'))).toBe(true);
    expect(existsSync(join(paths.workspace, 'projects'))).toBe(false);
    const folder = cloned.workspace_folder;
    mkdirSync(join(folder, 'logs'), { recursive: true });
    mkdirSync(join(folder, 'artifacts'), { recursive: true });
    writeFileSync(join(folder, 'logs', 'keep.md'), 'log');
    writeFileSync(join(folder, 'artifacts', 'evidence.md'), 'artifact');
    const lifecycle = new Map([[ticket_id, { ticket_id, done_at: 1, deleted: false }]]);
    const cleanup_options = {
      git_execution: options.workspace_git,
      snapshot_ticket_scratch: (id: string) => snapshot_ticket_scratch(id, root),
      prune_ticket_scratch: (id: string, names: readonly string[]) =>
        prune_ticket_scratch(id, names, root),
    };
    const session_paths = [
      join(root, '.codex', 'sessions', 'rollout.jsonl'),
      join(root, '.claude', 'projects', 'ticket', 'session.jsonl'),
      join(root, '.gemini', 'antigravity-cli', 'conversations', 'session.db'),
      join(root, '.gemini', 'antigravity-cli', 'brain', 'session', 'memory'),
    ];
    for (const path of session_paths) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'session data');
    }
    const scratch = join(root, '.pw', `${ticket_id}-123456`);
    mkdirSync(join(root, '.pw'), { mode: 0o700 });
    const branch = (await git(worktree, ['branch', '--show-current'])).stdout.trim();
    expect(branch).toContain(ticket_id);
    for (const cleanup_at of [2, 1 + RETENTION_SECONDS]) {
      mkdirSync(scratch);
      writeFileSync(join(worktree, 'ignored-output'), 'build output');
      const cleaned = await cleanup_local_workspaces(
        paths.ticket_folders,
        lifecycle,
        cleanup_at,
        cleanup_options,
      );
      expect(cleaned.removed, JSON.stringify(cleaned.skipped)).toContain(
        cleanup_at === 2 ? worktree : folder,
      );
      expect(existsSync(scratch)).toBe(false);
      for (const path of session_paths) expect(await readFile(path, 'utf8')).toBe('session data');
      expect(existsSync(worktree)).toBe(false);
      expect(existsSync(join(folder, 'logs', 'keep.md'))).toBe(true);
      expect(existsSync(join(folder, 'artifacts', 'evidence.md'))).toBe(cleanup_at === 2);
      const resumed = await localize_start(
        { ...managed_start, vendor_session_cursor: 'same-session' },
        reference,
        'capability',
        root,
        options,
      );
      expect(resumed.workspace_folder).toBe(folder);
      expect((await git(worktree, ['branch', '--show-current'])).stdout.trim()).toBe(branch);
      expect(existsSync(join(worktree, 'README.md'))).toBe(true);
    }
  } finally {
    children.seal();
    await children.settled();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

// Gap: every earlier start carries a Ticket identity. A Chief or Manager start must find its own
// home, on the server's folders or the machine's, without any Ticket step or Worker setting.
// Reuse the synthetic native options without a provider, listener, or Git child.
test('the Chief and a Manager start in their own homes, with no Ticket step or Worker identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-supervisor-launch-'));
  try {
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    const start = (identity: [string, string][]): StartRun => ({
      canonical_skill_snapshot: { required_skill_names: [], sources: [] },
      resolved_start: {
        conversation_id: reference.conversation_id,
        backend_key: 'claude',
        model: 'test',
        reasoning_effort: null,
        access: 'full',
        workspace_folder: '/server/data/files/chief',
        workspace_path_policy: 'home_relative',
        role_materials: { role_text: 'role', identity_environment_variables: identity },
      },
      workspace_home_relative: 'server/data/files/chief',
    });
    const localize = (paths: ExecutorPaths, input: StartRun) => {
      const options = native_fixture_options({
        paths,
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
        snapshot_directory: root,
        factory: () => () => {
          throw new Error('No native process belongs to localization');
        },
        on_failure: (error) => {
          throw error;
        },
      });
      return localize_start(input, reference, 'capability', root, {
        ...options,
        event_sink: () => ({ async report() {} }),
      }).then((localized) => ({ localized }));
    };
    const manager = start([
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_one'],
    ]);

    const own = new ExecutorPaths(join(root, 'machine'));
    const { localized: remote } = await localize(own, { ...manager, manager_frame: 'Grow ferns.' });
    const home = join(root, 'machine', 'managers', 'm_one');
    expect(remote.workspace_folder).toBe(home);
    expect((await stat(join(home, 'artifacts'))).isDirectory()).toBe(true);
    expect(existsSync(join(home, 'logs'))).toBe(true);
    expect(await readFile(join(home, 'CLAUDE.md'), 'utf8')).toMatch(
      /^# Your home\n\n## What this Manager is for\n[\s\S]*\nGrow ferns\.\n\nYou are a Manager/,
    );
    // A home that got its frame in the first start still gets the starter rules.
    expect(existsSync(join(home, 'rules', 'start-rules.md'))).toBe(true);
    expect(remote.role_materials!.role_text).toBe(
      `role\nThe repositories on this machine are under ${root}.`,
    );
    const environment = new Map(remote.role_materials!.identity_environment_variables);
    expect(environment.has('PLAN_TICKET_ARTIFACTS_DIR')).toBe(false);
    expect(environment.get('PLAN_MANAGER_ID')).toBe('m_one');
    expect(worker_ticket_id(remote)).toBeNull();
    // This start runs another agent, and its shell can start Cline too.
    expect(environment.get('CLINE_SESSION_BACKEND_MODE')).toBe('local');

    const away_file = join(home, 'AGENTS.md');
    const original = await readFile(away_file, 'utf8');
    expect(original).toContain('## logs/');
    await localize(own, manager);
    expect(await readFile(away_file, 'utf8')).toBe(original);
    await localize(own, { ...manager, memory_enabled: true });
    expect(await readFile(away_file, 'utf8')).not.toContain('## logs/');
    await localize(own, { ...manager, memory_enabled: false });
    expect(await readFile(away_file, 'utf8')).not.toContain('## logs/');
    writeFileSync(join(home, 'CLAUDE.md'), 'the existing provider workspace');
    writeFileSync(
      join(own.root, 'manager-workspaces.json'),
      JSON.stringify({ m_missing: 'missing-home' }),
    );
    const rebound = new ExecutorPaths(own.root);
    const replacement = {
      ...start([
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_new'],
      ]),
      previous_manager_id: 'm_one',
      vendor_session_cursor: 'existing-provider-session',
    };
    const { localized: continued } = await localize(rebound, replacement);
    expect(continued.workspace_folder).toBe(remote.workspace_folder);
    expect(
      new Map(continued.role_materials!.identity_environment_variables).get('PLAN_MANAGER_ID'),
    ).toBe('m_new');
    expect(await readFile(join(continued.workspace_folder, 'CLAUDE.md'), 'utf8')).toBe(
      'the existing provider workspace',
    );
    expect(existsSync(join(own.managers, 'm_new'))).toBe(false);
    await expect(localize(rebound, manager)).rejects.toThrow('belongs to its replacement identity');
    await expect(
      localize(
        rebound,
        start([
          ['PLAN_ACTOR', 'manager'],
          ['PLAN_MANAGER_ID', 'm_missing'],
        ]),
      ),
    ).rejects.toThrow('Manager home unavailable');
    expect(existsSync(join(own.managers, 'missing-home'))).toBe(false);

    // A former home retains its saved private path, including the former served root.
    const former_files = join(root, 'former-home', 'data', 'files');
    const former_root = join(root, 'former-machine');
    mkdirSync(former_root);
    writeFileSync(
      join(former_root, 'server-folders.json'),
      JSON.stringify({
        tickets: join(former_files, 'tickets'),
        chief: join(former_files, 'chief'),
        managers: join(former_files, 'sprint-items'),
      }),
    );
    const former = new ExecutorPaths(
      former_root,
      launch_server_folders(former_root, HOME_MACHINE_ID, 'https://new-home.invalid'),
    );
    await expect(localize(former, replacement)).rejects.toThrow('Cannot find the workspace');
    expect(existsSync(former.managers)).toBe(false);
    const former_home = join(former_files, 'sprint-items', 'm_one');
    mkdirSync(former_home, { recursive: true });
    writeFileSync(join(former_home, 'CLAUDE.md'), 'former home memory');
    expect((await localize(former, replacement)).localized.workspace_folder).toBe(former_home);
    expect(await readFile(join(former_home, 'CLAUDE.md'), 'utf8')).toBe('former home memory');
    expect(existsSync(join(former.managers, 'm_new'))).toBe(false);
    const fresh = start([
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_fresh'],
    ]);
    expect((await localize(former, fresh)).localized.workspace_folder).toBe(
      join(former_files, 'managers', 'm_fresh'),
    );

    // The server comes back in a new folder. The Manager's session resumes in its old home.
    mkdirSync(join(former_files, 'tickets'), { recursive: true });
    old_server_database(dirname(former_files), { state: 'moved', server_id: 'server' }).close();
    const returned = new ExecutorPaths(
      former_root,
      launch_server_folders(
        former_root,
        HOME_MACHINE_ID,
        join(root, 'former-home-2/data/executor-link/server.sock'),
      ),
    );
    expect((await localize(returned, replacement)).localized.workspace_folder).toBe(former_home);

    const served = join(root, 'data', 'files');
    const shared = new ExecutorPaths(join(root, 'shared'), {
      tickets: join(served, 'tickets'),
      chief: join(served, 'chief'),
      managers: join(served, 'managers'),
    });
    const served_home = join(served, 'managers', 'm_one');
    mkdirSync(served_home, { recursive: true });
    const { localized: local } = await localize(shared, manager);
    expect(local.workspace_folder).toBe(served_home);
    expect((await stat(join(served_home, 'artifacts'))).isDirectory()).toBe(true);
    expect(existsSync(join(served_home, 'logs'))).toBe(true);
    expect(await readFile(join(served_home, 'CLAUDE.md'), 'utf8')).toContain(
      'Your job is in the `panels-manager` skill',
    );
    expect(existsSync(join(served_home, 'rules'))).toBe(true);
    const chief_home = join(served, 'chief');
    const chief_start = start([['PLAN_ACTOR', 'chief']]);
    const { localized: chief } = await localize(shared, chief_start);
    expect(chief.workspace_folder).toBe(chief_home);
    expect(readdirSync(chief_home).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs', 'rules']);
    for (const name of ['CLAUDE.md', 'AGENTS.md'])
      expect(await readFile(join(chief_home, name), 'utf8')).toBe(agent_home_text('chief'));
    // The home is the Chief's after that. A next start writes nothing, also through the link
    // from AGENTS.md to CLAUDE.md that a Chief can choose.
    writeFileSync(join(chief_home, 'CLAUDE.md'), 'my own router');
    rmSync(join(chief_home, 'AGENTS.md'));
    symlinkSync('CLAUDE.md', join(chief_home, 'AGENTS.md'));
    await localize(shared, chief_start);
    expect(await readFile(join(chief_home, 'CLAUDE.md'), 'utf8')).toBe('my own router');
    expect(readlinkSync(join(chief_home, 'AGENTS.md'))).toBe('CLAUDE.md');
    expect(readdirSync(chief_home).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs', 'rules']);
    expect(existsSync(join(served, 'tickets'))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
