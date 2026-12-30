/**
 * File sync. Each Ticket's `artifacts/` and `logs/` folders and each Manager's `artifacts/` folder reach the home on its own
 * path, apart from every conversation item. One pass compares the folder with the versions the
 * home confirmed, sends each new or changed file once, and removes what the folder no longer has.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import { ARTIFACTS_DIRECTORY } from '../../../files/logic/ticket_folder.ts';
import { observe_promise } from '../../../core/promise_observer.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { ExecutorPaths } from '../configuration.ts';
import {
  FILE_MODIFIED_WINDOW_NS,
  MAX_ARTIFACT_UPLOADS,
  MOVE_FILES_SENT_LIMIT_SECONDS,
  MOVE_QUESTION_GAP_SECONDS,
  OUTBOX_RETRY_INITIAL_SECONDS,
  OUTBOX_RETRY_MAX_SECONDS,
} from '../configuration.ts';
import { contained_path, error_code } from '../file_metadata.ts';
import type { FilesService } from '../files.ts';
import { CHECKOUT_RECORD } from '../../../ticket_workspaces/filesystem/checkout_record.ts';
import type { OutboxStore, SyncedFileScope } from '../storage/outbox.ts';
import { ArtifactUploadSlots } from './artifact_upload_slots.ts';
import { pause, refused, with_attempts } from './attempts.ts';
import { ExecutorHttpError } from './errors.ts';
import type { HomeList } from '../../wire.generated.ts';
import { bring_home } from './home_arrival.ts';
import type { MachineFileTransport } from './files.ts';
import {
  bring_ticket_files,
  move_arrived,
  prepare_arrival,
  save_arrival_notice,
} from './ticket_file_arrival.ts';
import type { TicketMove } from './ticket_file_arrival.ts';

/** The one folder of an owner that transfers. A worktree, notes and all other files stay local. */
const ARTIFACTS = ARTIFACTS_DIRECTORY;
/** A Ticket's `logs/` also transfers, so the home keeps the problems that its Worker wrote down. */
const SYNCED_FOLDERS: Record<SyncedFileScope, readonly string[]> = {
  ticket: [ARTIFACTS, LOGS_DIRECTORY],
  manager: [ARTIFACTS],
};

/**
 * A Ticket's file path names its `artifacts/` folder. A Manager's is relative to that folder,
 * as the home serves it.
 */
function wire_path(scope: SyncedFileScope, relative_path: string): string {
  return scope === 'ticket' ? relative_path : relative_path.slice(ARTIFACTS.length + 1);
}

/** The Boss has no synced folder. Its lock is all that an arrival needs here. */
export const CHIEF_OWNER = 'chief';
export interface ArtifactSyncOptions {
  readonly staff_command?: boolean;
  readonly scope: SyncedFileScope;
  readonly store: Pick<
    OutboxStore,
    'home_files' | 'record_home_file' | 'forget_home_file' | 'pending_events'
  >;
  readonly files: Pick<FilesService, 'file_digest'>;
  readonly transfer: Pick<
    MachineFileTransport,
    | 'upload_ticket_file'
    | 'remove_ticket_file'
    | 'list_ticket_files'
    | 'download_ticket_file'
    | 'confirm_ticket_files'
    | 'list_served_artifacts'
    | 'confirm_home'
  >;
  /** The folder that holds one folder per Ticket or per Manager. */
  readonly owners_root: string;
  readonly former_owners_root?: string | null;
  readonly owner_for_folder?: (folder: string) => string;
  readonly home_for_owner?: (owner: string) => string;
  /** Private inventory follows the same directory across an identity handoff. */
  readonly inventory_owner?: (owner: string) => string;
  readonly now_ns: () => bigint;
  readonly warn: (message: string) => void;
}
/** What a machine tells the home about the files of a Ticket whose move waits for them. */
export interface MoveFilesAnswer {
  /** Null when the home answered for each file. Otherwise what is in the way. */
  readonly problem: string | null;
  /** The files still arrive at the home, so the same question again can succeed. */
  readonly sending?: boolean;
  /** The files that the home refused or that never go to it. They stay only on this machine. */
  readonly refused?: readonly string[];
}
/** `path` is null when a whole pass failed, and not one file. */
/** Where the machine keeps the folders of Tickets or of Managers. */
export function artifact_sync_folders(
  paths: ExecutorPaths,
  scope: SyncedFileScope,
): Pick<
  ArtifactSyncOptions,
  | 'scope'
  | 'owners_root'
  | 'owner_for_folder'
  | 'home_for_owner'
  | 'inventory_owner'
  | 'former_owners_root'
> {
  if (scope === 'ticket') return { scope, owners_root: paths.ticket_folders };
  const { manager_workspaces } = paths;
  return {
    scope,
    owners_root: paths.managers,
    owner_for_folder: (folder) => manager_workspaces.owner_for_folder(folder),
    home_for_owner: (owner) => paths.manager_home(owner),
    inventory_owner: (owner) => manager_workspaces.existing_folder(owner) ?? owner,
    former_owners_root: paths.former_manager_root,
  };
}
interface SyncFailure {
  readonly path: string | null;
  readonly detail: string;
}
interface SyncProblem extends SyncFailure {
  /** How often it failed since the present move began to wait. */
  failures: number;
  /** Bytes of this owner moved since the last failure. */
  moving: boolean;
}
interface FoundFile {
  readonly relative_path: string;
  readonly source: string;
  readonly byte_count: number;
  readonly modified_ns: bigint;
}
function file_version(file: FoundFile): string {
  return `${file.byte_count}:${file.modified_ns}`;
}
function describe(error: unknown): string {
  if (error instanceof ExecutorHttpError)
    return `HTTP ${error.status} ${error.code}: ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
const runs_elsewhere = (error: unknown) =>
  error instanceof ExecutorHttpError && error.code === 'agent_forbidden';
const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
const unreadable = (error: unknown) =>
  ['EACCES', 'EPERM', 'ELOOP'].includes(error_code(error) ?? '');

export class MachineArtifactSync {
  private readonly options: ArtifactSyncOptions;
  private readonly cancellation = new AbortController();
  /** Tickets whose move waits for their files. They get the first slots and the short pause. */
  private readonly moving = new Set<string>();
  private readonly upload_slots = new ArtifactUploadSlots(this.moving);
  /** The home hashes a Ticket's files for a list, so few lists run at once. */
  private readonly list_slots = new ArtifactUploadSlots(this.moving);
  /** Ends the pause between two tries of an owner. */
  private readonly pauses = new Map<string, () => void>();
  /** What fails for an owner, until that file arrives. For the person whose move waits. */
  private readonly problems = new Map<string, Map<string | null, SyncProblem>>();
  /** When a waiting move last heard that its files still move. */
  private readonly sending_at = new Map<string, number>();
  /** A present owner has a running pass. True means that another pass must follow it. */
  private readonly again = new Map<string, boolean>();
  private readonly passes = new Map<string, Promise<void>>();
  /** File versions that the home refused. They are not hashed or sent again until they change. */
  private readonly refusals = new Map<string, string>();
  /** What an owner's last pass found and the home did not get. */
  private readonly refused_files = new Map<string, readonly string[]>();
  /** A pass and an arrival never work on one owner's folder at the same time. */
  private readonly folder_locks = new Map<string, FifoLock>();
  private startup: Promise<void> | undefined;
  private closed = false;
  readonly request = (owner_id: string): void => {
    if (this.closed) return;
    owner_id = this.options.owner_for_folder?.(owner_id) ?? owner_id;
    if (this.again.has(owner_id)) {
      this.again.set(owner_id, true);
      return;
    }
    this.again.set(owner_id, false);
    const pass = this.run(owner_id).finally(() => {
      if (this.passes.get(owner_id) === pass) this.passes.delete(owner_id);
    });
    this.passes.set(owner_id, pass);
  };
  /**
   * The one wait before a Ticket moves. It has no problem when the home has answered for each file
   * that the Ticket's folder holds now. Otherwise it tells the person what is in the way.
   */
  async send_before_move(ticket_id: string): Promise<MoveFilesAnswer> {
    this.moving.add(ticket_id);
    let sending = false;
    const last = this.sending_at.get(ticket_id);
    // Only the failures since the move began count. The home asks again at once while files move.
    if (last === undefined || performance.now() - last > MOVE_QUESTION_GAP_SECONDS * 1000)
      for (const problem of this.problems.get(ticket_id)?.values() ?? []) problem.failures = 0;
    try {
      this.request(ticket_id);
      this.pauses.get(ticket_id)?.();
      const sent = await observe_promise(
        this.passes.get(ticket_id) ?? Promise.resolve(),
        MOVE_FILES_SENT_LIMIT_SECONDS * 1000,
      );
      if (sent.completed && !this.closed)
        return { problem: null, refused: this.refused_files.get(ticket_id) ?? [] };
      const problems = [...(this.problems.get(ticket_id)?.values() ?? [])];
      // One failure can pass while bytes move. The same failure twice does not.
      const problem =
        problems.find(({ failures }) => failures > 1) ??
        problems.find(({ failures, moving }) => failures === 1 && !moving);
      if (problem === undefined) {
        // An upload that stops moving becomes a problem, so the files still move.
        sending = !this.closed;
        return {
          problem: "The machine still sends this Ticket's files. Try the move again later.",
          sending,
        };
      }
      return {
        problem:
          problem.path === null
            ? `The machine could not send this Ticket's files. Try the move again later. ${problem.detail}`
            : `The machine could not send "${problem.path}". Try the move again later. If this file fails again, rename or remove it. ${problem.detail}`,
      };
    } finally {
      this.moving.delete(ticket_id);
      if (sending) this.sending_at.set(ticket_id, performance.now());
      else this.sending_at.delete(ticket_id);
    }
  }
  /**
   * The home's files of a Ticket that moved here. Ends when they are in the Ticket's folder and
   * the home knows it. Until then the home takes no file of this Ticket from this machine.
   *
   * Each move brings them once. Another request of the same move waits for the first and changes
   * nothing. With `served` folders the files are already in place, and only the note is new.
   */
  async bring_before_start(
    ticket_id: string,
    move: TicketMove,
    signal: AbortSignal,
    { served = false } = {},
  ): Promise<void> {
    const { transfer, owners_root } = this.options;
    const folder = join(owners_root, ticket_id);
    signal = AbortSignal.any([signal, this.cancellation.signal]);
    await with_attempts(
      () =>
        this.with_folder(ticket_id, async () => {
          signal.throwIfAborted();
          if (!(await move_arrived(folder, move))) {
            const arrived = await prepare_arrival(folder, move);
            if (served) await save_arrival_notice(folder, move.move_note);
            else await this.bring(ticket_id, folder, move, signal);
            await arrived();
          }
          await transfer.confirm_ticket_files(ticket_id, signal);
        }),
      signal,
      (error) =>
        this.options.warn(`Ticket files did not arrive ticket=${ticket_id}: ${describe(error)}`),
    );
  }
  /**
   * The home of a Manager or of The Boss that moved here. Ends when it is in `folder` and the
   * server knows it. With `served` folders nothing of it is synced, so nothing is recorded.
   */
  async bring_home_before_start(
    owner_id: string,
    folder: string,
    list: HomeList,
    move: TicketMove,
    signal: AbortSignal,
    { served = false } = {},
  ): Promise<void> {
    const { files, transfer } = this.options;
    signal = AbortSignal.any([signal, this.cancellation.signal]);
    await with_attempts(
      () =>
        this.with_folder(owner_id, async () => {
          signal.throwIfAborted();
          if (!(await move_arrived(folder, move))) {
            const arrived = await prepare_arrival(folder, move);
            const { move_note } = move;
            await bring_home({ owner_id, folder, list, files, transfer, move_note, signal });
            if (!served && owner_id !== CHIEF_OWNER) await this.record_served(owner_id, signal);
            await arrived();
          }
          await transfer.confirm_home(owner_id, move.move_id, signal);
        }),
      signal,
      (error) => this.options.warn(`Home did not arrive owner=${owner_id}: ${describe(error)}`),
    );
  }
  /** The next pass sends and removes only what differs from the artifacts that the home serves. */
  private async record_served(manager_id: string, signal: AbortSignal): Promise<void> {
    const { store, transfer } = this.options;
    const { files } = await transfer.list_served_artifacts(manager_id, signal);
    const owner_id = this.options.inventory_owner?.(manager_id) ?? manager_id;
    for (const row of store.home_files('manager', owner_id))
      store.forget_home_file('manager', owner_id, row.relative_path);
    for (const { relative_path, sha256, byte_count } of files)
      store.record_home_file('manager', {
        owner_id,
        relative_path,
        sha256,
        byte_count,
        modified_ns: -1n,
      });
  }
  private async bring(
    ticket_id: string,
    folder: string,
    { move_note }: TicketMove,
    signal: AbortSignal,
  ): Promise<void> {
    const { store, transfer, files } = this.options;
    const held = await bring_ticket_files({
      staff_command: this.options.staff_command,
      ticket_id,
      folder,
      files,
      transfer,
      move_note,
      signal,
    });
    // The old record describes the files from before the move.
    for (const row of store.home_files('ticket', ticket_id))
      store.forget_home_file('ticket', ticket_id, row.relative_path);
    for (const { relative_path, sha256, byte_count } of held)
      store.record_home_file('ticket', {
        owner_id: ticket_id,
        relative_path,
        sha256,
        byte_count,
        modified_ns: -1n,
      });
  }
  private failed(owner_id: string, failure: SyncFailure): void {
    let problems = this.problems.get(owner_id);
    if (!problems) this.problems.set(owner_id, (problems = new Map()));
    const failures = (problems.get(failure.path)?.failures ?? 0) + 1;
    problems.set(failure.path, { ...failure, failures, moving: false });
  }
  private with_folder<T>(owner_id: string, work: () => Promise<T>): Promise<T> {
    let lock = this.folder_locks.get(owner_id);
    if (!lock) this.folder_locks.set(owner_id, (lock = new FifoLock()));
    return lock.run(work);
  }
  constructor(options: ArtifactSyncOptions) {
    this.options = options;
  }
  private get activity(): string {
    return `${this.options.scope}_activity`;
  }
  /** A restart can interrupt a sync, so every owner's folder gets one pass at start. */
  start(): void {
    if (this.closed || this.startup) return;
    this.options.store.pending_events.on(this.activity, this.request);
    this.startup = (async () => {
      const folders = new Set<string>();
      for (const root of [this.options.owners_root, this.options.former_owners_root]) {
        if (!root) continue;
        try {
          for (const name of await readdir(root)) folders.add(name);
        } catch (error) {
          if (!absent(error))
            this.options.warn(`${this.options.scope} file sync cannot list: ${describe(error)}`);
        }
      }
      for (const name of folders) if (/^[A-Za-z0-9_-]+$/.test(name)) this.request(name);
    })();
  }
  private async run(owner_id: string): Promise<void> {
    const signal = this.cancellation.signal;
    let delay = OUTBOX_RETRY_INITIAL_SECONDS;
    try {
      while (!this.closed) {
        const current = this.options.owner_for_folder?.(owner_id) ?? owner_id;
        if (current !== owner_id) {
          this.request(current);
          return;
        }
        this.again.set(owner_id, false);
        let failed = false;
        const report = (failure: SyncFailure) => {
          failed = true;
          this.failed(owner_id, failure);
        };
        let complete = false;
        try {
          complete = await this.with_folder(owner_id, () => this.pass(owner_id, signal, report));
        } catch (error) {
          if (this.closed) return;
          if (!failed) report({ path: null, detail: describe(error) });
          this.options.warn(
            `${this.options.scope} file sync failed ${this.options.scope}=${owner_id} retry_in=${delay}s: ${describe(error)}`,
          );
        }
        // An earlier problem stands until a whole pass ends without one.
        if (!failed) this.problems.delete(owner_id);
        if (complete) {
          if (!this.again.get(owner_id)) return;
          delay = OUTBOX_RETRY_INITIAL_SECONDS;
          continue;
        }
        if (this.closed) return;
        if (this.moving.has(owner_id)) delay = OUTBOX_RETRY_INITIAL_SECONDS;
        await pause(delay, signal, (end) => this.pauses.set(owner_id, end));
        this.pauses.delete(owner_id);
        delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
      }
    } finally {
      // Leave in the same step as the decision to end, so a request cannot join a dead pass.
      this.again.delete(owner_id);
    }
  }
  /**
   * Lists the regular files. `whole` is false when a folder was absent or unreadable. `unsent`
   * names what never goes to the home, for the person who moves the Ticket.
   */
  private async scan(
    owner_id: string,
  ): Promise<{ found: FoundFile[]; unsent: string[]; whole: boolean }> {
    const root =
      this.options.home_for_owner?.(owner_id) ?? join(this.options.owners_root, owner_id);
    const found: FoundFile[] = [];
    const unsent: string[] = [];
    let whole = true;
    const folders = [...SYNCED_FOLDERS[this.options.scope]];
    while (folders.length) {
      const folder = folders.pop()!;
      let names: string[];
      try {
        names = (await readdir(contained_path(root, folder))).sort();
      } catch (error) {
        if (!absent(error) && !unreadable(error) && error_code(error) !== undefined) throw error;
        whole = false;
        if (!absent(error)) unsent.push(folder);
        continue;
      }
      for (const name of names) {
        const relative_path = `${folder}/${name}`;
        if (relative_path === CHECKOUT_RECORD) continue;
        try {
          const source = contained_path(root, relative_path);
          const info = await lstat(source, { bigint: true });
          if (info.isDirectory()) folders.push(relative_path);
          else if (info.isFile())
            found.push({
              relative_path,
              source,
              byte_count: Number(info.size),
              modified_ns: info.mtimeNs,
            });
          else unsent.push(relative_path);
        } catch (error) {
          // A symlink or an unsafe name never transfers. A vanished entry is seen next pass.
          if (!absent(error) && !unreadable(error) && error_code(error) !== undefined) throw error;
          // An entry that cannot be read is not proof that its file was deleted.
          if (unreadable(error)) whole = false;
          if (!absent(error)) unsent.push(relative_path);
        }
      }
    }
    return { found, unsent, whole };
  }
  /** The files of this owner that the home did not confirm in their present version. */
  async only_here(owner_id: string): Promise<string[]> {
    const { scope, store, files } = this.options;
    const inventory_owner = this.options.inventory_owner?.(owner_id) ?? owner_id;
    const confirmed = new Map(
      store.home_files(scope, inventory_owner).map((row) => [row.relative_path, row]),
    );
    const { found, unsent } = await this.scan(owner_id);
    const only_here = [...unsent];
    for (const file of found) {
      const row = confirmed.get(wire_path(scope, file.relative_path));
      if (row?.byte_count === file.byte_count && row.modified_ns === file.modified_ns) continue;
      const same = row && (await files.file_digest(file.source))[0] === row.sha256;
      if (!same) only_here.push(file.relative_path);
    }
    return only_here;
  }
  /** Returns false when a file changed under the pass, so another pass must follow. */
  private async pass(
    owner_id: string,
    signal: AbortSignal,
    report: (failure: SyncFailure) => void,
  ): Promise<boolean> {
    const { scope, store, files, transfer, warn } = this.options;
    const inventory_owner = this.options.inventory_owner?.(owner_id) ?? owner_id;
    const checked_ns = this.options.now_ns();
    const { found, unsent, whole } = await this.scan(owner_id);
    const held = new Map(
      store
        .home_files(scope, inventory_owner)
        .map(
          (row) =>
            [
              scope === 'ticket' ? row.relative_path : `${ARTIFACTS}/${row.relative_path}`,
              row,
            ] as const,
        )
        .filter(([relative_path]) =>
          SYNCED_FOLDERS[scope].some((folder) => relative_path.startsWith(`${folder}/`)),
        ),
    );
    let settled = true;
    const present = new Set(found.map((file) => file.relative_path));
    // A person can remove a file that fails.
    for (const path of this.problems.get(owner_id)?.keys() ?? [])
      if (path !== null && !present.has(path) && !held.has(path))
        this.problems.get(owner_id)!.delete(path);
    if (whole) {
      for (const [relative_path, row] of held) {
        if (present.has(relative_path)) continue;
        signal.throwIfAborted();
        try {
          await transfer.remove_ticket_file(
            {
              scope,
              owner_id,
              relative_path: row.relative_path,
              sha256: row.sha256,
              byte_count: row.byte_count,
            },
            signal,
          );
        } catch (error) {
          if (!refused(error)) {
            report({ path: relative_path, detail: describe(error) });
            throw error;
          }
          this.problems.get(owner_id)?.delete(relative_path);
          warn(
            `Home refused removal ${scope}=${owner_id} ${row.relative_path}: ${describe(error)}`,
          );
          continue;
        }
        store.forget_home_file(scope, inventory_owner, row.relative_path);
        this.problems.get(owner_id)?.delete(relative_path);
      }
    }
    const changed = found.filter((file) => {
      const row = held.get(file.relative_path);
      if (row?.byte_count === file.byte_count && row.modified_ns === file.modified_ns) return false;
      return this.refusals.get(`${owner_id}/${file.relative_path}`) !== file_version(file);
    });
    // After a server move, this machine can have sent nothing yet while the home has the files.
    const at_home = new Map<string, string>();
    if (scope === 'ticket' && held.size === 0 && changed.length)
      try {
        const listed = await this.list_slots.run(owner_id, signal, () =>
          transfer.list_ticket_files(owner_id, signal),
        );
        for (const file of listed.files) at_home.set(file.relative_path, file.sha256);
      } catch (error) {
        // The list only saves uploads. Without it, as with an older home, each file goes.
        signal.throwIfAborted();
        warn(`No list of the home's files ${scope}=${owner_id}: ${describe(error)}`);
      }
    const pending = changed.values();
    const upload = async (file: FoundFile) => {
      signal.throwIfAborted();
      try {
        const [sha256, byte_count] = await files.file_digest(file.source);
        signal.throwIfAborted();
        const row = held.get(file.relative_path);
        const relative_path = wire_path(scope, file.relative_path);
        if (
          at_home.get(relative_path) !== sha256 &&
          (row?.sha256 !== sha256 || row.byte_count !== byte_count)
        )
          await transfer.upload_ticket_file(
            { scope, owner_id, relative_path, sha256, byte_count },
            file.source,
            signal,
            () => {
              const problems = this.problems.get(owner_id);
              // This pass got as far as its files, so an earlier pass that failed as a whole is over.
              problems?.delete(null);
              for (const problem of problems?.values() ?? []) problem.moving = true;
            },
          );
        this.problems.get(owner_id)?.delete(file.relative_path);
        store.record_home_file(scope, {
          owner_id: inventory_owner,
          relative_path,
          sha256,
          byte_count,
          // A file written this recently can change again without a new timestamp.
          modified_ns:
            checked_ns - file.modified_ns <= BigInt(FILE_MODIFIED_WINDOW_NS)
              ? -1n
              : file.modified_ns,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        warn(`File not sent ${scope}=${owner_id} ${file.relative_path}: ${describe(error)}`);
        // A refusal or an unreadable file waits for a new version. Other failures retry. A file
        // of work on another machine waits for the next pass, because that work can come back.
        if (runs_elsewhere(error)) return;
        if (refused(error) || unreadable(error)) {
          this.refusals.set(`${owner_id}/${file.relative_path}`, file_version(file));
          this.problems.get(owner_id)?.delete(file.relative_path);
        } else {
          settled = false;
          report({ path: file.relative_path, detail: describe(error) });
        }
      }
    };
    if (scope === 'manager') {
      for (const file of pending) await upload(file);
    } else {
      // A following pass can replace or delete these paths only after all uploads settle.
      const results = await Promise.allSettled(
        Array.from({ length: Math.min(MAX_ARTIFACT_UPLOADS, changed.length) }, async () => {
          for (const file of pending)
            await this.upload_slots.run(owner_id, signal, () => upload(file));
        }),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    this.refused_files.set(owner_id, [
      ...found
        .filter(
          (file) => this.refusals.get(`${owner_id}/${file.relative_path}`) === file_version(file),
        )
        .map((file) => file.relative_path),
      ...unsent,
    ]);
    return settled;
  }
  sending(): boolean {
    return this.passes.size > 0;
  }
  stop(options: StopOptions): Promise<void> {
    this.closed = true;
    this.options.store.pending_events.off(this.activity, this.request);
    this.cancellation.abort();
    return observe_shutdown(
      this.settled(),
      options,
      `${this.options.scope} file sync remains unfinished at the shutdown deadline.`,
    );
  }
  async settled(): Promise<void> {
    await this.startup;
    while (this.passes.size) await Promise.allSettled([...this.passes.values()]);
  }
}
