/** Local presence and the independently scheduled lease to the VPS. */
import type { SimulatorClones } from '../simulators/clones.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  observe_shutdown,
  is_shutdown_business_cancellation,
} from '../../../conversation/shutdown.ts';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type {
  JsonObject,
  ExecutorIdentity,
  ExecutorRefusal,
  LeaseRequest,
  MacLocalStatus,
  MacUpdateCheck,
  ServerMoveNotice,
  WorkingTurn,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import type { AsyncCommandJournal } from '../storage/journal_contracts.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import {
  LEASE_INTERVAL_SECONDS,
  RECONNECT_LEASE_SECONDS,
  ACTIVATION_LEASE_SECONDS,
  RECONNECT_WINDOW_SECONDS,
  LEASE_CONTINUITY_SECONDS,
  HOME_PING_MILLISECONDS,
  MAX_LEASE_WAITING_CONVERSATIONS,
  MAX_WORKSPACE_STATE_IDS,
} from '../configuration.ts';
import { TICKET_ID_PATTERN, type WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import type { MachineHttpClient } from './http.ts';
import { says_removed } from './errors.ts';
import { failure_detail } from '../failure_detail.ts';
import { ConnectionDiagnostics } from './diagnostics.ts';

const WORKSPACE_CLEANUP_INTERVAL_SECONDS = 600;
/** How long one answer about the listed folders stands while the list stays the same. */
const WORKSPACE_STATES_READ_INTERVAL_SECONDS = 60;

/**
 * Every Ticket folder on this disk that cleanup can still act on. In the server's own Ticket
 * folder, the folders of other machines' Tickets hold only served files. The server answers for
 * them once their Ticket ends. A folder that holds exactly `logs` is left out: cleanup keeps it
 * whatever its state says (`only logs remain` in ticket_workspaces/filesystem/retirement.ts), so
 * asking the home about it costs bytes and decides nothing.
 */
async function local_workspace_ticket_ids(root: string): Promise<string[]> {
  let names: Dirent[];
  try {
    const status = await lstat(root);
    if (!status.isDirectory() || status.isSymbolicLink()) return [];
    names = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
  const owners = new Set<string>();
  const pattern = new RegExp(`^(${TICKET_ID_PATTERN})(?:-|$)`);
  for (const entry of names) {
    const { name } = entry;
    const match = pattern.exec(name);
    if (!match || !entry.isDirectory()) continue;
    try {
      // The same exact test as the cleanup: one entry, named logs. A folder that cannot be
      // read stays listed, as cleanup decides about it folder by folder.
      const entries = await readdir(join(root, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw error;
        return null;
      });
      if (entries?.join('/') === LOGS_DIRECTORY) continue;
      owners.add(match[1]!);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  return [...owners].sort();
}

export class MachinePresence {
  readonly identity: ExecutorIdentity;
  readonly process_id: number;
  readonly now: () => number;
  private readonly outbox_delivery: (() => JsonObject) | undefined;
  lease_accepted_at_mac_ms: number | null = null;
  last_lease_failure: string | null = null;
  refusal: ExecutorRefusal | null = null;
  private accepted_lease = false;
  /**
   * Time in contact with the home. Two accepted leases close together prove the time between
   * them. An absence or a sleep leaves a longer gap, which adds nothing.
   */
  contact_ms = 0;
  private last_contact_at: number | null = null;
  agent_started_turns = false;
  native_timers = false;
  constructor(
    identity: ExecutorIdentity,
    now = Date.now,
    process_id = process.pid,
    outbox_delivery?: () => JsonObject,
  ) {
    this.identity = identity;
    this.now = now;
    this.process_id = process_id;
    this.outbox_delivery = outbox_delivery;
  }
  leased(): boolean {
    return this.accepted_lease;
  }
  accepted(agent_started_turns = false, native_timers = false): void {
    this.agent_started_turns = agent_started_turns;
    this.native_timers = native_timers;
    this.accepted_lease = true;
    const at = performance.now();
    const gap = at - (this.last_contact_at ?? at);
    if (gap <= LEASE_CONTINUITY_SECONDS * 1000) this.contact_ms += gap;
    this.last_contact_at = at;
    this.lease_accepted_at_mac_ms = this.now();
    this.last_lease_failure = null;
    this.refusal = null;
  }
  failed(failure: string, refusal: ExecutorRefusal | null = null): void {
    this.accepted_lease = false;
    this.agent_started_turns = false;
    this.native_timers = false;
    this.last_lease_failure = failure;
    if (refusal !== null) this.refusal = refusal;
  }
  status(admission_stopped: boolean): MacLocalStatus {
    return {
      identity: this.identity,
      process_id: this.process_id,
      lease_accepted_at_mac_ms: this.lease_accepted_at_mac_ms,
      last_lease_failure: this.last_lease_failure,
      refusal: this.refusal,
      admission_stopped,
      // Installed readers of this status require the field.
      going_to_sleep: false,
      ...(this.outbox_delivery ? { outbox_delivery: this.outbox_delivery() } : {}),
    };
  }
}
export interface MachineLeaseOptions {
  readonly simulators?: Pick<SimulatorClones, 'ticket_ids' | 'public_key'>;
  readonly client: Pick<MachineHttpClient, 'lease' | 'workspace_states' | 'ping'>;
  readonly workspace_root: string;
  readonly presence: MachinePresence;
  /** The driver kinds this machine runs, advertised on every lease. */
  readonly driver_kinds: readonly string[];
  readonly outbox: Pick<OutboxStore, 'pending_count' | 'pending_conversations' | 'oldest_age_ms'>;
  readonly journal: Pick<AsyncCommandJournal, 'poll_cursor' | 'lower_poll_cursor'>;
  readonly runner: {
    readonly admission_stopped: boolean;
    readonly cleanup_uncertainties: readonly WorkerCleanupUncertainty[];
    readonly legacy_cleanup_notice: string | null;
    working_turns(): readonly WorkingTurn[];
    refresh_worker_cleanup(): Promise<unknown>;
    cleanup_workspaces(states: readonly WorkspaceState[], now: number): Promise<void>;
    seal(): void;
  };
  readonly can_sleep: () => boolean;
  readonly deleted_manager_folders: { cleanup(signal: AbortSignal): Promise<void> };
  readonly removed_accounts?: { cleanup(signal: AbortSignal): Promise<void> };
  readonly deleted_chat_folders?: { cleanup(signal: AbortSignal): Promise<void> };
  readonly updates: { offer(update: MacUpdateCheck): void };
  /** Each accepted lease hands its server move notice, or null, to the move runner. */
  readonly server_move?: { notice(notice: ServerMoveNotice | null): void };
  /** After each accepted lease, so the host can follow a server address that changed. */
  readonly skill_issues?: () => boolean;
  readonly skill_transfer?: { installed: string; ensure(version: string): Promise<void> };
  readonly after_lease?: (connections_copy: string | null) => void;
  /** What each accepted lease says: do the agents here use the sign-ins of the home? */
  readonly use_home_sign_ins?: (in_use: boolean) => void;
  readonly replaced: () => void;
  readonly staff_command?: boolean;
  readonly holds_old_server?: boolean;
  readonly messages?: () => boolean;
  /** The server that this machine knew before the request. */
  readonly known_server?: () => string | null;
  /** That same server says that it removed this machine. */
  readonly removed?: (server_id: string) => Promise<void>;
  readonly on_failure: (error: unknown) => void;
  readonly warn: (message: string) => void;
}
export class MachineLeaseLoop {
  private readonly options: MachineLeaseOptions;
  private readonly diagnostics: ConnectionDiagnostics;
  private readonly cancellation = new AbortController();
  private task: Promise<void> | undefined;
  private lease: Promise<boolean> | undefined;
  private wakeup = new AbortController();
  private reconnect_until = 0;
  private activation_until = 0;
  private offered = false;
  private away = true;
  private pinging: Promise<boolean> | undefined;
  /** A dropped command poll sees a home stop even while the lease loop sleeps.
   * Repeated failures cannot extend the window. Only a successful lease resets it. */
  reconnect(): void {
    if (this.closed || this.reconnect_until !== 0) return;
    this.reconnect_until = performance.now() + RECONNECT_WINDOW_SECONDS * 1000;
    this.wake();
  }
  wake(): void {
    this.wakeup.abort();
  }
  private workspace_cleanup: Promise<void> | undefined;
  private next_workspace_cleanup = 0;
  private workspace_lifecycle: string | undefined;
  /** The home's last answer for the listed folders, kept for one read interval. */
  private workspace_states:
    { ids: string; states: WorkspaceState[]; at_vps_ms: number; read_at: number } | undefined;
  private folder_list:
    { version: string | null; read_at: number; ids: readonly string[] } | undefined;
  private closed = false;
  constructor(options: MachineLeaseOptions) {
    this.options = options;
    this.diagnostics = new ConnectionDiagnostics(options.warn);
  }
  /**
   * If the home answers now. A silent home costs one ping, because it then counts as away until it
   * accepts a lease.
   */
  async near(): Promise<boolean> {
    if (this.away || this.closed) return false;
    this.pinging ??= this.options.client
      .ping(HOME_PING_MILLISECONDS)
      .then(
        () => true,
        () => {
          this.away = true;
          this.reconnect();
          return false;
        },
      )
      .finally(() => (this.pinging = undefined));
    return await this.pinging;
  }
  private request(): LeaseRequest {
    const { outbox, runner, presence } = this.options;
    const waiting = outbox.pending_conversations();
    return {
      identity: presence.identity,
      process_id: presence.process_id,
      mac_wall_clock_ms: presence.now(),
      queue_depth: outbox.pending_count(),
      oldest_item_age_ms: outbox.oldest_age_ms(),
      waiting_conversations: waiting
        .slice(0, MAX_LEASE_WAITING_CONVERSATIONS)
        .map(([conversation_id, oldest]) => ({
          conversation_id,
          oldest_sequence: oldest,
        })),
      waiting_conversations_truncated: waiting.length > MAX_LEASE_WAITING_CONVERSATIONS,
      working_turns: [...runner.working_turns()],
      admission_stopped: runner.admission_stopped,
      cleanup_uncertainties: [...runner.cleanup_uncertainties],
      legacy_cleanup_notice: runner.legacy_cleanup_notice,
      driver_kinds: [...this.options.driver_kinds],
      backend_controls: true,
      backend_installs: true,
      recorded_usage: true,
      github_relay: true,
      ticket_previews: true,
      ticket_code: true,
      personal_skills: true,
      found_connections: true,
      ...(this.options.skill_transfer && {
        ...(this.options.skill_issues?.() && { skill_issues: true }),
        installed_skills: this.options.skill_transfer.installed,
      }),
      command_runs: true,
      agent_accounts: true,
      cloud_accounts: true,
      account_switch: true,
      agent_access: true,
      prepare_steer_files: true,
      manager_workspace_handoff: true,
      brings_ticket_files: true,
      brings_homes: true,
      can_sleep: this.options.can_sleep(),
      // The files name the command `staff`.
      ...(this.options.staff_command ? { staff_command: true, writes_starting_files: true } : {}),
      starts_reviewers: true,
      starts_subagents: true,
      removes_itself: true,
      ...(this.options.holds_old_server ? { holds_old_server: true } : {}),
      ...(this.options.messages?.() ? { messages: true } : {}),
      ...(this.options.simulators
        ? { simulator_public_key: this.options.simulators.public_key }
        : {}),
    };
  }
  lease_once(): Promise<boolean> {
    if (this.closed) return Promise.reject(new ServerLifecycleError('Mac lease loop is stopped.'));
    if (!this.lease) {
      this.lease = this.exchange();
      void this.lease.then(
        () => {
          this.lease = undefined;
        },
        () => {
          this.lease = undefined;
        },
      );
    }
    return this.lease;
  }
  private async exchange(): Promise<boolean> {
    const { client, journal, runner, presence, updates, warn } = this.options;
    let cursor: number | null = null;
    try {
      cursor = await journal.poll_cursor();
    } catch (error) {
      warn(`Command cursor unavailable: ${failure_detail(error)}`);
    }
    this.cancellation.signal.throwIfAborted();
    let reply;
    // A server that this machine never knew cannot remove it.
    const known_server = this.options.known_server?.() ?? null;
    try {
      reply = await client.lease(this.request(), this.cancellation.signal);
    } catch (error) {
      this.cancellation.signal.throwIfAborted();
      if (known_server !== null && this.options.removed && says_removed(error)) {
        runner.seal();
        await this.options.removed(known_server);
        return false;
      }
      this.away = true;
      presence.failed(failure_detail(error));
      this.diagnostics.report(error, 'lease');
      this.reconnect();
      return true;
    }
    this.cancellation.signal.throwIfAborted();
    if ('error' in reply) {
      const code = typeof reply.error.code === 'string' ? reply.error.code : 'unknown';
      this.away = true;
      presence.failed(`Lease refused: ${code}`, reply.refusal);
      if (code === 'retry_later') this.reconnect();
      if (code === 'executor_incarnation_not_current') {
        runner.seal();
        this.options.replaced();
        return false;
      }
      if (reply.update !== null) updates.offer(reply.update);
      return true;
    }
    // A restart can admit leases while the new home still checks its archive.
    // Ask again within a second only if we saw an offer before the disconnect.
    if (this.reconnect_until && this.offered)
      this.activation_until = performance.now() + RECONNECT_WINDOW_SECONDS * 1000;
    this.reconnect_until = 0;
    this.offered = !!reply.update.prefetch || reply.update.target?.activate === false;
    if (reply.update.target?.activate) this.activation_until = 0;
    this.away = false;
    this.options.use_home_sign_ins?.(reply.home_sign_ins === true);
    presence.accepted(reply.agent_started_turns === true, reply.native_timers === true);
    updates.offer(reply.update);
    if (reply.skill_version && this.options.skill_transfer)
      void this.options.skill_transfer
        .ensure(reply.skill_version)
        .catch((error) => warn('Skill transfer interrupted: ' + failure_detail(error)));
    this.options.after_lease?.(reply.connections_copy ?? null);
    this.options.server_move?.notice(reply.server_move ?? null);
    this.schedule_workspace_cleanup();
    try {
      if (cursor !== null) await journal.lower_poll_cursor(reply.mailbox_high_sequence, cursor);
    } catch (error) {
      warn(`Lease cursor update failed: ${failure_detail(error)}`);
    }
    return true;
  }
  private schedule_workspace_cleanup(): void {
    if (this.closed || this.workspace_cleanup !== undefined) return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.workspace_cleanup = promise;
    void promise.then(
      () => {
        if (this.workspace_cleanup === promise) this.workspace_cleanup = undefined;
      },
      () => {
        if (this.workspace_cleanup === promise) this.workspace_cleanup = undefined;
      },
    );
    try {
      resolve(
        this.cleanup_manager_folders()
          .then(() => this.cleanup_accounts())
          .then(() => this.cleanup_chat_folders())
          .then(() => this.cleanup_workspaces()),
      );
    } catch (error) {
      reject(error);
    }
  }
  private async cleanup_manager_folders(): Promise<void> {
    const signal = this.cancellation.signal;
    try {
      await this.options.deleted_manager_folders.cleanup(signal);
    } catch (error) {
      if (!(signal.aborted && is_shutdown_business_cancellation(error)))
        this.options.warn(`Manager folder cleanup failed: ${failure_detail(error)}`);
    }
  }
  private async cleanup_accounts(): Promise<void> {
    const signal = this.cancellation.signal;
    try {
      await this.options.removed_accounts?.cleanup(signal);
    } catch (error) {
      if (!(signal.aborted && is_shutdown_business_cancellation(error)))
        this.options.warn(`Account folder cleanup failed: ${failure_detail(error)}`);
    }
  }
  private async cleanup_chat_folders(): Promise<void> {
    const signal = this.cancellation.signal;
    try {
      await this.options.deleted_chat_folders?.cleanup(signal);
    } catch (error) {
      if (!(signal.aborted && is_shutdown_business_cancellation(error)))
        this.options.warn(`Conversation folder cleanup failed: ${failure_detail(error)}`);
    }
  }
  /**
   * The listed folders. A folder that comes or goes changes the root, and then the list is read
   * again at once. Only a folder that held `logs` alone can gain a file without a change of the
   * root, so the list is also read again each minute.
   */
  private async workspace_folders(root: string): Promise<readonly string[]> {
    const status = await lstat(root, { bigint: true }).catch(() => null);
    const version = status && [status.dev, status.ino, status.mtimeNs, status.nlink].join(' ');
    const read_at = performance.now() / 1000;
    const kept = this.folder_list;
    if (
      kept &&
      version !== null &&
      kept.version === version &&
      read_at < kept.read_at + WORKSPACE_STATES_READ_INTERVAL_SECONDS
    )
      return kept.ids;
    const ids = await local_workspace_ticket_ids(root);
    this.folder_list = { version, read_at, ids };
    return ids;
  }
  private async cleanup_workspaces(): Promise<void> {
    const { runner, client, workspace_root, warn } = this.options;
    const signal = this.cancellation.signal;
    try {
      const folders = await this.workspace_folders(workspace_root);
      const clones = await this.options.simulators?.ticket_ids();
      const ids = clones?.length ? [...new Set([...folders, ...clones])].sort() : folders;
      signal.throwIfAborted();
      // The home is asked at most once a minute while the listed folders stay the same, and at
      // once when the list changes. A kept answer only lets a pass skip: before cleanup acts, it
      // reads fresh states, so it never acts on an answer older than this pass.
      const listed = JSON.stringify(ids);
      const read_states = async () => {
        this.workspace_states = undefined;
        const read_at = performance.now() / 1000;
        const states: WorkspaceState[] = [];
        // With no folder to ask about, no read: the pass then times only local mirror and npm
        // cache files against their own modification times, so the local clock serves.
        let at_vps_ms = ids.length === 0 ? Date.now() : Infinity;
        for (let offset = 0; offset < ids.length; offset += MAX_WORKSPACE_STATE_IDS) {
          const reply = await client.workspace_states(
            ids.slice(offset, offset + MAX_WORKSPACE_STATE_IDS),
            signal,
          );
          signal.throwIfAborted();
          states.push(...reply.states);
          at_vps_ms = Math.min(at_vps_ms, reply.at_vps_ms);
        }
        this.workspace_states = { ids: listed, states, at_vps_ms, read_at };
        return { states, at_vps_ms };
      };
      const lifecycle_of = (states: readonly WorkspaceState[]) =>
        JSON.stringify([ids, [...states].sort((a, b) => a.ticket_id.localeCompare(b.ticket_id))]);
      const kept = this.workspace_states;
      const reuse =
        kept !== undefined &&
        kept.ids === listed &&
        performance.now() / 1000 < kept.read_at + WORKSPACE_STATES_READ_INTERVAL_SECONDS;
      let { states, at_vps_ms } = reuse && kept ? kept : await read_states();
      if (
        lifecycle_of(states) === this.workspace_lifecycle &&
        performance.now() / 1000 < this.next_workspace_cleanup
      )
        return;
      if (reuse) ({ states, at_vps_ms } = await read_states());
      const lifecycle = lifecycle_of(states);
      await runner.refresh_worker_cleanup();
      signal.throwIfAborted();
      await runner.cleanup_workspaces(states, Math.floor(at_vps_ms / 1000));
      this.workspace_lifecycle = lifecycle;
      this.next_workspace_cleanup = performance.now() / 1000 + WORKSPACE_CLEANUP_INTERVAL_SECONDS;
    } catch (error) {
      if (!(signal.aborted && is_shutdown_business_cancellation(error)))
        warn(`Ticket workspace cleanup failed: ${failure_detail(error)}`);
    }
  }
  start(): void {
    if (this.closed) throw new ServerLifecycleError('Mac lease loop is stopped.');
    if (this.task) return;
    this.task = this.run();
    void this.task.catch(this.options.on_failure);
  }
  private async run(): Promise<void> {
    try {
      while (!this.closed) {
        const started = performance.now();
        if (this.wakeup.signal.aborted) this.wakeup = new AbortController();
        const wake = this.wakeup.signal;
        if (!(await this.lease_once())) return;
        if (this.closed) return;
        const interval =
          performance.now() < this.reconnect_until
            ? RECONNECT_LEASE_SECONDS
            : performance.now() < this.activation_until
              ? ACTIVATION_LEASE_SECONDS
              : LEASE_INTERVAL_SECONDS;
        await sleep(Math.max(0, started + interval * 1000 - performance.now()), undefined, {
          signal: AbortSignal.any([this.cancellation.signal, wake]),
        }).catch((error: unknown) => {
          if (wake.aborted && error instanceof Error && error.cause === wake.reason) return;
          if (
            this.cancellation.signal.aborted &&
            error instanceof Error &&
            error.name === 'AbortError' &&
            error.cause === this.cancellation.signal.reason
          )
            throw this.cancellation.signal.reason;
          throw error;
        });
      }
    } catch (error) {
      if (!this.cancellation.signal.aborted || !is_shutdown_business_cancellation(error))
        throw error;
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.closed = true;
    this.cancellation.abort();
    return observe_shutdown(this.settled(), options, 'Mac lease loop remains unfinished.');
  }
  async settled(): Promise<void> {
    const results = await Promise.allSettled([this.task, this.lease]);
    results.push(...(await Promise.allSettled([this.workspace_cleanup])));
    const failures = new Set<unknown>();
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      if (this.cancellation.signal.aborted && is_shutdown_business_cancellation(result.reason))
        continue;
      failures.add(result.reason);
    }
    if (failures.size === 1) throw [...failures][0];
    if (failures.size) throw new AggregateError(failures, 'Mac lease loop failed.');
  }
}
