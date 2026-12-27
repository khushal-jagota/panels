import {
  JsonNumber,
  numeric_kind,
  numeric_value,
  parse_numeric_json,
  stringify_python_json,
} from '../core/http/numeric_json.ts';
/** Private journals survive child exit, parent restart, and disposable scratch removal. */
import { constants } from 'node:fs';
import { lstat, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { flock } from '../core/locks/flock.ts';
import type { WorkerSupervisionRuntime } from './runtime.ts';
import type { WorkerProcessRecord } from './contracts.ts';
import { process_from_json } from './logic/ownership.ts';

const RECORD_NAME = /^[0-9a-f]{32}\.json$/;
/** Each name comes straight from readdir. Skip known other Tickets before scheduling reads. */
export function record_paths(
  root: string,
  names: readonly string[],
  filter?: { runtime: WorkerSupervisionRuntime; ticket_id?: string },
): string[] {
  const prefix = join(root, '/');
  const paths: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = prefix + name;
    if (filter?.ticket_id !== undefined) {
      const known = filter.runtime.record_tickets.get(path);
      if (known && known.ticket_id !== filter.ticket_id) continue;
    }
    paths.push(path);
  }
  return paths.sort();
}
export async function read_for_cleanup(
  path: string,
  runtime: WorkerSupervisionRuntime,
  ticket_id?: string,
): Promise<WorkerProcessRecord | null> {
  const known = runtime.record_tickets.get(path)?.ticket_id;
  if (ticket_id !== undefined && known !== undefined && known !== ticket_id) return null;
  let owner = known;
  try {
    const record = await read(path, (ticket) => {
      owner ??= ticket;
    });
    runtime.record_tickets.set(path, {
      ticket_id: record.ticket_id,
      child_id: record.source_child_id,
      incarnation: record.source_incarnation,
    });
    return ticket_id === undefined || record.ticket_id === ticket_id ? record : null;
  } catch (error) {
    if (is_missing(error)) return null;
    const reason = `Cannot read Worker process record ${path}`;
    console.warn(reason);
    if (ticket_id !== undefined && owner !== undefined && owner !== ticket_id) return null;
    throw new InvalidProcessRecord(reason, owner, { cause: error });
  }
}

export class InvalidProcessRecord extends Error {
  readonly ticket_id: string | undefined;
  constructor(message: string, ticket_id: string | undefined, options: ErrorOptions) {
    super(message, options);
    this.ticket_id = ticket_id;
  }
}

export async function read(
  path: string,
  identify?: (ticket: string) => void,
): Promise<WorkerProcessRecord> {
  if (!RECORD_NAME.test(basename(path))) throw new Error('Invalid Worker process record name');
  const parent = await lstat(dirname(path));
  if (!parent.isDirectory()) throw new Error('Worker process record is not private and owned');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let value: unknown;
  let private_record: boolean;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Invalid Worker process record');
    private_record = [parent, info].every(
      (entry) => entry.uid === process.getuid!() && !(entry.mode & 0o077),
    );
    value = parse_numeric_json(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
  if (
    value &&
    typeof value === 'object' &&
    'ticket_id' in value &&
    typeof value.ticket_id === 'string'
  )
    identify?.(value.ticket_id);
  // Even an untrusted name can hold a start. Only private records can prove a stop.
  if (!private_record) throw new Error('Worker process record is not private and owned');
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('version' in value) ||
    numeric_kind(value.version) !== 'integer' ||
    numeric_value(value.version) !== 1
  )
    throw new Error('Invalid Worker process record');
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.processes) || typeof record.ticket_id !== 'string')
    throw new Error('Invalid Worker process ownership');
  // Validate process authority before a caller can use any recorded incarnation.
  const processes = record.processes.map(process_from_json);
  const owner = record.owner == null ? record.owner : process_from_json(record.owner);
  const root = record.root == null ? record.root : process_from_json(record.root);
  let cgroup: WorkerProcessRecord['cgroup'];
  if (record.cgroup !== undefined) {
    const raw = record.cgroup;
    if (
      raw === null ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      !('path' in raw) ||
      typeof raw.path !== 'string'
    )
      throw new Error('Invalid Worker cgroup identity');
    const values = raw as Record<string, unknown>;
    const exact = (key: string): bigint => {
      const value = values[key];
      if (
        !(value instanceof JsonNumber) ||
        value.kind !== 'integer' ||
        value.integer === null ||
        value.integer < 0n
      )
        throw new Error('Invalid Worker cgroup identity');
      return value.integer;
    };
    cgroup = {
      path: raw.path,
      inode: exact('inode'),
      root_device: exact('root_device'),
      root_inode: exact('root_inode'),
    };
    if (cgroup.inode <= 0n) throw new Error('Invalid Worker cgroup identity');
  }
  const members = record.unattributed_session_members;
  if (record.launchd !== undefined) {
    const job = record.launchd;
    if (
      job === null ||
      typeof job !== 'object' ||
      Array.isArray(job) ||
      !('domain' in job) ||
      typeof job.domain !== 'string' ||
      !('label' in job) ||
      typeof job.label !== 'string'
    )
      throw new Error('Invalid Worker launchd identity');
  }
  let launch_steps: WorkerProcessRecord['launch_steps'];
  if (record.launch_steps !== undefined) {
    if (!Array.isArray(record.launch_steps)) throw new Error('Invalid Worker record launch_steps');
    launch_steps = record.launch_steps.map((entry: unknown) => {
      const at = numeric_value((entry as { at?: unknown } | null)?.at);
      const step = (entry as { step?: unknown } | null)?.step;
      if (typeof step !== 'string' || at === undefined)
        throw new Error('Invalid Worker record launch_steps');
      return { step, at };
    });
  }
  if (members !== undefined && !Array.isArray(members))
    throw new Error('Invalid Worker session evidence');
  for (const key of [
    'host',
    'boot',
    'state',
    'launch_phase',
    'reason',
    'cgroup_error',
    'observation_error',
    'launchd_socket_directory',
    'launch_failed_step',
    'scratch',
    'added_account',
  ])
    if (record[key] !== undefined && typeof record[key] !== 'string')
      throw new Error(`Invalid Worker record ${key}`);
  for (const key of ['conversation_id', 'source_child_id', 'source_incarnation'])
    if (record[key] != null && typeof record[key] !== 'string')
      throw new Error(`Invalid Worker record ${key}`);
  for (const key of [
    'isolated',
    'launch_revoked',
    'boot_ended',
    'launch_failed',
    'cgroup_joined',
    'killed',
    'worker_priority',
  ])
    if (record[key] !== undefined && typeof record[key] !== 'boolean')
      throw new Error(`Invalid Worker record ${key}`);
  return {
    ...record,
    version: 1,
    ticket_id: record.ticket_id,
    processes,
    ...(owner === undefined ? {} : { owner }),
    ...(root === undefined ? {} : { root }),
    ...(cgroup === undefined ? {} : { cgroup }),
    ...(launch_steps === undefined ? {} : { launch_steps }),
    ...(members === undefined
      ? {}
      : { unattributed_session_members: (members as unknown[]).map(process_from_json) }),
  } as WorkerProcessRecord;
}

/** A scratch folder names the record of a killed process that can still hold its files. */
const HOLDER = '.held-by-record';
/** Saves an accepted kill. A restart then knows it, and the scratch folder stays meanwhile. */
export async function mark_killed(path: string, record: WorkerProcessRecord): Promise<void> {
  if (record.scratch)
    await writeFile(join(record.scratch, HOLDER), path, { mode: 0o600 }).catch(
      (error: NodeJS.ErrnoException) => {
        // The kill is sent. A note that cannot be written changes nothing about it.
        if (error.code !== 'ENOENT')
          console.warn('A Worker scratch folder could not be held', record.scratch, error);
      },
    );
  Object.assign(record, {
    state: 'not_proven',
    killed: true,
    reason: 'The system accepted the kill',
  });
  await write(path, record);
}
export async function scratch_is_held(directory: string): Promise<boolean> {
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  };
  const path = await readFile(join(directory, HOLDER), 'utf8').catch(missing);
  // A crash can leave an empty note. It names no process, so it holds nothing.
  if (!path || !RECORD_NAME.test(basename(path))) return false;
  try {
    const record = await read(path).catch(missing);
    return record !== null && record.state !== 'complete';
  } catch (error) {
    console.warn('The holder of a Worker scratch folder could not be read', directory, error);
    return true;
  }
}
export async function write(path: string, record: WorkerProcessRecord): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID().replaceAll('-', '')}`);
  let created = false;
  try {
    const file = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    created = true;
    try {
      await file.writeFile(
        stringify_python_json(record, { sort_keys: true, ensure_ascii: true }) + '\n',
        'utf8',
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const parent = await open(dirname(path), constants.O_RDONLY);
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } finally {
    if (created)
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
  }
}

const lock_path = (path: string): string => path.slice(0, -5) + '.lock';

/** Another program deleted this record after the folder was listed. */
export function is_missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
/** The caller holds the record lock. */
export async function remove(path: string): Promise<void> {
  for (const file of [path, lock_path(path)])
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
}

export async function locked<T>(
  path: string,
  deadline: number,
  operation: () => Promise<T>,
  options: {
    clock?: () => number;
    wait?: boolean;
  } = {},
): Promise<T> {
  const clock = options.clock ?? (() => performance.now() / 1000);
  const file = await open(
    lock_path(path),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  let held = false;
  try {
    const info = await file.stat();
    if (info.uid !== process.getuid!() || (info.mode & 0o077) !== 0 || !info.isFile())
      throw new Error('Worker process lock is not private and owned');
    for (;;) {
      if (clock() >= deadline)
        throw new DOMException('Worker process journal lock deadline expired', 'TimeoutError');
      const result = flock(file.fd, 'try-exclusive');
      if (result === 0) {
        held = true;
        break;
      }
      if (result !== 11 && result !== 35)
        throw new Error(`Worker journal lock failed: errno ${result}`);
      if (options.wait === false)
        throw new DOMException('Worker process journal is busy', 'TimeoutError');
      await pause(Math.min(10, Math.max(0, deadline - clock()) * 1000));
    }
    return await operation();
  } finally {
    try {
      if (held) flock(file.fd, 'unlock');
    } finally {
      await file.close();
    }
  }
}
