/** The cross-version update attempt file lives outside SQLite and database backups. */
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fsync_directory_sync } from '../../core/fsync.ts';
import { flock } from '../../core/locks/flock.ts';
import { getSystemErrorName } from 'node:util';
import type { UpdateAttempt, UpdateAttemptState } from './contracts.ts';
import { ATTEMPT_FILE_NAME } from './configuration.ts';
import { attempt_to_dict, is_object, merged, parse_attempt } from './codec.ts';

export const SETTLED_ATTEMPT_STATES: ReadonlySet<UpdateAttemptState> = new Set(['done', 'failed']);
export class UpdateConflict extends Error {}
export const attempt_path = (data_directory: string): string =>
  join(data_directory, ATTEMPT_FILE_NAME);
export function utc_now(): string {
  return new Date()
    .toISOString()
    .replace(
      /\.(\d{3})Z$/,
      (_, fraction: string) => (fraction === '000' ? '' : '.' + fraction + '000') + '+00:00',
    );
}
export function exclusive_lock<T>(path: string, action: () => T): T {
  mkdirSync(dirname(path), { recursive: true });
  return exclusive_existing_lock(path, action);
}
function lock(fd: number, operation: 'exclusive' | 'unlock'): void {
  const errno = flock(fd, operation);
  if (errno !== 0) {
    throw Object.assign(new Error('flock failed'), {
      errno: -errno,
      code: getSystemErrorName(-errno),
      syscall: 'flock',
    });
  }
}
/** Installer records must not recreate a removed data parent. No await in action. */
export function exclusive_existing_lock<T>(path: string, action: () => T): T {
  const fd = openSync(path, 'a+');
  try {
    // Waiting for this file lock blocks Node's event loop.
    lock(fd, 'exclusive');
    try {
      return action();
    } finally {
      lock(fd, 'unlock');
    }
  } finally {
    closeSync(fd);
  }
}
export function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
export function read_record_json(path: string): unknown {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    readFileSync(path),
  );
  return JSON.parse(text);
}
/** A record can hold a key, so nobody else reads it, whatever mode it had before. */
const RECORD_MODE = 0o600;
export function atomic_write_json(path: string, payload: Record<string, unknown>): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink() || !entry.isFile())
      throw new Error(`record path must be a regular file: ${path}`);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  replace_existing_json(path, payload);
}
export function replace_existing_json(path: string, payload: Record<string, unknown>): void {
  replace_file(path, JSON.stringify(payload) + '\n', RECORD_MODE);
}
/**
 * The file keeps its mode, for example that of a program. A new one is only for its owner. With
 * `expected`, it changes nothing and gives false if another program wrote the file since.
 */
export function replace_existing_text(
  path: string,
  text: string | Buffer,
  expected?: string,
): boolean {
  const mode = statSync(path, { throwIfNoEntry: false })?.mode ?? RECORD_MODE;
  return replace_file(path, text, mode & 0o777, expected);
}
function replace_file(
  path: string,
  text: string | Buffer,
  mode: number,
  expected?: string,
): boolean {
  const parent = dirname(path);
  const encoded = Buffer.from(text as string);
  const temporary = join(parent, `.${basename(path)}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', RECORD_MODE);
    writeFileSync(descriptor, encoded);
    // The mode of an open can lose bits to the umask.
    fchmodSync(descriptor, mode);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (expected !== undefined && readFileSync(path, 'utf8') !== expected) {
      unlinkSync(temporary);
      return false;
    }
    renameSync(temporary, path);
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temporary);
    } catch (cleanup) {
      if (!missing(cleanup)) throw cleanup;
    }
    throw error;
  }
  fsync_directory_sync(parent);
  return true;
}
export class FileUpdateAttemptStore {
  readonly path: string;
  readonly lock_path: string;
  private readonly emit: () => void;
  private readonly now: () => string;
  constructor(path: string, emit: () => void, now: () => string = utc_now) {
    this.path = path;
    this.lock_path = path + '.lock';
    this.emit = emit;
    this.now = now;
  }
  read(): UpdateAttempt | null {
    try {
      return parse_attempt(read_record_json(this.path));
    } catch (error) {
      if (!missing(error)) console.warn('The update attempt record is unreadable', error);
      return null;
    }
  }
  private write(attempt: UpdateAttempt): UpdateAttempt {
    const payload = attempt_to_dict(attempt);
    try {
      const previous = read_record_json(this.path);
      if (is_object(previous) && previous.attempt_id === attempt.attempt_id)
        payload.release = merged(previous.release, payload.release);
    } catch (error) {
      if (!missing(error))
        console.warn('The previous update attempt record is unreadable', this.path, error);
    }
    atomic_write_json(this.path, payload);
    return attempt;
  }
  // Notify only after the lock is released, so a synchronous subscriber can re-enter without
  // deadlock.
  create(attempt: UpdateAttempt): UpdateAttempt {
    const result = exclusive_lock(this.lock_path, () => {
      const current = this.read();
      if (current !== null && !SETTLED_ATTEMPT_STATES.has(current.state))
        throw new UpdateConflict('An update is already in progress.');
      return this.write(attempt);
    });
    this.emit();
    return result;
  }
  change(
    attempt_id: string,
    expected: ReadonlySet<UpdateAttemptState>,
    change: (current: UpdateAttempt) => UpdateAttempt,
  ): UpdateAttempt {
    const result = exclusive_lock(this.lock_path, () => {
      const current = this.read();
      if (current === null || current.attempt_id !== attempt_id || !expected.has(current.state))
        throw new UpdateConflict('The update changed or already moved on.');
      return this.write({ ...change(current), updated_at: this.now() });
    });
    this.emit();
    return result;
  }
  remove(attempt_id: string, expected: ReadonlySet<UpdateAttemptState>): void {
    exclusive_lock(this.lock_path, () => {
      const current = this.read();
      if (current === null || current.attempt_id !== attempt_id || !expected.has(current.state))
        throw new UpdateConflict('The update changed or already moved on.');
      unlinkSync(this.path);
    });
    this.emit();
  }
}
