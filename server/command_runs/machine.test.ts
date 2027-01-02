/**
 * Real processes on this host: a run prepares the Ticket workspace, runs under the Worker
 * supervisor, keeps a run record, and reports one result. A run never stops the Ticket's Worker.
 */
import { createHash } from 'node:crypto';
import { FilesService } from '../executor/machine/files.ts';
import { OutboxStore } from '../executor/machine/storage/outbox.ts';
import { MachineArtifactSync } from '../executor/machine/transport/artifact_sync.ts';
import {
  add_arrival_notice,
  read_arrival_notice,
  save_arrival_notice,
} from '../executor/machine/transport/ticket_file_arrival.ts';
import type { TicketMove } from '../executor/machine/transport/ticket_file_arrival.ts';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FifoLock } from '../conversation/runtime/state.ts';
import type { MachineOutputEntry } from '../executor/machine/runner/command_contracts.ts';
import {
  ChildProcesses,
  OneShotChildren,
  spawn_owned_process,
} from '../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../lifecycle/owned_processes.ts';
import { git } from '../ticket_workspaces/filesystem/shared.ts';
import { uncontained_worker_supervision } from '../drivers/testing/uncontained_supervision.ts';
import type { WorkerSupervisionRuntime } from '../worker_supervision/index.ts';
import { WorkerSupervisor } from '../worker_supervision/index.ts';
import { RECORD_ROOT_ENV } from '../worker_supervision/config.ts';
import * as records from '../worker_supervision/records.ts';
import { AgentGateway } from '../executor/machine/ipc/gateway.ts';
import type { GatewayOptions } from '../executor/machine/ipc/contracts.ts';
import type { ServiceCall } from '../executor/wire.generated.ts';
import type { CommandRunCredentialRead, CommandRunEnded, CommandRunRequest } from './contracts.ts';
import { MachineCommandRuns } from './machine.ts';
import { NEAR_DOOR } from '../connections/testing/near_door.ts';

const ticket = 't_cmdrun01';
let root: string;
let processes: ChildProcesses;
let children: OneShotChildren;
let runtime: WorkerSupervisionRuntime;
vi.mock('../worker_supervision/config.ts', async (original) => ({
  ...(await original<typeof import('../worker_supervision/config.ts')>()),
  UNSENT_KILL_REPEAT_SECONDS: 0.05,
}));

/** Real processes, git and supervision are slower on a shared CI runner. */
const TIMEOUT_MS = 60_000;
let published: { entry: MachineOutputEntry; owner: unknown }[];
let marked: string[];
let runs: MachineCommandRuns;
const environment = (): Record<string, string> => {
  const copy: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined) copy[name] = value;
  // A secret that machine code holds must not reach the command.
  copy.REGULAR_STAFF_DB_PATH = join(root, 'secret.sqlite3');
  return copy;
};
const bring = vi.fn(async (_ticket_id: string, _move: TicketMove, _signal: AbortSignal) => {});
function make_runs(): MachineCommandRuns {
  return new MachineCommandRuns({
    ticket_folders: join(root, 'tickets'),
    executor_root: join(root, 'executor'),
    supervision_root: join(root, 'supervision'),
    mirror_root: join(root, 'mirrors'),
    workspace_lock: new FifoLock(),
    workspace_git: { children, environment: environment() },
    supervision: runtime,
    child_processes: processes,
    publication: {
      add: async (entry, options) => {
        published.push({ entry, owner: options?.owner });
      },
    },
    mark_published: async (command_id) => {
      marked.push(command_id);
    },
    now_ms: () => Date.now(),
    bring_ticket_files: (...args) => bring(...args),
    tell_worker: (ticket_id, words) => add_arrival_notice(join(root, 'tickets', ticket_id), words),
  });
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-runs-')));
  // A run makes its temporary folder in the home folder.
  vi.stubEnv('HOME', join(root, 'home'));
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'supervision'), { mode: 0o700 });
  processes = new ChildProcesses();
  children = new OneShotChildren(processes);
  // Containment needs cgroup delegation, which a CI runner lacks. Custody is the same without it.
  runtime = uncontained_worker_supervision(children);
  published = [];
  marked = [];
  runs = make_runs();
});
afterEach(async () => {
  await runs.stop_all({ deadline: performance.now() / 1000 + 10 });
  await runtime.close();
  children.seal();
  processes.seal();
  await children.settled();
  await processes.settled();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
}, TIMEOUT_MS);
async function run_git(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args, {
    git_execution: { children, environment: process.env },
    checkout_asks_first: false,
  });
  expect(result.returncode, result.stderr).toBe(0);
  return result.stdout.trim();
}
/** A bare origin with one commit on main. */
async function origin(): Promise<string> {
  const remote = join(root, 'origin.git'),
    project = join(root, 'project');
  mkdirSync(remote);
  mkdirSync(project);
  await run_git(remote, ['init', '--bare', '-b', 'main']);
  await run_git(project, ['init', '-b', 'main']);
  await run_git(project, ['config', 'user.email', 'proof@example.test']);
  await run_git(project, ['config', 'user.name', 'Synthetic proof']);
  await run_git(project, ['commit', '--allow-empty', '-m', 'first']);
  await run_git(project, ['remote', 'add', 'origin', remote]);
  await run_git(project, ['push', 'origin', 'main']);
  return remote;
}
function request(attempt_id: string, command_text: string, extra: Partial<CommandRunRequest> = {}) {
  return {
    attempt_id,
    ticket_id: ticket,
    command_text,
    time_limit_seconds: 30,
    context: { stage: 'build', answers: { colour: 'blue' } },
    workspace_repository: null,
    ...extra,
  } satisfies CommandRunRequest;
}
async function ended(attempt_id: string): Promise<CommandRunEnded> {
  await runs.settled();
  const entry = published.find(
    (item) => item.entry.submission_id === `command_run_ended_${attempt_id}`,
  );
  expect(entry, `no result for ${attempt_id}`).toBeDefined();
  return entry!.entry.payload as unknown as CommandRunEnded;
}
/** A stop before the process exists sends no kill, and a run makes its output file before that. */
async function printed(attempt_id: string): Promise<void> {
  const output = join(root, 'tickets', ticket, 'artifacts/command-runs', attempt_id, 'output.md');
  while (!existsSync(output) || readFileSync(output, 'utf8') !== 'started\n')
    await new Promise((resolve) => setTimeout(resolve, 20));
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Risk: a run shares its Ticket with a Worker. Supervisor records are keyed by Ticket for Workers,
// so a run keyed the same way would stop the Worker.
test(
  'a run on a Ticket with a live Worker reports facts and leaves the Worker running',
  async () => {
    const remote = await origin();
    const worker_env = { ...environment(), [RECORD_ROOT_ENV]: join(root, 'supervision') };
    const folder = join(root, 'tickets', ticket);
    mkdirSync(folder, { recursive: true });
    const worker = await WorkerSupervisor.create(worker_env, folder, {
      runtime,
      conversation_id: 'worker-conversation',
      worker_ticket_id: ticket,
    });
    let worker_process: OwnedProcess | null = null;
    let registration: Promise<void> = Promise.resolve();
    worker_process = await spawn_owned_process(worker.argv(['sleep', '60']), {
      child_processes: processes,
      environment: worker.environment,
      working_directory: folder,
      close_stdin: true,
      on_created: (created) => {
        if (created.child.pid !== undefined) registration = worker.spawned(created.child.pid);
      },
    });
    await registration;
    const worker_pid = worker_process.child.pid!;
    await worker.started(worker_pid);

    const script = [
      'echo "# Done"',
      'printf "\\033[31ma warning\\033[0m\\n" >&2',
      'printf "%s\\n" "$REGULAR_STAFF_COMMAND_CONTEXT" > "$TMPDIR_PROOF/context-path"',
      'env > "$TMPDIR_PROOF/env"',
      'git -c user.email=a@b.test -c user.name=Proof commit -q --allow-empty -m moved',
      'exit 3',
    ].join('\n');
    mkdirSync(join(root, 'proof'));
    // The Ticket moved here. Without its files the command does not run, and a rerun can.
    const moved = {
      bring_ticket_files: true,
      move_id: 'move-1',
      move_note: 'Look at the branch.',
    };
    bring.mockRejectedValueOnce(new Error('home is away'));
    runs.begin(runs.admit('cmd-0', request('a_zero', 'true', moved))!);
    expect(await ended('a_zero')).toMatchObject({
      ending: 'failed',
      detail: expect.stringContaining('home is away'),
    });
    expect(existsSync(join(folder, 'artifacts/command-runs/a_zero/log.txt'))).toBe(false);
    // The files come before the run record, so no later arrival takes the results away.
    bring.mockImplementationOnce(async (_ticket_id, { move_id, move_note: note }) => {
      expect([move_id, note]).toEqual(['move-1', 'Look at the branch.']);
      expect(existsSync(join(folder, 'artifacts/command-runs/a_one'))).toBe(false);
      await save_arrival_notice(folder, note);
    });
    published.length = marked.length = 0;
    const run = runs.admit(
      'cmd-1',
      request('a_one', `TMPDIR_PROOF=${join(root, 'proof')}\n${script}`, {
        ...moved,
        workspace_repository: {
          repository_url: remote,
          default_branch: 'main',
          starting_branch: 'gone',
        },
      }),
    )!;
    expect(runs.admit('cmd-1', request('a_one', 'true'))).toBeNull();
    runs.begin(run);
    const result = await ended('a_one');

    expect(result).toMatchObject({
      attempt_id: 'a_one',
      ticket_id: ticket,
      ending: 'exited',
      exit_status: 3,
      output: '# Done\n',
      output_too_large: false,
      log_tail: 'a warning',
      checkout_changed: true,
      run_record: 'command-runs/a_one',
      detail: null,
    });
    expect(published).toHaveLength(1);
    expect(published[0]!.entry).toMatchObject({
      conversation_id: 'command-run-a_one',
      kind: 'command_run_ended',
    });
    expect(published[0]!.owner).toEqual({ kind: 'ticket', id: ticket });
    expect(marked).toEqual(['cmd-1']);

    // The next Worker hears what the home and this machine know about the move.
    expect(await read_arrival_notice(folder)).toMatch(
      /^Look at the branch\.\n\nBranch gone is not on origin/,
    );
    const record_folder = join(folder, 'artifacts', 'command-runs', 'a_one');
    const record = JSON.parse(readFileSync(join(record_folder, 'run.json'), 'utf8'));
    expect(record).toMatchObject({
      command_text: expect.stringContaining('exit 3'),
      ending: 'exited',
      exit_status: 3,
      checkout_changed: true,
    });
    expect(record.head_at_start).toMatch(/^[0-9a-f]{40}$/);
    expect(record.head_at_end).not.toBe(record.head_at_start);
    expect(readFileSync(join(record_folder, 'output.md'), 'utf8')).toBe('# Done\n');
    expect(readFileSync(join(record_folder, 'log.txt'), 'utf8')).toBe(
      '\u001b[31ma warning\u001b[0m\n',
    );
    const context_path = readFileSync(join(root, 'proof', 'context-path'), 'utf8').trim();
    expect(context_path).toBe(join(record_folder, 'context.json'));
    expect(JSON.parse(readFileSync(context_path, 'utf8'))).toEqual({
      stage: 'build',
      answers: { colour: 'blue' },
      ticket_id: ticket,
      attempt_id: 'a_one',
      worktree: join(folder, 'worktree'),
      artifacts: join(folder, 'artifacts'),
      run_record: record_folder,
    });
    const command_env = readFileSync(join(root, 'proof', 'env'), 'utf8');
    expect(command_env).toContain('REGULAR_STAFF_EXECUTOR_CHILD_ID=command-run-a_one\n');
    expect(command_env).not.toContain('REGULAR_STAFF_DB_PATH');
    expect(command_env).toContain(`TMPDIR=${join(root, 'home', '.pw', `${ticket}_run-`)}`);
    expect(command_env).toContain(`PLAN_TICKET_ID=${ticket}\n`);
    expect(command_env).toContain('REGULAR_STAFF_ACTOR=worker\n');
    expect(command_env).not.toContain('PLAN_LAUNCH_TOKEN=');

    // The Worker's process and its record are untouched.
    expect(alive(worker_pid)).toBe(true);
    const worker_record = await records.read(worker.path);
    expect(worker_record).toMatchObject({
      ticket_id: ticket,
      conversation_id: 'worker-conversation',
    });
    expect(worker_record.state).not.toBe('complete');
    expect(worker_record.processes.map((item) => item.pid)).toContain(worker_pid);
    await worker.stop(async () => {
      await worker_process?.stop();
    });

    // Risk: a move starts a Worker and the command stage that is due. Both ask for the files, and
    // the later one takes what the earlier one wrote. The Worker start is its file step here.
    const store = await OutboxStore.open(
      join(root, 'spool'),
      {
        monotonic: () => performance.now() / 1000,
        now_ns: () => BigInt(Date.now()) * 1_000_000n,
      },
      { deadline: performance.now() / 1000 + 10 },
      () => {},
    );
    const files = new FilesService();
    let count = 0;
    for (const served of [false, true])
      for (const first of ['command', 'worker']) {
        const id = `t_both${++count}`;
        const own = join(root, 'tickets', id);
        const plan = 'plan of the old machine';
        const transfer = {
          list_ticket_files: vi.fn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            const sha256 = createHash('sha256').update(plan).digest('hex');
            const file = { relative_path: 'artifacts/plan.html', sha256, byte_count: plan.length };
            return { files: [{ scope: 'ticket' as const, owner_id: id, ...file }], unsent: [] };
          }),
          download_ticket_file: async (_file: unknown, target: string) =>
            writeFileSync(target, plan),
          confirm_ticket_files: vi.fn(async () => {}),
          list_served_artifacts: async () => ({ files: [], unsent: [] }),
          confirm_home: async () => {},
          upload_ticket_file: async () => {},
          remove_ticket_file: async () => {},
        };
        const make_sync = () =>
          new MachineArtifactSync({
            scope: 'ticket',
            store,
            files,
            transfer,
            owners_root: join(root, 'tickets'),
            now_ns: () => BigInt(Date.now()) * 1_000_000n,
            warn: () => {},
          });
        let sync = make_sync();
        const arrive = (move_id: string, signal = new AbortController().signal) =>
          sync.bring_before_start(id, { move_id, move_note: 'Look.' }, signal, { served });
        bring.mockImplementation((_id, { move_id }, signal) => arrive(move_id, signal));
        const command = () =>
          runs.begin(
            runs.admit(`cmd-${id}`, request(`a_${id}`, 'echo done', { ...moved, ticket_id: id }))!,
          );
        const worker = async () => {
          await arrive('move-1');
          mkdirSync(join(own, 'artifacts'), { recursive: true });
          writeFileSync(join(own, 'artifacts/unsent.txt'), 'the Worker wrote this');
        };
        if (first === 'command') command();
        const working = worker();
        if (first === 'worker') command();
        await working;
        const label = `${first} first, ${served ? 'local' : 'https'}`;
        expect(await ended(`a_${id}`), label).toMatchObject({ ending: 'exited', exit_status: 0 });
        await add_arrival_notice(own, 'Branch gone is not on origin.');
        // Machine code starts again, and the home did not hear of the arrival.
        await sync.stop({ deadline: performance.now() / 1000 + 5 });
        sync = make_sync();
        await arrive('move-1');
        const kept = ['command-runs/a_' + id + '/run.json', 'unsent.txt'];
        for (const file of [...kept, ...(served ? [] : ['plan.html'])])
          expect(existsSync(join(own, 'artifacts', file)), `${label}: ${file}`).toBe(true);
        expect(existsSync(join(own, 'earlier-files')), label).toBe(false);
        expect(await read_arrival_notice(own)).toBe('Look.\n\nBranch gone is not on origin.');
        expect(transfer.list_ticket_files).toHaveBeenCalledTimes(served ? 0 : 1);
        expect(transfer.confirm_ticket_files).toHaveBeenCalledTimes(3);
        // A later move back to this machine is another move.
        await arrive('move-2');
        expect(existsSync(join(own, 'artifacts/unsent.txt')), label).toBe(served);
        expect(await read_arrival_notice(own)).not.toContain('Branch gone');
        await sync.stop({ deadline: performance.now() / 1000 + 5 });
      }
    await files.stop({ deadline: performance.now() / 1000 + 5 });
    await store.stop({ deadline: performance.now() / 1000 + 5 });
  },
  TIMEOUT_MS,
);

// Risk: a command that runs too long or is stopped must end, and say why, without an exit status.
test(
  'a time limit, a stop and a replay after a restart each report why the run ended',
  async () => {
    const slow = runs.admit('cmd-slow', request('a_slow', 'sleep 30', { time_limit_seconds: 1 }))!;
    const stopped = runs.admit('cmd-stop', request('a_stop', 'echo started; sleep 30'))!;
    runs.begin(slow);
    runs.begin(stopped);
    expect(runs.identify(stopped.run_id, stopped.capability)).toEqual({
      ticket_id: ticket,
      attempt_id: 'a_stop',
    });
    expect(runs.identify(stopped.run_id, slow.capability)).toBeNull();
    expect(runs.identify('someone-else', stopped.capability)).toBeNull();
    await printed('a_stop');
    // The kill cannot be sent at first. The run repeats it and says so.
    const unsent = { complete: false, reason: 'cgroup refused the kill', scope: '' };
    const real_stop = WorkerSupervisor.prototype.stop;
    let refuses = true;
    const stop = vi.spyOn(WorkerSupervisor.prototype, 'stop').mockImplementation(async function (
      this: WorkerSupervisor,
      ...input
    ) {
      return refuses ? unsent : real_stop.apply(this, input);
    });
    expect(runs.unkilled()).toEqual([]);
    runs.stop({ attempt_id: 'a_stop', ticket_id: 'another-ticket' });
    runs.stop({ attempt_id: 'a_stop', ticket_id: ticket });
    // The stop takes effect when the start is complete, which can take seconds on a busy runner.
    await vi.waitFor(
      () =>
        expect(runs.unkilled()).toContainEqual({ run_id: stopped.run_id, reason: unsent.reason }),
      20_000,
    );
    refuses = false;
    expect(await ended('a_slow')).toMatchObject({
      ending: 'timed_out',
      exit_status: null,
      detail: 'The command ran past its time limit of 1 seconds.',
    });
    expect(await ended('a_stop')).toMatchObject({
      ending: 'stopped',
      exit_status: null,
      detail: null,
    });
    expect(runs.unkilled()).toEqual([]);
    // A folder that cannot be prepared fails the run. A rerun would meet the same fault.
    const missing = { repository_url: join(root, 'no-repository.git'), default_branch: 'main' };
    const broken = request('a_broken', 'true', { workspace_repository: missing });
    runs.begin(runs.admit('cmd-broken', broken)!);
    expect(await ended('a_broken')).toMatchObject({
      ending: 'failed',
      detail: expect.stringMatching(/^The command could not run: /),
    });
    expect(runs.identify(stopped.run_id, stopped.capability)).toBeNull();

    // Risk: the journal owes a result for a run that machine code lost in a restart.
    await runs.replay('cmd-lost', request('a_lost', 'true'));
    expect(await ended('a_lost')).toMatchObject({
      ending: 'interrupted',
      detail: 'Machine code restarted and found no record of the command.',
      started_at_ms: null,
    });
    // Only the process that refused the run can say that it never started.
    await runs.replay('cmd-refused', request('a_refused', 'true'), 'Machine code is stopping.');
    expect(await ended('a_refused')).toMatchObject({
      ending: 'not_started',
      detail: 'Machine code is stopping.',
    });
    // Risk: a command whose process is gone waits for a cleanup proof that can never come, as on a
    // machine without cgroups. Its result says what is not proven.
    for (const [id, lasting] of [
      ['a_unproven', async () => unsent],
      ['a_unread', () => Promise.reject(new Error('unreadable record'))],
    ] as const) {
      stop.mockImplementation(lasting);
      runs.begin(runs.admit(`cmd-${id}`, request(id, 'echo good'))!);
      expect(await ended(id)).toMatchObject({
        ending: 'exited',
        exit_status: 0,
        output: 'good\n',
        detail: expect.stringMatching(/^Process cleanup is not proven: /),
      });
    }
    stop.mockImplementation(async function (this: WorkerSupervisor, ...input) {
      await real_stop.apply(this, input);
      return unsent;
    });
    runs.begin(runs.admit('cmd-late', request('a_late', 'sleep 30', { time_limit_seconds: 1 }))!);
    const halted = runs.admit('cmd-halted', request('a_halted', 'echo started; sleep 30'))!;
    runs.begin(halted);
    await printed('a_halted');
    runs.stop({ attempt_id: 'a_halted', ticket_id: ticket });
    const note = 'Process cleanup is not proven: cgroup refused the kill';
    expect(await ended('a_halted')).toMatchObject({ ending: 'stopped', detail: note });
    expect(await ended('a_late')).toMatchObject({
      ending: 'timed_out',
      detail: expect.stringContaining(note),
    });
    stop.mockRestore();
    const run = runs.admit('cmd-done', request('a_done', 'echo kept'))!;
    runs.begin(run);
    const first = await ended('a_done');
    published = [];
    // A new process finds the record of the finished run and sends the same facts again.
    const after_restart = make_runs();
    await after_restart.replay('cmd-done', request('a_done', 'echo kept'));
    expect(await ended('a_done')).toEqual(first);
    expect(first.output).toBe('kept\n');
    // A command can damage its own record. The replay still reports, so other results are not held.
    const damaged = join(root, 'tickets', ticket, 'artifacts', 'command-runs', 'a_damaged');
    mkdirSync(damaged, { recursive: true });
    writeFileSync(join(damaged, 'run.json'), '{"ending":');
    await after_restart.replay('cmd-damaged', request('a_damaged', 'true'));
    expect(await ended('a_damaged')).toMatchObject({
      ending: 'interrupted',
      detail: expect.stringMatching(/^The run record could not be read: /),
    });
  },
  TIMEOUT_MS,
);

// Risk: a command prints a key that it read, and its output becomes a proposal body. Only a
// real command, the real CLI and the real gateway prove that the value reaches the command and
// nothing that machine code writes or sends. The home is a stand-in: its checks have their own
// case in `tests/ticket_behavior/command_runs.test.ts`.
test(
  'a command reads a declared key through the CLI, and its run record shows it redacted',
  async () => {
    const value = 'sk-synthetic-7f3a9c2e';
    const reads: CommandRunCredentialRead[] = [];
    const service_calls: ServiceCall[] = [];
    const gateway = new AgentGateway({
      connections: NEAR_DOOR,
      runner: {
        admission_stopped: false,
        authenticate: () => {
          throw new Error('A command run never authenticates as an agent.');
        },
        command_runs: runs,
      } as unknown as GatewayOptions['runner'],
      outbox: {} as GatewayOptions['outbox'],
      presence: {} as GatewayOptions['presence'],
      client: {
        read: async () => {
          throw new Error('A command run never reads as an agent.');
        },
        command_run_credential: async (read) => {
          reads.push(read);
          return value;
        },
        service_call: async (call) => {
          service_calls.push(call);
          return { accounts: [], state: 'done', result: 'three notes' };
        },
      },
      request_exit() {},
      async settle_catalogs() {},
      on_failure(error) {
        throw error;
      },
    });
    await gateway.start(join(root, 'executor', 'run', 'executor.sock'));
    try {
      const cli = `"${process.execPath}" "${join(import.meta.dirname, '../cli/main.ts')}"`;
      // The command compares with a file, so its own text never holds the value.
      const expected = join(root, 'expected-key');
      writeFileSync(expected, value);
      // A stand-in for the background service of an agent program: its name and its arguments.
      const service = join(root, 'service');
      mkdirSync(service);
      for (const program of ['codex', 'claude'])
        symlinkSync(process.execPath, join(service, program));
      for (const first of ['app-server', 'daemon'])
        writeFileSync(
          join(service, first),
          "const { spawnSync } = require('node:child_process');\n" +
            "process.exit(spawnSync('sh', ['-c', process.env.BELOW], { stdio: 'inherit' }).status);\n",
        );
      const below = (args: string, command: string) =>
        `(cd '${service}' && BELOW='${command}' ./${args})`;
      const script = [
        `KEY="$(${cli} credential read reviewer_api)" || exit 9`,
        `[ "$KEY" = "$(cat '${expected}')" ] && echo "the key arrived"`,
        'echo "body: $KEY"',
        'echo "log: $KEY" >&2',
        `echo "pass: $REGULAR_STAFF_EXECUTOR_CAPABILITY" >&2`,
        `echo '{}' | ${cli} service run notes list_notes`,
        `${cli} recap --message "Nearly done"`,
        below('codex app-server --managed-daemon', `${cli} credential read below_codex`),
        below('claude daemon run --origin x', `${cli} credential read below_claude`),
        below(
          'codex app-server --managed-daemon',
          // Without a second command, bash runs the CLI in its own place, with the number `$$`.
          `REGULAR_STAFF_EXECUTOR_PROCESS=$$ ${cli} credential read agent_below; true`,
        ),
        `sh -c '${cli} credential read only_text; true' app-server --managed-daemon`,
        'exit 0',
      ].join('\n');
      const run = runs.admit('cmd-key', request('a_key', script))!;
      runs.begin(run);
      const result = await ended('a_key');

      expect(reads).toEqual([
        { attempt_id: 'a_key', ticket_id: ticket, name: 'reviewer_api', field: null },
        { attempt_id: 'a_key', ticket_id: ticket, name: 'agent_below', field: null },
        { attempt_id: 'a_key', ticket_id: ticket, name: 'only_text', field: null },
      ]);
      expect(result).toMatchObject({
        ending: 'exited',
        exit_status: 0,
        output:
          'the key arrived\nbody: [redacted:reviewer_api]\n"three notes"\nrecap written\n[redacted:reviewer_api][redacted:reviewer_api]',
      });
      expect(service_calls).toMatchObject([
        {
          child: null,
          command_run: { attempt_id: 'a_key', ticket_id: ticket },
          path: '/api/connections/run',
          body: { account: 'notes', tool: 'list_notes' },
        },
        {
          child: null,
          command_run: { attempt_id: 'a_key', ticket_id: ticket },
          body: { method: 'PATCH', path: `/api/tickets/${ticket}`, body: { recap: 'Nearly done' } },
        },
      ]);
      const record_folder = join(root, 'tickets', ticket, 'artifacts', 'command-runs', 'a_key');
      const log = readFileSync(join(record_folder, 'log.txt'), 'utf8');
      expect(log).toContain('log: [redacted:reviewer_api]\n');
      expect(log).toContain('pass: [redacted:run pass]\n');
      for (const service of ['Codex', 'Claude'])
        expect(log).toContain(`This terminal runs in a shared ${service} server`);

      for (const name of ['output.md', 'log.txt', 'run.json', 'context.json'])
        expect(readFileSync(join(record_folder, name), 'utf8')).not.toContain(value);
      expect(JSON.stringify(published)).not.toContain(value);
    } finally {
      await gateway.stop({ deadline: performance.now() / 1000 + 5 });
    }
  },
  TIMEOUT_MS,
);
