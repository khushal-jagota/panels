/** Synthetic journals and native contracts prove custody without a service manager or cgroup host. */
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  chmod,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Deferred } from '../core/deferred.ts';
import { WorkerScratch } from '../conversation/worker_scratch.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import {
  WorkerSupervisor,
  WorkerSupervisionRuntime,
  cleanup_uncertainties,
  delete_finished_records,
  inspect_record,
  repeat_open_cleanups,
  stop_record,
  reconcile,
} from './index.ts';
import { prepare_launch } from './launch.ts';
import * as records from './records.ts';
import type {
  CgroupIdentity,
  WorkerCgroupPrimitives,
  WorkerProcess,
  WorkerProcessPrimitives,
  WorkerProcessRecord,
} from './contracts.ts';

// A short native stop limit: a native stop that never settles expires in 0.2 s, not the real 4 s.
vi.mock('./config.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./config.ts')>()),
  NATIVE_STOP_SECONDS: 0.2,
}));

const folder = vi.hoisted(() => ({ listed: null as string[] | null }));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (...args: unknown[]) =>
      folder.listed ? Promise.resolve(folder.listed) : Reflect.apply(actual.readdir, null, args),
  };
});

const directories: string[] = [],
  runtimes: WorkerSupervisionRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
  vi.restoreAllMocks();
});
const process_record = (pid: number, birth = 'birth', parent = 1): WorkerProcess => ({
  pid,
  birth,
  parent,
  group: pid,
  session: pid,
  zombie: false,
});
class Native implements WorkerProcessPrimitives {
  owns_isolated_session_members = false;
  requires_containment = false;
  table = new Map<number, WorkerProcess>([[process.pid, process_record(process.pid, 'owner')]]);
  signals: [number, number][] = [];
  fail = false;
  worker_identity = vi.fn<NonNullable<WorkerProcessPrimitives['worker_identity']>>(() => null);
  prepared: { lower_priority: boolean }[] = [];
  on_signal: ((pid: number, signal: number) => void) | undefined;
  async host_boot() {
    return { host: 'host', boot: 'boot' };
  }
  async snapshot() {
    if (this.fail) throw new Error('inventory unavailable');
    return new Map(this.table);
  }
  async is_absent(recorded: WorkerProcess) {
    const current = this.table.get(recorded.pid);
    return current === undefined || current.birth !== recorded.birth || current.zombie;
  }
  async signal(recorded: WorkerProcess, signum: number) {
    this.signals.push([recorded.pid, signum]);
    this.on_signal?.(recorded.pid, signum);
    return true;
  }
  prepare_launch(options: { lower_priority: boolean }) {
    this.prepared.push(options);
  }
}
class Cgroups implements WorkerCgroupPrimitives {
  identity: CgroupIdentity = {
    path: '/synthetic/panels-worker-' + '1'.repeat(32),
    inode: 9007199254740993n,
    root_device: 18446744073709551001n,
    root_inode: 9007199254740995n,
  };
  populated = true;
  pids: number[] = [];
  removed = 0;
  on_join: (() => Promise<void>) | undefined;
  async create() {
    return this.identity;
  }
  async join() {
    await this.on_join?.();
  }
  async kill() {
    this.populated = false;
  }
  async empty() {
    return !this.populated;
  }
  async members() {
    return this.pids;
  }
  async remove() {
    this.removed += 1;
  }
}
async function setup(
  options: {
    cgroups?: WorkerCgroupPrimitives;
    clock?: () => number;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'worker-custody-'));
  directories.push(root);
  const native = new Native();
  const runtime = new WorkerSupervisionRuntime({ primitives: native, ...options });
  runtimes.push(runtime);
  const path = join(root, '1'.repeat(32) + '.json');
  const record: WorkerProcessRecord = {
    version: 1,
    ticket_id: 'ticket',
    host: 'host',
    boot: 'boot',
    root: process_record(20),
    processes: [process_record(20)],
    state: 'running',
    isolated: true,
  };
  const environment = {
    PLAN_TICKET_ID: 'ticket',
    PLAN_CONVERSATION_ID: 'conversation',
    PLAN_WORKER_PROCESS_ROOT: root,
  };
  const worker = { runtime, conversation_id: 'conversation', worker_ticket_id: 'ticket' };
  const agent = (conversation_id: string) => ({ runtime, conversation_id, worker_ticket_id: null });
  return { root, path, record, environment, native, runtime, worker, agent };
}

test('journals reject nonprivate files and invalid process evidence before signals', async () => {
  const f = await setup();
  await records.write(f.path, f.record);
  const bytes = await readFile(f.path, 'utf8');
  const other = await setup();
  await chmod(f.path, 0o644);
  await expect(WorkerSupervisor.create(f.environment, f.root, other.worker)).rejects.toThrow(
    f.path,
  );
  await writeFile(f.path, '{');
  other.native.table.set(20, process_record(20));
  other.native.worker_identity.mockReturnValue({ ticket_id: 'ticket' });
  await expect(WorkerSupervisor.create(f.environment, f.root, other.worker)).rejects.toThrow(
    'PID 20',
  );
  other.native.worker_identity.mockReturnValue({});
  await expect(WorkerSupervisor.create(f.environment, f.root, other.worker)).rejects.toThrow(
    'PID 20',
  );
  for (const [actor, key] of [
    ['manager', 'manager:m_one'],
    ['chief', 'chief'],
  ]) {
    const env = { ...f.environment, PLAN_ACTOR: actor, PLAN_MANAGER_ID: 'm_one' };
    other.native.worker_identity.mockReturnValue({ agent_key: key });
    await expect(WorkerSupervisor.create(env, f.root, other.agent('same'))).rejects.toThrow(
      'agent PID 20',
    );
    const unrelated = await WorkerSupervisor.create(f.environment, f.root, other.worker);
    await unrelated.cancel_unspawned();
  }
  other.native.worker_identity.mockReturnValue({ ticket_id: 'another' });
  const started = await WorkerSupervisor.create(f.environment, f.root, other.worker);
  await started.cancel_unspawned();
  await writeFile(f.path, bytes);
  await chmod(f.path, 0o600);
  await records.read_for_cleanup(f.path, f.runtime);
  await chmod(f.path, 0o644);
  await expect(records.read(f.path)).rejects.toThrow('private and owned');
  await expect(WorkerSupervisor.create(f.environment, f.root, f.worker)).rejects.toThrow(f.path);
  await chmod(f.path, 0o600);
  await writeFile(f.path, bytes.replace('"pid": 20', '"pid": -20'));
  expect((await stop_record(f.path, { runtime: f.runtime })).complete).toBe(false);
  expect(f.native.signals).toEqual([]);
});

test('revocation blocks bootstrap and pending custody prevents a second launch for the same Ticket', async () => {
  const f = await setup();
  await expect(WorkerSupervisor.create({}, f.root, f.worker)).rejects.toThrow('root is missing');
  const worker = await WorkerSupervisor.create(f.environment, f.root, f.worker);
  await expect(WorkerSupervisor.create(f.environment, f.root, f.worker)).rejects.toThrow(
    'Ticket already has retained Worker process custody',
  );
  await worker.cancel_unspawned();
  await expect(prepare_launch(worker.path, f.runtime)).rejects.toThrow(
    'revoked before backend execution',
  );
  expect(f.native.prepared).toEqual([]);
  expect(await records.read(worker.path)).toMatchObject({
    state: 'complete',
    launch_revoked: true,
    root: null,
  });
});

test('another conversation is keyed by itself, never stops a Worker, and keeps its priority', async () => {
  const f = await setup();
  const worker = await WorkerSupervisor.create(f.environment, f.root, f.worker);
  const [chief, manager] = await Promise.all([
    WorkerSupervisor.create(f.environment, f.root, f.agent('chief')),
    WorkerSupervisor.create(f.environment, f.root, f.agent('manager')),
  ]);
  expect(await records.read(chief.path)).toMatchObject({
    ticket_id: '',
    conversation_id: 'chief',
    worker_priority: false,
  });
  const names = [worker.path, manager.path, chief.path, f.path].map((path) => basename(path));
  expect(records.record_paths(f.root, names, { runtime: f.runtime, ticket_id: '' })).toEqual(
    [manager.path, chief.path, f.path].sort(),
  );
  expect(records.record_paths(f.root, names, { runtime: f.runtime, ticket_id: 'ticket' })).toEqual(
    [worker.path, f.path].sort(),
  );
  await expect(WorkerSupervisor.create(f.environment, f.root, f.agent('chief'))).rejects.toThrow(
    'Conversation already has retained agent process custody',
  );
  await prepare_launch(manager.path, f.runtime);
  expect(f.native.prepared).toEqual([{ lower_priority: false }]);
  await records.write(chief.path, { ...f.record, ticket_id: '', conversation_id: 'chief' });
  f.native.table.set(20, process_record(20));
  f.native.on_signal = (pid) => f.native.table.delete(pid);
  await WorkerSupervisor.create(f.environment, f.root, f.agent('chief'));
  expect(f.native.signals).toEqual([[20, 15]]);
  expect((await records.read(chief.path)).state).toBe('complete');
  const untouched = await records.read(worker.path);
  expect(untouched).toMatchObject({ ticket_id: 'ticket', state: 'pending', worker_priority: true });
  expect(untouched.launch_revoked).toBeUndefined();
  // The record of a command run names no source incarnation. It is no leftover while the run lives.
  const run = { ticket_id: '', conversation_id: 'run', source_child_id: 'run' };
  await records.write(manager.path, { ...f.record, ...run });
  f.native.table.set(20, process_record(20));
  const listed = async (live: string) =>
    (
      await cleanup_uncertainties(f.root, {
        runtime: f.runtime,
        live: ({ child_id }) => child_id === live,
      })
    ).map((row) => row.conversation_id);
  expect(await listed('run')).not.toContain('run');
  expect(await listed('another')).toContain('run');
});

// Risk: a deleted record is the only proof that an agent ended, and its Ticket never starts again.
test('only an old finished record with a proven stop is deleted, and a start survives a missing file', async () => {
  const f = await setup();
  const names = ['stopped', 'other_conversation', 'unproven', 'recent', 'running', 'killed'];
  const path = (id: string) => join(f.root, String(names.indexOf(id)).padStart(32, '0') + '.json');
  const source = (id: string) => ({
    executor_incarnation: 'inc',
    child_id: id,
    conversation_id: id,
  });
  const now_ms = Date.now();
  for (const id of names) {
    await records.write(path(id), {
      ...f.record,
      state: id === 'running' ? 'running' : id === 'killed' ? 'not_proven' : 'complete',
      ...(id === 'killed' ? { killed: true } : {}),
      conversation_id: id,
      source_child_id: id,
      source_incarnation: 'inc',
    });
    await records.locked(path(id), f.runtime.clock() + 5, async () => {});
    const at = now_ms / 1000 - (id === 'recent' ? 6 : 8) * 24 * 60 * 60;
    await utimes(path(id), at, at);
  }
  const ended = names
    .filter((id) => id !== 'unproven')
    .map((id) => ({
      ...source(id),
      ...(id === 'other_conversation' ? { conversation_id: 'another' } : {}),
    }));
  expect(await delete_finished_records(f.root, { runtime: f.runtime, ended, now_ms })).toBe(1);
  const kept = names.filter((id) => id !== 'stopped').map((id) => path(id).slice(-37, -5));
  expect((await readdir(f.root)).sort()).toEqual(
    kept.flatMap((name) => [`${name}.json`, `${name}.lock`]).sort(),
  );

  // Another program deletes a file after the folder was listed.
  folder.listed = [basename(path('stopped'))];
  try {
    await WorkerSupervisor.create(f.environment, f.root, f.worker);
    expect(await cleanup_uncertainties(f.root, { runtime: f.runtime })).toEqual([]);
    expect((await reconcile(f.root, { runtime: f.runtime })).records).toEqual([]);
  } finally {
    folder.listed = null;
  }
});

test('bootstrap commits cgroup ownership before join and missing delegation allows execution but retains a cleanup fence', async () => {
  const cgroups = new Cgroups();
  const f = await setup({ cgroups });
  f.native.requires_containment = true;
  const worker = await WorkerSupervisor.create(f.environment, f.root, f.worker);
  cgroups.on_join = async () =>
    expect((await records.read(worker.path)).cgroup).toEqual(cgroups.identity);
  await prepare_launch(worker.path, f.runtime);
  expect(await worker.identity()).toMatchObject({
    pid: process.pid,
    boot: 'boot',
    supervision_record: worker.path,
  });
  expect(await records.read(worker.path)).toMatchObject({ state: 'running', cgroup_joined: true });
  f.native.table.clear();
  cgroups.populated = false;
  expect((await inspect_record(worker.path, { runtime: f.runtime })).complete).toBe(true);
  expect(cgroups.removed).toBe(1);
  const removal_failure = vi
    .spyOn(cgroups, 'remove')
    .mockRejectedValue(new Error('cgroup path changed'));
  const retired = { ...f.record, cgroup: cgroups.identity, cgroup_joined: true };
  await records.write(worker.path, retired);
  expect((await inspect_record(worker.path, { runtime: f.runtime })).complete).toBe(false);
  expect((await records.read(worker.path)).state).toBe('complete');
  expect((await inspect_record(worker.path, { runtime: f.runtime })).complete).toBe(true);
  await records.write(worker.path, retired);
  expect((await stop_record(worker.path, { runtime: f.runtime })).complete).toBe(true);
  expect((await records.read(worker.path)).state).toBe('complete');
  expect(removal_failure).toHaveBeenCalledTimes(2);
  // A launch that ended before its backend started needs no cgroup proof.
  const unstarted = { ...f.record, launch_phase: 'registered' as const };
  await records.write(worker.path, unstarted);
  expect((await inspect_record(worker.path, { runtime: f.runtime })).complete).toBe(true);
  const other = await setup();
  other.native.requires_containment = true;
  const uncontained = await WorkerSupervisor.create(other.environment, other.root, other.worker);
  // A record from before the field is a Worker's, so its launch still lowers priority.
  const { worker_priority, ...older } = await records.read(uncontained.path);
  expect(worker_priority).toBe(true);
  await records.write(uncontained.path, older);
  await prepare_launch(uncontained.path, other.runtime);
  expect(other.native.prepared).toEqual([{ lower_priority: true }]);
  other.native.table.clear();
  expect(await inspect_record(uncontained.path, { runtime: other.runtime })).toMatchObject({
    complete: false,
    reason: expect.stringContaining('cgroup'),
  });
  expect((await records.read(uncontained.path)).state).toBe('running');
});

test('reused PIDs do not authorize signals and copied journals cannot certify cleanup', async () => {
  const f = await setup();
  await records.write(f.path, f.record);
  f.native.table.set(20, process_record(20, 'replacement'));
  f.native.table.set(30, process_record(30, 'unrelated', 20));
  expect((await stop_record(f.path, { runtime: f.runtime })).complete).toBe(true);
  expect(f.native.signals).toEqual([]);
  expect(f.native.table.has(30)).toBe(true);
  // Linux used the number of the ended session again, and the new leader left a helper behind.
  // A repeated stop must not take that helper for an orphan of the agent. The cgroup names a real
  // orphan. Without a cgroup, only the first stop by the launcher itself trusts the session.
  const cgroups = new Cgroups();
  const linux = await setup({ cgroups });
  linux.native.owns_isolated_session_members = true;
  linux.native.on_signal = (pid) => linux.native.table.delete(pid);
  linux.native.table.set(31, { ...process_record(31, 'helper'), session: 20 });
  const contained = { cgroup: cgroups.identity, cgroup_joined: true };
  const launcher = process_record(process.pid, 'owner');
  const stopped_before = { owner: launcher, state: 'not_proven' as const };
  for (const evidence of [contained, { owner: process_record(10) }, stopped_before]) {
    await records.write(linux.path, { ...linux.record, ...evidence });
    const deadline = linux.runtime.clock() + 0.2;
    await stop_record(linux.path, { runtime: linux.runtime, deadline });
    expect(linux.native.signals).toEqual([]);
  }
  cgroups.pids = [31];
  await records.write(linux.path, { ...linux.record, ...contained });
  expect((await stop_record(linux.path, { runtime: linux.runtime })).complete).toBe(true);
  expect(linux.native.signals).toEqual([[31, 15]]);
  await records.write(f.path, { ...f.record, host: 'another-machine' });
  expect((await inspect_record(f.path, { runtime: f.runtime })).complete).toBe(false);
  expect(f.native.signals).toEqual([]);
  await records.write(f.path, {
    ...f.record,
    state: 'complete',
    root: null,
    processes: [],
    owner: process_record(10),
  });
  expect((await inspect_record(f.path, { runtime: f.runtime })).complete).toBe(false);
});

test('observation retires exited processes but keeps a live one missing from the stable pair', async () => {
  const f = await setup();
  await records.write(f.path, { ...f.record, processes: [process_record(20), process_record(30)] });
  let snapshots = 0;
  vi.spyOn(f.native, 'snapshot').mockImplementation(async () => {
    const table = new Map(f.native.table);
    if (f.native.table.has(30))
      table.set(30, process_record(30, 'birth', snapshots++ % 2 ? 1 : 20));
    return table;
  });
  f.native.table.set(30, process_record(30));
  expect((await inspect_record(f.path, { runtime: f.runtime })).complete).toBe(false);
  expect((await records.read(f.path)).processes.map((process) => process.pid)).toEqual([30]);
  f.native.table.delete(30);
  expect((await inspect_record(f.path, { runtime: f.runtime })).complete).toBe(true);
});

test('Linux cleanup escalates after transient TERM evidence failure and leaves sibling Workers alone', async () => {
  let offset = 0;
  const cgroups = new Cgroups();
  const f = await setup({ cgroups, clock: () => performance.now() / 1000 + offset });
  f.native.requires_containment = true;
  f.native.table.set(20, process_record(20));
  f.native.table.set(30, process_record(30, 'sibling'));
  f.native.table.set(99, process_record(99, 'unobserved-detached'));
  f.native.on_signal = (pid, signum) => {
    if (signum === 15) {
      f.native.table.delete(pid);
      f.native.fail = true;
    }
  };
  const snapshot = vi.spyOn(f.native, 'snapshot').mockImplementation(async () => {
    if (f.native.fail) {
      f.native.fail = false;
      offset += 5.001;
      throw new Error('transient TERM inspection failure');
    }
    return new Map(f.native.table);
  });
  const kill = vi.spyOn(cgroups, 'kill').mockImplementation(async () => {
    cgroups.populated = false;
    f.native.table.delete(99);
  });
  await records.write(f.path, { ...f.record, cgroup: cgroups.identity, cgroup_joined: true });
  expect((await stop_record(f.path, { runtime: f.runtime })).complete).toBe(true);
  expect(kill).toHaveBeenCalledExactlyOnceWith(cgroups.identity);
  expect(snapshot).toHaveBeenCalled();
  expect(f.native.table.has(30)).toBe(true);
  expect(f.native.table.has(99)).toBe(false);
  expect(f.native.signals).toEqual([[20, 15]]);
  await records.write(f.path, f.record);
  expect((await inspect_record(f.path, { runtime: f.runtime })).complete).toBe(false);

  // Every check fails after SIGTERM. The kill still goes out, but a refused one never counts.
  const contained = { ...f.record, cgroup: cgroups.identity, cgroup_joined: true };
  snapshot.mockImplementation(async () => {
    offset += 1;
    throw new Error('inventory unavailable');
  });
  f.native.on_signal = undefined;
  cgroups.populated = true;
  kill.mockRejectedValueOnce(new Error('cgroup refused the kill'));
  await records.write(f.path, contained);
  expect(await stop_record(f.path, { runtime: f.runtime })).toMatchObject({
    complete: false,
    reason: expect.stringContaining('cgroup refused the kill'),
  });
  // The cleanup loop repeats a stop that could not kill, also while the launcher lives. A tool of
  // root outside the cgroup refuses its signal. The tool after it still gets one, and the kill
  // counts. Nobody can write the note in the scratch folder, which changes nothing about the kill.
  const refuses = f.native.signal.bind(f.native);
  vi.spyOn(f.native, 'signal').mockImplementation(async (recorded, signum) => {
    if (recorded.pid === 25) throw new Error('Signal Worker process handle failed (errno 1)');
    return refuses(recorded, signum);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const tools = [process_record(25), process_record(26)];
  for (const tool of tools) f.native.table.set(tool.pid, tool);
  const scratch = join(f.root, 'scratch');
  await mkdir(join(scratch, '.held-by-record'), { recursive: true });
  const owner = process_record(process.pid, 'owner');
  const waiting = { state: 'not_proven' as const, owner, processes: tools, scratch };
  await records.write(f.path, { ...contained, ...waiting });
  offset += 6;
  expect(await repeat_open_cleanups(f.runtime)).toBe(true);
  expect(await records.read(f.path)).toMatchObject({ killed: true });
  expect(f.native.signals).toContainEqual([26, 9]);
  expect(kill).toHaveBeenCalledTimes(3);
});

test('a failed first check still kills, and a hung process holds its scratch folder but no new Worker', async () => {
  let offset = 0;
  const cgroups = new Cgroups();
  const clock = () => performance.now() / 1000 + offset;
  const f = await setup({ cgroups, clock });
  const home = join(f.root, 'home');
  const processes = new ChildProcesses();
  const scratch = () => WorkerScratch.create({ PLAN_TICKET_ID: 'ticket' }, { home, processes });
  await mkdir(home);
  const old = await scratch();
  const worker = await WorkerSupervisor.create(f.environment, f.root, f.worker);
  const contained = { cgroup: cgroups.identity, cgroup_joined: true };
  const child = { source_child_id: 'child', scratch: old.directory };
  await records.write(worker.path, { ...f.record, ...contained, ...child });
  // This process left the cgroup, so it needs its own signals.
  f.native.table.set(20, process_record(20));
  // The process stays in the kernel after its kill, and no check gives an answer.
  const kill = vi.spyOn(cgroups, 'kill').mockResolvedValue();
  const snapshot = vi.spyOn(f.native, 'snapshot').mockImplementation(async () => {
    offset += 1;
    throw new Error('inventory unavailable');
  });
  const native_stop = vi.fn(async () => {});
  expect(await worker.stop(native_stop)).toMatchObject({ complete: true, remains: true });
  // A failed check gives no right to the driver's own stop.
  expect(native_stop).not.toHaveBeenCalled();
  expect(kill).toHaveBeenCalledOnce();
  expect(await records.read(worker.path)).toMatchObject({ state: 'not_proven', killed: true });
  expect(new Set(f.native.signals.map(String))).toEqual(new Set(['20,15', '20,9']));
  f.native.signals = [];
  snapshot.mockRestore();

  // Neither the stopped driver nor the next start touches the folder of the hung process.
  await old.close();
  const next = await scratch();
  expect((await stat(old.directory)).isDirectory()).toBe(true);
  expect(next.directory).not.toBe(old.directory);

  // The restarted machine code reads the accepted kill from the record. The Ticket is free.
  const restarted = new WorkerSupervisionRuntime({ primitives: f.native, cgroups, clock });
  runtimes.push(restarted);
  expect((await reconcile(f.root, { runtime: restarted })).complete).toBe(true);
  expect(await cleanup_uncertainties(f.root, { runtime: restarted })).toEqual([]);
  const again = await stop_record(worker.path, { runtime: restarted });
  expect(again).toMatchObject({ complete: true, remains: true });
  expect(restarted.killed_children.has('child')).toBe(true);
  const second = { ...f.worker, runtime: restarted };
  const environment = { ...f.environment, PLAN_EXECUTOR_CHILD_ID: 'child' };
  await WorkerSupervisor.create(environment, f.root, second);
  // The kill of the old process says nothing about a retried start of the same child.
  expect(restarted.killed_children.has('child')).toBe(false);
  expect(f.native.signals).toEqual([]);
  expect(kill).toHaveBeenCalledOnce();

  // Cleanup finds the end later. The next start then removes the old folder.
  offset += 61;
  expect(await repeat_open_cleanups(restarted)).toBe(false);
  f.native.table.delete(20);
  cgroups.populated = false;
  offset += 61;
  await repeat_open_cleanups(restarted);
  expect((await records.read(worker.path)).state).toBe('complete');
  // A crash can leave an empty note, which must not stop a start.
  await writeFile(join(next.directory, '.held-by-record'), '');
  await scratch();
  for (const { directory } of [old, next]) await expect(stat(directory)).rejects.toThrow('ENOENT');
  processes.seal();
  await processes.settled();
});

test('native transport failure does not skip owned-process escalation and reconciliation isolates bad records', async () => {
  const f = await setup();
  const worker = await WorkerSupervisor.create(f.environment, f.root, f.worker);
  await records.write(worker.path, f.record);
  f.native.table.set(20, process_record(20));
  f.native.on_signal = (pid) => {
    f.native.table.delete(pid);
  };
  const result = await worker.stop(async () => {
    throw new Error('transport failed');
  });
  expect(result).toMatchObject({
    complete: true,
    reason: expect.stringContaining('Native Worker stop failed'),
  });
  await worker.settled();
  await records.write(f.path, { ...f.record, host: 'foreign' });
  const sibling = join(f.root, '2'.repeat(32) + '.json');
  await records.write(sibling, { ...f.record, ticket_id: 'sibling', boot: 'old-boot' });
  const reconciled = await reconcile(f.root, { runtime: f.runtime });
  expect(reconciled.complete).toBe(false);
  expect(reconciled.records.find((record) => record.record_path === sibling)?.result.complete).toBe(
    true,
  );
  expect((await records.read(sibling)).boot_ended).toBe(true);
  const pending = await WorkerSupervisor.create(
    { ...f.environment, PLAN_TICKET_ID: 'pending-native' },
    f.root,
    { ...f.worker, worker_ticket_id: 'pending-native' },
  );
  await records.write(pending.path, { ...f.record, ticket_id: 'pending-native' });
  f.native.table.set(20, process_record(20));
  const release = new Deferred<void>();
  try {
    const timed = await pending.stop(() => release.promise);
    expect(timed.complete).toBe(true);
    expect(timed.reason).toContain('Native Worker stop deadline expired');
    let joined = false;
    const settled = pending.shutdown_settled.then(() => {
      joined = true;
    });
    await Promise.resolve();
    expect(joined).toBe(false);
    await expect(
      pending.settled({ deadline: performance.now() / 1000 + 0.01 }),
    ).rejects.toMatchObject({
      name: 'ShutdownDeadlineExceeded',
    });
    expect(joined).toBe(false);
    await f.runtime.close();
    expect(joined).toBe(false);
    release.resolve();
    await settled;
    expect(joined).toBe(true);
  } finally {
    release.resolve();
    await pending.shutdown_settled;
  }
});

test('Worker executable lookup separates explicit Worker paths from bare PATH lookup', async () => {
  const f = await setup();
  const bin = join(f.root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'synthetic-worker'), '', { mode: 0o700 });
  await writeFile(join(f.root, 'synthetic-worker'), '', { mode: 0o700 });
  const entry = './' + relative(process.cwd(), bin);
  const worker = await WorkerSupervisor.create({ ...f.environment, PATH: entry }, f.root, f.worker);
  expect(worker.argv(['synthetic-worker', 'argument']).slice(3)).toEqual([
    entry + '/synthetic-worker',
    'argument',
  ]);
  expect(worker.argv(['bin/synthetic-worker']).at(-1)).toBe(join(bin, 'synthetic-worker'));
  worker.environment.PATH = '';
  expect(() => worker.argv(['synthetic-worker'])).toThrow('executable is unavailable');
  delete worker.environment.PATH;
  expect(worker.argv(['sh']).at(-1)).toBe('/bin/sh');
  await worker.cancel_unspawned();
});
