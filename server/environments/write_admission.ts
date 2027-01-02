/**
 * The update pause is a marker file outside the database, so database rollbacks cannot erase it.
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { addAbortListener } from 'node:events';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { constants } from 'node:os';
import { getSystemErrorName } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import { flock } from '../core/locks/flock.ts';
import { exclusive_existing_lock, missing } from './updates/attempts.ts';

function lock_error(errno: number): Error {
  return Object.assign(new Error('flock failed'), {
    errno: -errno,
    code: getSystemErrorName(-errno),
    syscall: 'flock',
  });
}
function sync_directory(path: string): void {
  const descriptor = openSync(path, 'r');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export type WriteAdmissionState = 'open' | 'sends_closed' | 'writes_closed' | 'sealed';
export type WritePauseReason = 'update' | 'move';
export type WriteLeaseKind = 'send' | 'write' | 'machine' | 'save';

const STEP: Record<WriteAdmissionState, number> = {
  open: 0,
  sends_closed: 1,
  writes_closed: 2,
  sealed: 3,
};
const REFUSED_FROM: Record<WriteLeaseKind, WriteAdmissionState> = {
  send: 'sends_closed',
  write: 'writes_closed',
  machine: 'writes_closed',
  save: 'sealed',
};

export interface WriteLease {
  admitted: boolean;
  release(): void;
}

export class WriteAdmission {
  readonly path: string | null;
  private _state: WriteAdmissionState;
  private _reason: WritePauseReason | null;
  private move_id: string | null = null;
  private stopping = false;
  prepared_home_attempt: string | null = null;
  private current_generation = 0;
  private durable_generation = 0;
  /** Machine requests are counted apart: a machine long poll is not workspace work. */
  private workspace_leases = 0;
  private machine_leases = 0;
  private waiters = new Set<() => void>();
  private readonly open_listeners: (() => void)[] = [];
  private readonly close_listeners: (() => void)[] = [];
  /** The turns of this computer wait, as if it was away, while the home changes its folder. */
  private held_computer: string | null = null;
  private readonly release_listeners: ((machine_id: string) => void)[] = [];
  private readonly send_scope = new AsyncLocalStorage<{ active: boolean }>();
  constructor(path: string | null) {
    this.path = path;
    const marked = path !== null && existsSync(path);
    this._state = marked ? 'sealed' : 'open';
    this._reason = marked ? 'update' : null;
  }
  get state(): WriteAdmissionState {
    return this._state;
  }
  get reason(): WritePauseReason | null {
    return this._reason;
  }
  get writes_admitted(): boolean {
    return this._state === 'open' && !this.stopping;
  }
  get writes_closed(): boolean {
    return STEP[this._state] >= STEP.writes_closed;
  }
  get sealed(): boolean {
    return this._state === 'sealed' || this.stopping;
  }
  get generation(): number {
    return this.current_generation;
  }
  get active(): boolean {
    return this.workspace_leases !== 0;
  }
  get drained(): boolean {
    return this.workspace_leases === 0 && this.machine_leases === 0;
  }
  refusal(): PlannerError {
    return new NotTaken(
      this._reason === 'move'
        ? 'Writes are paused while Regular Staff moves to another server.'
        : 'Writes are paused for an owner update.',
      'update_in_progress',
    );
  }
  close(
    reason: WritePauseReason,
    state: Exclude<WriteAdmissionState, 'open'>,
    move_id?: string,
  ): number {
    if (this._reason === 'move' && reason !== 'move')
      throw new Error('A server move holds writes paused.');
    this.prepared_home_attempt = null;
    const was_open = this._state === 'open';
    if (STEP[state] > STEP[this._state]) this._state = state;
    this._reason = reason;
    this.move_id = reason === 'move' ? (move_id ?? null) : null;
    const generation = ++this.current_generation;
    if (was_open) this.announce_close();
    return generation;
  }
  reopen(reason: WritePauseReason, move_id?: string): number | null {
    if (this._reason !== reason || (reason === 'move' && this.move_id !== move_id)) return null;
    this.prepared_home_attempt = null;
    this._state = 'open';
    this._reason = null;
    this.move_id = null;
    const generation = ++this.current_generation;
    this.announce_open();
    return generation;
  }
  /** Runs now if work is admitted, and again after each pause. */
  on_open(listener: () => void): void {
    this.open_listeners.push(listener);
    if (this.writes_admitted) listener();
  }
  hold_computer(machine_id: string): void {
    this.held_computer = machine_id;
  }
  holds_computer(machine_id: string | null): boolean {
    return machine_id !== null && this.held_computer === machine_id;
  }
  release_computer(): void {
    const machine_id = this.held_computer;
    this.held_computer = null;
    if (machine_id !== null) for (const listener of this.release_listeners) listener(machine_id);
  }
  on_computer_released(listener: (machine_id: string) => void): void {
    this.release_listeners.push(listener);
  }
  /** Runs at once when a pause starts. Work that waits lets its lease go here. */
  on_close(listener: () => void): void {
    this.close_listeners.push(listener);
  }
  private announce_close(): void {
    for (const listener of this.close_listeners)
      try {
        listener();
      } catch (error) {
        console.error('Work did not stop for a pause', error);
      }
  }
  private announce_open(): void {
    // The caller finishes its own state first.
    for (const listener of this.open_listeners)
      queueMicrotask(() => {
        try {
          if (this.writes_admitted) listener();
        } catch (error) {
          console.error('Work did not resume after a pause', error);
        }
      });
  }
  reopen_if_current(generation: number): number | null {
    return generation === this.current_generation ? this.reopen('update') : null;
  }
  stop(): void {
    this.stopping = true;
  }
  persist(attempt_id: string, generation: number): void {
    const path = this.marker_path();
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true });
    const temporary = join(parent, `.update-barrier-${randomUUID()}`);
    try {
      const descriptor = openSync(temporary, 'wx', 0o600);
      try {
        writeFileSync(descriptor, attempt_id + '\n');
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      exclusive_existing_lock(path + '.lock', () => {
        if (generation !== this.current_generation) return;
        renameSync(temporary, path);
        this.durable_generation = generation;
      });
      sync_directory(parent);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
  }
  freeze(attempt_id: string): void {
    this.persist(attempt_id, this.close('update', 'writes_closed'));
  }
  remove(generation: number): void {
    const path = this.marker_path();
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true });
    exclusive_existing_lock(path + '.lock', () => {
      if (generation !== this.current_generation) return;
      try {
        unlinkSync(path);
      } catch (error) {
        if (!missing(error)) throw error;
      }
      this.durable_generation = generation;
    });
    sync_directory(parent);
  }
  refresh(): void {
    if (this.path === null || this.durable_generation !== this.current_generation) return;
    if (existsSync(this.path)) {
      if (this._state === 'open') {
        this._state = 'writes_closed';
        this._reason = 'update';
        this.announce_close();
      }
    } else if (this._reason === 'update') {
      this._state = 'open';
      this._reason = null;
      this.announce_open();
    }
  }
  private marker_path(): string {
    if (this.path === null) throw new Error('This write gate has no update marker');
    return this.path;
  }
  installer_guard<T>(_attempt_id: string, action: (active: boolean) => T): T {
    const descriptor = openSync(join(dirname(this.marker_path()), 'update-installer.lock'), 'a+');
    let owned = false;
    try {
      const errno = flock(descriptor, 'try-exclusive');
      if (errno === constants.errno.EAGAIN || errno === constants.errno.EWOULDBLOCK)
        return action(true);
      if (errno !== 0) throw lock_error(errno);
      owned = true;
      return action(false);
    } finally {
      if (owned) flock(descriptor, 'unlock');
      closeSync(descriptor);
    }
  }
  installer_active(attempt_id: string): boolean {
    return this.installer_guard(attempt_id, (active) => active);
  }
  admits(kind: WriteLeaseKind): boolean {
    if (this.stopping && kind !== 'machine') return false;
    const step =
      kind === 'send' && this.send_scope.getStore()?.active === true
        ? STEP.sealed
        : STEP[REFUSED_FROM[kind]];
    return STEP[this._state] < step;
  }
  lease(kind: WriteLeaseKind): WriteLease;
  lease<T>(kind: WriteLeaseKind, action: (admitted: boolean) => T): T;
  lease<T>(kind: WriteLeaseKind, action?: (admitted: boolean) => T): T | WriteLease {
    const inherited = kind === 'send' && this.send_scope.getStore()?.active === true;
    const admitted = this.admits(kind);
    if (admitted) {
      if (kind === 'machine') this.machine_leases++;
      else this.workspace_leases++;
    }
    let released = false;
    const release = () => {
      if (released || !admitted) return;
      released = true;
      if (kind === 'machine') this.machine_leases--;
      else this.workspace_leases--;
      if (this.drained) {
        for (const resolve of this.waiters) resolve();
        this.waiters.clear();
      }
    };
    if (!action) return { admitted, release };
    const scope = admitted && kind === 'send' && !inherited ? { active: true } : null;
    const finish = () => {
      if (scope) scope.active = false;
      release();
    };
    let result: T;
    try {
      result = scope ? this.send_scope.run(scope, () => action(admitted)) : action(admitted);
    } catch (error) {
      finish();
      throw error;
    }
    if (result instanceof Promise) return result.finally(finish) as T;
    finish();
    return result;
  }
  drain(signal?: AbortSignal): Promise<void> {
    if (this.drained || signal?.aborted) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const finished = () => {
      this.waiters.delete(finished);
      resolve();
    };
    this.waiters.add(finished);
    const subscription = signal === undefined ? undefined : addAbortListener(signal, finished);
    return promise.finally(() => subscription?.[Symbol.dispose]());
  }
}

export function release_update_marker(data_directory: string, attempt_id: string): void {
  const path = join(data_directory, 'update-barrier.json');
  exclusive_existing_lock(path + '.lock', () => {
    let owner: string;
    try {
      owner = readFileSync(path, 'utf8').trim();
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    if (owner !== attempt_id) return;
    unlinkSync(path);
    sync_directory(data_directory);
  });
}

export async function with_installer_lock<T>(
  data_directory: string,
  attempt_id: string | null,
  operation: (descriptor: number) => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; result: T }> {
  const descriptor = openSync(join(data_directory, 'update-installer.lock'), 'a+');
  let owned = false;
  try {
    const errno = flock(descriptor, 'try-exclusive');
    if (errno === constants.errno.EAGAIN || errno === constants.errno.EWOULDBLOCK)
      return { acquired: false };
    if (errno !== 0) throw lock_error(errno);
    owned = true;
    if (attempt_id !== null) writeFileSync(descriptor, attempt_id + '\n');
    return { acquired: true, result: await operation(descriptor) };
  } finally {
    if (owned) flock(descriptor, 'unlock');
    closeSync(descriptor);
  }
}
