import { failure_reason } from './logic/failure_reason.ts';
/** Native starts and stops retain custody independently of command/result retries. */
import { start_session } from '../../../conversation/backends/session.ts';
import { ticket_folder } from '../../../files/logic/ticket_folder.ts';
import type { WorkerSetupReport } from '../../wire.generated.ts';
import { same_reference } from '../../child_reference.ts';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fill_further_mirrors } from '../../../ticket_workspaces/filesystem/further_checkouts.ts';
import {
  BackendSpawnFailed,
  BackendInitializationTimeout,
  SessionLoadFailed,
  SystemNoticeReported,
} from '../../../conversation/backends/contracts.ts';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKEND_START_RETRY_DELAY_SECONDS } from './configuration.ts';
import { UNSENT_KILL_REPEAT_SECONDS } from '../../../worker_supervision/config.ts';
import { repeat_until_killed } from '../../../worker_supervision/repeat_stop.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type {
  ChildReference,
  HomeList,
  StartRun,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import type { TicketMove } from '../transport/ticket_file_arrival.ts';
import {
  add_arrival_notice,
  clear_arrival_notice,
  read_arrival_notice,
  requested_move,
} from '../transport/ticket_file_arrival.ts';
import { add_repositories_before_start } from './ticket_code.ts';
import { localize_start, supervisor_folder } from './localization.ts';
import type {
  MachineNativeChildrenContract,
  MachineNativeChildrenOptions,
  MachineRunningChild,
  StartNotice,
} from './contracts.ts';
import { MachineChildAdmissionRefused, MachinePermissionDenied } from './contracts.ts';
import { remember_model_catalog_failure } from '../../../conversation/backends/catalog_cleanup.ts';
import { workspace_identity } from '../../../ticket_workspaces/filesystem.ts';
import { same_workspace } from './workspaces.ts';
import {
  child_owner,
  child_owner_start_key,
  child_ticket_id,
  workspace_ticket_id,
} from './logic/child_owner.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
const FRESH_COPY_TEXT =
  'The old Ticket checkout is gone. This is a fresh copy. Check the work against the Ticket artifacts before the next step.';
function wait_with_notices(child: MachineRunningChild, parts: readonly StartNotice[]): void {
  if (!parts.length) {
    delete child.notice;
    return;
  }
  child.notice = {
    text: parts.map(({ text }) => text).join('\n\n'),
    parts,
    delivered() {
      const waiting = child.notice?.parts ?? [];
      wait_with_notices(
        child,
        waiting.filter((part) => !parts.includes(part)),
      );
      for (const { clear } of waiting.filter((part) => parts.includes(part)))
        // A failure to clear a marker must not replay an accepted turn.
        void Promise.resolve()
          .then(clear)
          .catch((error: unknown) => console.warn('Cannot clear a start notice', error));
    },
  };
}

interface Entry {
  /** The program and its account, also before the program runs. */
  account: string;
  reference: ChildReference;
  owner: MachineChildOwner;
  retiring: boolean;
  stopped: boolean;
  preparation?: AbortController;
  child: MachineRunningChild | null;
  start: Promise<MachineRunningChild> | undefined;
  stop: Promise<void> | undefined;
  /** Why the last stop could not kill this process. Its owner starts no other agent until then. */
  unkilled?: string;
  native_stop: Promise<void> | undefined;
}
export class MachineNativeChildren implements MachineNativeChildrenContract {
  private readonly options: MachineNativeChildrenOptions;
  private readonly entries = new Map<string, Entry>();
  /** Keyed by `child_owner_start_key`, so each Ticket, the Chief and each Manager start alone. */
  private readonly owner_start_locks = new Map<string, { lock: FifoLock; users: number }>();
  private readonly starts = new Set<Promise<MachineRunningChild>>();
  private closed = false;
  private readonly closing = new AbortController();
  private cleanup: Promise<void> | undefined;
  private readonly logged_failures = new Set<unknown>();
  private readonly callback_failures = new Set<unknown>();
  private faulted = false;
  private actual = Promise.withResolvers<void>();
  private actual_failed = false;
  constructor(options: MachineNativeChildrenOptions) {
    this.options = options;
    void this.actual.promise.catch(() => {});
  }
  get admission_stopped(): boolean {
    return this.closed;
  }
  get(child_id: string): MachineRunningChild | null {
    return this.entries.get(child_id)?.child ?? null;
  }
  retained_children(): readonly MachineRunningChild[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.child === null ? [] : [entry.child],
    );
  }
  /** Also true while a start prepares, and until a stop is proven. */
  uses_account(program: string, account_id: string): boolean {
    return [...this.entries.values()].some(({ account }) => account === `${program}/${account_id}`);
  }
  is_retiring(child_id: string): boolean {
    return this.entries.get(child_id)?.retiring ?? false;
  }
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild {
    const entry = this.entries.get(child_id ?? ''),
      child = entry?.child;
    const expected = Buffer.from(child?.capability ?? ''),
      supplied = Buffer.from(capability ?? '');
    if (
      !child ||
      entry!.preparation ||
      entry!.retiring ||
      capability === null ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new MachinePermissionDenied('unknown executor child capability');
    return child;
  }
  start(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild> {
    if (this.closed)
      return Promise.reject(new MachineChildAdmissionRefused('executor is quiescing'));
    const owner = child_owner(input.resolved_start);
    const ticket_id = child_ticket_id(owner);
    const key = child_owner_start_key(owner);
    let holder = this.owner_start_locks.get(key);
    if (!holder) {
      holder = { lock: new FifoLock(), users: 0 };
      this.owner_start_locks.set(key, holder);
    }
    holder.users++;
    const acquired = holder;
    const task = acquired.lock
      .run(async () => {
        if (ticket_id !== null) await this.options.worker_cleanup.refresh(ticket_id);
        for (let attempt = 0; ; attempt++) {
          try {
            return await this.start_admitted(reference, input, invoking, owner);
          } catch (error) {
            if (!(error instanceof BackendInitializationTimeout) || attempt === 2) throw error;
            await pause(BACKEND_START_RETRY_DELAY_SECONDS * 1000);
          }
        }
      })
      .finally(() => {
        if (--acquired.users === 0 && this.owner_start_locks.get(key) === acquired)
          this.owner_start_locks.delete(key);
        this.starts.delete(task);
      });
    this.starts.add(task);
    return task;
  }
  private start_admitted(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
    owner: MachineChildOwner,
  ): Promise<MachineRunningChild> {
    if (this.closed)
      return Promise.reject(new MachineChildAdmissionRefused('executor is quiescing'));
    if (this.entries.has(reference.child_id))
      return Promise.reject(new BackendSpawnFailed('child identity already has a native start'));
    if (input.resolved_start.conversation_id !== reference.conversation_id)
      return Promise.reject(new Error('child conversation mismatch'));
    const ticket_id = child_ticket_id(owner);
    if (
      ticket_id !== null &&
      [...this.entries.values()].some((entry) => child_ticket_id(entry.owner) === ticket_id)
    )
      return Promise.reject(new BackendSpawnFailed('Ticket already has a retained source child'));
    const key = child_owner_start_key(owner);
    if (this.unkilled_entries().some((entry) => child_owner_start_key(entry.owner) === key))
      return Promise.reject(
        new BackendSpawnFailed('Conversation already has retained agent process custody'),
      );
    const { backend_key, account_id } = input.resolved_start;
    const entry: Entry = {
      account: `${backend_key}/${account_id ?? backend_key}`,
      reference,
      owner,
      retiring: false,
      stopped: false,
      child: null,
      start: undefined,
      stop: undefined,
      native_stop: undefined,
    };
    this.entries.set(reference.child_id, entry);
    const task = Promise.resolve().then(() => this.start_native(entry, input, invoking));
    entry.start = task;
    void task.catch(() => {});
    return task;
  }
  private async start_native(
    entry: Entry,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild> {
    let release_launch: import('./backend_launch_guard.ts').LaunchLease | undefined;
    const capability = randomBytes(32).toString('base64url');
    const ticket_id = child_ticket_id(entry.owner);
    const workspace_ticket = workspace_ticket_id(entry.owner);
    // This machine declares a Worker's setup to the home server. Reports go in order and never hold
    // the start back. The home server ignores a report after this start settles, and an
    // older home server refuses the route, so a failed report only costs the display.
    let reports = Promise.resolve();
    const report_setup = (step: WorkerSetupReport['step']) => {
      reports = reports
        .then(() => this.options.report_worker_setup(entry.reference, step))
        .catch((error: unknown) => console.warn(`Worker setup report (${step}) failed`, error));
    };
    try {
      this.assert_start(entry);
      report_setup('preparing_workspace');
      // Refuses a backend this machine does not run before anything is written.
      const native_home = this.options.native_skill_home(
        input.resolved_start.backend_key,
        input.resolved_start.account_id,
      );
      let generation: string;
      try {
        const snapshot = { ...input.canonical_skill_snapshot };
        if (snapshot.personal_version) {
          const transfer = this.options.skill_transfer;
          if (!transfer) throw new Error('Personal skill transfer unavailable.');
          await this.bring(
            entry,
            async (signal) => {
              let waiting = false;
              snapshot.personal_version = await transfer.for_start(signal, () => {
                waiting = true;
                report_setup('waiting_for_skills');
              });
              if (waiting) report_setup('preparing_workspace');
            },
            'Skill update failed.',
          );
        }
        generation = await this.options.skills.install_native_skill_snapshot(snapshot, {
          root: this.options.paths.root,
          native_home: native_home.path,
          native_skills_directory: native_home.skills_directory,
          skill_form: native_home.skill_form,
          owner_kind: entry.owner.kind,
          ...(this.options.paths.server_folders === null
            ? {}
            : {
                legacy_server_skill_parent: dirname(
                  dirname(this.options.paths.server_folders.tickets),
                ),
              }),
        });
      } catch (error) {
        throw new BackendSpawnFailed(
          `Canonical skill bootstrap failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // Join a speculative fetch outside the machine-wide lock. Other workspaces stay available.
      const repository_url = input.workspace_repository?.repository_url;
      if (workspace_ticket && repository_url) {
        const pending = this.options.workspace_git.pending_mirror?.(repository_url);
        if (pending) await pending;
      }
      if (workspace_ticket && input.workspace_repository?.further?.length)
        await this.bring(
          entry,
          async (signal) => {
            await add_repositories_before_start(
              { ticket_id: workspace_ticket, repository: input.workspace_repository! },
              signal,
              {
                ticket_folders: this.options.paths.ticket_folders,
                workspace_lock: this.options.workspace_lock,
                workspace: { git_execution: this.options.workspace_git },
                tell_worker: (id, words) => this.tell_worker(id, words),
              },
            );
            await fill_further_mirrors(
              ticket_folder(this.options.paths.ticket_folders, workspace_ticket),
              input.workspace_repository,
              {
                signal,
                git_execution: this.options.workspace_git,
                mirror_root: join(this.options.paths.root, 'cache', 'git-mirrors'),
              },
            );
          },
          'The repositories of the Ticket are not ready.',
        );
      const backend = input.resolved_start.backend_key;
      if (this.options.backend_launch_guard) {
        // Never hold the machine-wide workspace lock while a backend update finishes.
        this.assert_start(entry);
        entry.preparation = new AbortController();
        let held = false;
        try {
          release_launch = await this.options.backend_launch_guard.begin_launch(
            backend,
            entry.preparation.signal,
            () => {
              if (!held) report_setup('waiting_for_program');
              held = true;
            },
          );
          if (held) report_setup('preparing_workspace');
        } catch (error) {
          this.assert_start(entry);
          throw error;
        }
        delete entry.preparation;
      }
      const move = requested_move(input);
      if (workspace_ticket !== null && move !== null)
        await this.bring_ticket_files(entry, workspace_ticket, move);
      if (input.home_list !== undefined) await this.bring_home(entry, input, input.home_list);
      let fresh_copy_delivered: (() => void) | undefined;
      let manager_frame_written = false;
      const pending: { clone?: (signal: AbortSignal) => Promise<void> } = {};
      const overlap =
        ticket_id &&
        repository_url &&
        input.vendor_session_cursor == null &&
        process.platform === 'linux';
      const prepared = await this.options.workspace_lock.run(async () => {
        this.assert_start(entry);
        const uncertainty =
          ticket_id === null ? undefined : this.options.worker_cleanup.uncertainty(ticket_id);
        if (uncertainty !== undefined)
          throw new BackendSpawnFailed(
            `Previous Worker cleanup is not proven for this Ticket. ${uncertainty}`,
          );
        const localized_start = await localize_start(
          input,
          entry.reference,
          capability,
          generation,
          {
            ...this.options,
            on_fresh_copy: (delivered) => {
              fresh_copy_delivered = delivered;
            },
            on_manager_frame_written: () => {
              manager_frame_written = true;
            },
            tell_worker: (words) =>
              add_arrival_notice(
                ticket_folder(this.options.paths.ticket_folders, workspace_ticket!),
                words,
              ),
            ...(overlap
              ? {
                  defer_clone: (finish) => {
                    pending.clone = finish;
                  },
                }
              : {}),
            on_failure: (error) => this.record_failure(error),
          },
        );
        this.assert_start(entry);
        const managed =
          ticket_id !== null &&
          new Map(input.resolved_start.role_materials?.identity_environment_variables ?? []).get(
            'PLAN_TICKET_WORKSPACE_MANAGED',
          ) === '1';
        const workspace = managed
          ? workspace_identity(ticket_folder(this.options.paths.ticket_folders, ticket_id))
          : null;
        const factory = this.options.factory(localized_start, release_launch);
        if (pending.clone && !factory.can_overlap_checkout) {
          await this.finish_checkout(entry, pending.clone);
          delete pending.clone;
        }
        return { localized_start, workspace, factory };
      });
      const register = async () => {
        this.assert_start(entry);
        if (prepared.workspace !== null) {
          try {
            await this.options.register_workspace(entry.reference, prepared.workspace);
          } catch (error) {
            throw new BackendSpawnFailed(
              `Workspace registration failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        report_setup('starting_worker');
      };
      if (!pending.clone) await register();
      const arrival_folder =
        ticket_id !== null
          ? ticket_folder(this.options.paths.ticket_folders, ticket_id)
          : ['conversation', 'reviewer', 'subagent'].includes(entry.owner.kind)
            ? null
            : prepared.localized_start.workspace_folder;
      const child = await this.options.workspace_lock.run(async () => {
        // Nothing may wait between this read and the new child, or `tell_worker` finds neither.
        const arrival = arrival_folder === null ? null : await read_arrival_notice(arrival_folder);
        this.assert_start(entry);
        if (
          prepared.workspace !== null &&
          !same_workspace(
            workspace_identity(ticket_folder(this.options.paths.ticket_folders, ticket_id!)),
            prepared.workspace,
          )
        )
          throw new BackendSpawnFailed('Ticket workspace changed before native start');
        const localized_start = prepared.localized_start;
        this.options.on_backend_launch?.(backend);
        const native = prepared.factory({
          resolved_start: localized_start,
          event_sink: this.options.event_sink(entry.reference),
          message_files: this.options.message_files,
        });
        const child: MachineRunningChild = {
          reference: entry.reference,
          capability,
          native,
          owner: entry.owner,
          launch_input: input,
          localized_start,
          workspace: prepared.workspace,
          manager_frame_written,
          lock: new FifoLock(),
          active_turn: null,
          pending_agent_turn: null,
          open_tool_calls: new Set(),
          background_task_ids: new Set(),
          model: localized_start.model,
          reasoning_effort: localized_start.reasoning_effort,
          asks_first: localized_start.asks_first === true,
        };
        const notices: StartNotice[] = [];
        if (fresh_copy_delivered)
          notices.push({ text: FRESH_COPY_TEXT, clear: fresh_copy_delivered });
        if (arrival !== null)
          notices.push(this.arrival_notice(entry.reference, arrival_folder!, arrival));
        wait_with_notices(child, notices);
        if (pending.clone) entry.preparation = new AbortController();
        entry.child = child;
        return child;
      });
      await child.lock.run(async () => {
        this.assert_start(entry);
        const clone = pending.clone;
        const cursor = input.vendor_session_cursor ?? null;
        if (!clone) {
          invoking();
          await start_session(child.native, child.localized_start, {
            vendor_session_cursor: cursor,
            ...(child.notice ? { notice: child.notice } : {}),
          });
        } else {
          const root = ticket_folder(this.options.paths.ticket_folders, ticket_id!);
          const verify = () => {
            this.assert_start(entry);
            if (!same_workspace(workspace_identity(root, { create: false }), prepared.workspace!))
              throw new BackendSpawnFailed('Ticket workspace changed during native start');
          };
          const checkout = this.options.workspace_lock.run(async () => {
            verify();
            await this.finish_checkout(entry, clone);
            verify();
          });
          // The transport can fail before it reaches the gate. Retain the checkout until
          // both operations settle, with no child capability or model thread before admission.
          void checkout.catch(() => {});
          try {
            await child.native.start(child.localized_start, {
              vendor_session_cursor: cursor,
              before_thread: async () => {
                await checkout;
                await register();
                verify();
                invoking();
                delete entry.preparation;
              },
            });
            if (entry.preparation)
              throw new BackendSpawnFailed('Backend skipped workspace admission');
          } finally {
            entry.preparation?.abort();
            await checkout.catch(() => {});
          }
        }
      });
      this.options.old_copies?.started(backend, child.localized_start.workspace_folder);
      return child;
    } catch (error) {
      if (entry.child !== null) {
        entry.retiring = true;
        entry.preparation?.abort();
        try {
          await this.stop_locked(entry);
        } catch (cleanup) {
          this.stop_failed_start(entry);
          // No agent started, so the answer says that. It also frees the start place at the home.
          if (error instanceof SessionLoadFailed) throw error;
          throw new BackendSpawnFailed(error instanceof Error ? error.message : String(error), {
            cause: new AggregateError([error, cleanup], 'Native start and cleanup failed.'),
          });
        }
      }
      if (this.entries.get(entry.reference.child_id) === entry)
        this.forget_entry(entry.reference.child_id);
      throw error;
    } finally {
      release_launch?.();
    }
  }
  private arrival_notice(reference: ChildReference, folder: string, text: string): StartNotice {
    return {
      text,
      // The Worker has it now, and a person reads the same words in the conversation.
      clear: async () => {
        await this.options
          .event_sink(reference)
          .report(null, new SystemNoticeReported({ notice_text: text }));
        await clear_arrival_notice(folder, text);
      },
    };
  }
  /** With the next message, also when the Worker runs already or starts again before that. */
  async tell_worker(ticket_id: string, words: string): Promise<void> {
    const folder = ticket_folder(this.options.paths.ticket_folders, ticket_id);
    await add_arrival_notice(folder, words);
    const child = this.retained_children().find(
      ({ owner }) => child_ticket_id(owner) === ticket_id,
    );
    // A start that just read the saved notice has these words already.
    if (!child || child.notice?.text.includes(words)) return;
    wait_with_notices(child, [
      ...(child.notice?.parts ?? []),
      this.arrival_notice(child.reference, folder, words),
    ]);
  }
  /** The start has its answer. Its process still holds this owner until the kill is sent. */
  private stop_failed_start(entry: Entry): void {
    // The first stop failed just now. A pause also lets the waiting prompt read why the start failed.
    const task = pause(UNSENT_KILL_REPEAT_SECONDS * 1000, undefined, {
      signal: this.closing.signal,
    })
      .catch(() => {})
      .then(() => this.stop_until_killed(() => this.stop_locked(entry)));
    entry.stop = task;
    void task.then(
      () => {
        // Without this, the home keeps the dead agent and refuses the next message too.
        if (this.entries.get(entry.reference.child_id) === entry)
          this.options.finish_stop(entry.reference);
      },
      () => {
        if (entry.stop === task) entry.stop = undefined;
      },
    );
  }
  /** Outside the workspace lock, so large files of one Ticket do not hold the other starts. */
  private async bring_ticket_files(
    entry: Entry,
    ticket_id: string,
    move: TicketMove,
  ): Promise<void> {
    if (!this.options.bring_ticket_files)
      throw new BackendSpawnFailed("This machine cannot bring the moved Ticket's files");
    const bring = this.options.bring_ticket_files;
    await this.bring(
      entry,
      (signal) => bring(ticket_id, move, signal),
      'The Ticket moved, but its files did not arrive on this machine. Restart the Ticket to try again.',
    );
  }
  /** An agent never starts in an empty or half home. */
  private async bring_home(entry: Entry, input: StartRun, list: HomeList): Promise<void> {
    const { owner } = entry;
    const { bring_home, paths, workspace_lock } = this.options;
    if (!bring_home || (owner.kind !== 'chief' && owner.kind !== 'manager'))
      throw new BackendSpawnFailed('This machine cannot bring the moved home');
    if (input.move_id === undefined)
      throw new Error('The home did not name the move of this agent');
    const move = { move_id: input.move_id, move_note: input.move_note ?? null };
    await this.bring(
      entry,
      async (signal) => {
        const folder = await workspace_lock.run(async () =>
          supervisor_folder(paths, owner, {
            previous_manager_id: input.previous_manager_id,
            resuming: false,
          }),
        );
        await bring_home(owner.kind === 'chief' ? 'chief' : owner.id, folder, list, move, signal);
      },
      'The agent moved, but its home did not arrive on this machine. Send a message, or move it to this machine again, to try again.',
    );
  }
  private async bring(
    entry: Entry,
    work: (signal: AbortSignal) => Promise<void>,
    failure: string,
  ): Promise<void> {
    this.assert_start(entry);
    entry.preparation = new AbortController();
    try {
      await work(entry.preparation.signal);
    } catch (error) {
      this.assert_start(entry);
      throw new BackendSpawnFailed(
        `${failure} ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    delete entry.preparation;
    this.assert_start(entry);
  }
  private async finish_checkout(
    entry: Entry,
    clone: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    try {
      await clone(entry.preparation?.signal ?? new AbortController().signal);
    } catch (error) {
      this.assert_start(entry);
      if (error instanceof ServerLifecycleError) throw error;
      throw new BackendSpawnFailed(
        `Ticket worktree unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  private assert_start(entry: Entry): void {
    if (this.closed) throw new MachineChildAdmissionRefused('executor is quiescing');
    if (entry.retiring || entry.preparation?.signal.aborted)
      throw new MachineChildAdmissionRefused('source child identity is retiring');
  }
  begin_retirement(reference: ChildReference, ends_work = false): void {
    const entry = this.entries.get(reference.child_id);
    if (entry && same_reference(entry.reference, reference)) {
      entry.retiring = true;
      entry.preparation?.abort();
      entry.child?.pending_agent_turn?.cancelled.abort();
      if (ends_work) entry.child?.native.end_work?.();
    }
  }
  stop_child(reference: ChildReference, invoking: () => void): Promise<void> {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return Promise.resolve();
    entry.retiring = true;
    entry.preparation?.abort();
    if (entry.stop) {
      const stopped = entry.stop;
      return Promise.resolve().then(() => {
        invoking();
        return stopped;
      });
    }
    const task = Promise.resolve().then(async () => {
      await entry.start?.catch(() => {});
      await this.stop_until_killed(() => this.stop_locked(entry, invoking));
    });
    entry.stop = task;
    void task.catch(() => {
      if (entry.stop === task) entry.stop = undefined;
    });
    return entry.stop;
  }
  /** Only this owner waits for the kill. The end of this machine code ends the wait. */
  private stop_until_killed(stop: () => Promise<void>): Promise<void> {
    return repeat_until_killed(
      stop,
      this.closing.signal,
      (error) => error instanceof MachineChildAdmissionRefused,
    );
  }
  private async stop_locked(entry: Entry, invoking?: () => void): Promise<void> {
    if (entry.stopped) {
      invoking?.();
      return;
    }
    if (entry.child) await entry.child.lock.run(() => this.stop_process(entry, invoking));
    else entry.stopped = true;
  }
  async stop_before_calls(reference: ChildReference): Promise<void> {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return;
    entry.preparation?.abort();
    await this.stop_until_killed(() => this.stop_process(entry));
  }
  stop_native(reference: ChildReference): Promise<void> {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return Promise.resolve();
    entry.preparation?.abort();
    return this.stop_process(entry).catch((error: unknown) => {
      if (error instanceof ServerLifecycleError) throw error;
      throw Object.assign(new ServerLifecycleError('Mac native cleanup failed.'), { cause: error });
    });
  }
  /** Host shutdown closes the process before a provider call can release its lock. */
  private stop_process(entry: Entry, invoking?: () => void): Promise<void> {
    if (entry.stopped || entry.child === null) {
      invoking?.();
      return Promise.resolve();
    }
    if (entry.native_stop) {
      invoking?.();
      return entry.native_stop;
    }
    const native = entry.child.native;
    const task = Promise.resolve()
      .then(() => {
        invoking?.();
        return native.stop();
      })
      .catch((error: unknown) => {
        // A driver can still wait for the exit of a process that hangs after its kill.
        if (!this.options.kill_accepted?.(entry.reference.child_id)) throw error;
      })
      .then(() => {
        entry.stopped = true;
        if (entry.unkilled !== undefined)
          console.warn(`Agent is stopped now: conversation=${entry.reference.conversation_id}`);
      });
    entry.native_stop = task;
    void task.catch((error) => {
      if (!(error instanceof MachineChildAdmissionRefused)) this.note_unkilled(entry, error);
      if (entry.native_stop === task) entry.native_stop = undefined;
    });
    return entry.native_stop;
  }
  /** Only this process's owner is blocked. Every other agent here continues. */
  private note_unkilled(entry: Entry, error: unknown): void {
    const reason = failure_reason(error);
    // Repeated stops of one process give one log line and one report.
    if (entry.unkilled === undefined) {
      const { conversation_id } = entry.reference;
      console.warn(`Agent could not be stopped yet: conversation=${conversation_id}`, error);
      const worker = entry.owner.kind === 'ticket';
      this.options.report_failure?.(
        worker ? 'worker_stop_failed' : 'command_failed',
        (worker ? '' : 'Stop agent: ') + reason,
      );
    }
    entry.unkilled = reason;
  }
  private unkilled_entries(): Entry[] {
    return [...this.entries.values()].filter(
      (entry) => entry.unkilled !== undefined && !entry.stopped,
    );
  }
  unkilled_children(): readonly WorkerCleanupUncertainty[] {
    return this.unkilled_entries().map((entry) => ({
      ticket_id: child_ticket_id(entry.owner) ?? '',
      conversation_id: entry.reference.conversation_id,
      reason: entry.unkilled!,
    }));
  }
  private forget_entry(child_id: string): void {
    this.entries.delete(child_id);
    void this.options.github?.forget(child_id).catch(() => {});
  }
  retire(reference: ChildReference): void {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return;
    if (!entry.stopped) throw new ServerLifecycleError('Native child has not stopped.');
    this.forget_entry(reference.child_id);
  }
  private record_failure(error: unknown, notify = true): void {
    const errors = new Set<unknown>();
    remember_model_catalog_failure(errors, error);
    for (const cause of errors)
      if (!this.logged_failures.has(cause)) {
        this.logged_failures.add(cause);
        console.warn('Mac native cleanup failed:', cause);
      }
    if (notify && !this.faulted) {
      this.faulted = true;
      this.closed = true;
      this.closing.abort();
      try {
        this.options.on_failure(error instanceof Error ? error : new Error(String(error)));
      } catch (callback) {
        remember_model_catalog_failure(this.callback_failures, callback);
        this.record_failure(callback, false);
      }
    }
  }
  stop(options: StopOptions): Promise<void> {
    if (!this.cleanup && this.actual_failed) {
      this.actual = Promise.withResolvers<void>();
      this.actual_failed = false;
      void this.actual.promise.catch(() => {});
    }
    const actual = this.actual;
    this.closed = true;
    this.closing.abort();
    const entries = [...this.entries.values()];
    for (const entry of entries) {
      entry.retiring = true;
      entry.preparation?.abort();
      entry.child?.pending_agent_turn?.cancelled.abort();
    }
    // Every call retries retained native/publisher close capabilities, even while
    // the original actual chain still joins a provider start that needs that stop.
    const observe = (operation: () => Promise<void>, bounded: boolean) =>
      Promise.resolve()
        .then(operation)
        .catch((error) => {
          if (!bounded || !(error instanceof ShutdownDeadlineExceeded)) this.record_failure(error);
          throw error;
        });
    const observations = [
      observe(() => this.options.skills.stop(options), true),
      ...entries.map((entry) => observe(() => this.stop_process(entry), false)),
    ];
    if (!this.cleanup) {
      const task = Promise.resolve().then(async () => {
        // Reentrant factory construction can publish a child after stop was called,
        // but before this chain starts. Fence and stop that actual handle too.
        const first_stops = await Promise.allSettled(
          entries.map((entry) => this.stop_process(entry)),
        );
        for (const result of first_stops)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        const skills_actual = this.options.skills.settled();
        void skills_actual.catch(() => {});
        await Promise.allSettled([...this.starts]);
        await Promise.allSettled(entries.map((entry) => entry.start));
        const children = await Promise.allSettled(entries.map((entry) => this.stop_process(entry)));
        const skills = await Promise.allSettled([skills_actual]);
        for (const result of skills)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        for (const result of children)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        const unfinished = [...children, ...skills].filter(
          (result) => result.status === 'rejected',
        );
        if (unfinished.length || this.callback_failures.size)
          throw new AggregateError(
            [...unfinished.map((result) => result.reason), ...this.callback_failures],
            'Native children did not stop.',
          );
        actual.resolve();
      });
      this.cleanup = task;
      void task.catch((error: unknown) => {
        if (this.cleanup === task) {
          this.cleanup = undefined;
          this.actual_failed = true;
          actual.reject(error);
        }
        this.record_failure(error);
      });
    }
    return observe_shutdown(
      Promise.all([this.cleanup, ...observations]).catch((error: unknown) => {
        if (error instanceof ServerLifecycleError) throw error;
        throw Object.assign(new ServerLifecycleError('Mac native cleanup failed.'), {
          cause: error,
        });
      }),
      options,
      'Mac native children remain unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.actual.promise;
  }
}
