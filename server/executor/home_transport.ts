import { MemoryFolder } from '../memory/folder.ts';
import { supervisor_agent_key, supervisor_with_id } from '../managers/supervisors.ts';
import { conversations_with_queues } from '../message_delivery/data/messages.ts';
import type { WorkspaceStates } from './contracts.ts';
import type { WorkspaceState } from '../ticket_workspaces/contracts.ts';
import { report_move_setup } from '../work_moves/operations.ts';
/** Invocation-owned VPS executor. Request disconnects do not cancel admitted saves. */
import { apply } from '../tickets/core/apply.ts';
import { canonical_principal } from '../agent_identity/data.ts';
import type { FastifyInstance } from 'fastify';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import { PlannerError } from '../core/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { ExecutorIdentity } from '../execution_identity.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { BackendEventValue } from '../conversation/backends/contracts.ts';
import { retained_open_runs } from '../conversation/runtime/remote.ts';
import { observe_shutdown, is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { recover_conversations } from '../conversation/deploy_interruptions/coordinator.ts';
import { agent_machine_id, conversation_machine_id } from '../machines/conversation_machine.ts';
import { read_manager } from '../managers/data.ts';
import { read_awaited_home, write_awaited_home } from '../work_moves/homes_data.ts';
import { MovingHomes } from './moving_homes.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { StallSource } from '../stalls/contracts.ts';
import type { MachineUpdateServiceContract } from '../environments/updates/machine/contracts.ts';
import type { InputFile, MailboxSettlements, UploadSource, WireValue } from './contracts.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MachinePresenceService } from './home_presence.ts';
import { MachineRuns } from './home_runs.ts';
import { MachineInbox } from './home_inbox.ts';
import { current_conversation } from '../request_cards/origin.ts';
import { COMMAND_REQUEST_PATH, is_service_call, is_service_read } from './service_calls.ts';
import { NotTaken, says_not_taken } from '../core/http/not_taken.ts';
import { COMMAND_RUN_STREAM_PREFIX } from '../command_runs/contracts.ts';
import {
  admit_command_run_credential,
  command_run_credential_value,
  require_open_command_run,
} from '../command_runs/home.ts';
import type { GitHubCaller } from '../github/access.ts';
import type { RelayRequest } from '../github/relay/contracts.ts';
import type { SavedKeys } from '../connections/keys/index.ts';
import {
  agent_request,
  agent_request_context,
  agent_response_json,
  inject_agent_request,
} from './home_agent_writes.ts';
import { InboxStore, require_manager_files_machine } from './data/inbox.ts';
import { current_manager_id } from '../managers/id_replacements.ts';
import { deleted_manager_ids } from './data/deleted_managers.ts';
import { removed_accounts } from '../agent_accounts/removal.ts';
import { keep_removal_reports } from '../agent_accounts/removal_notices.ts';
import { is_cloud_computer } from '../cloud/data.ts';
import { remove_folders_of_deleted_managers } from '../files/lifecycle.ts';
import { acting_child_owner, current_agent_owner } from './data/child_custody.ts';
import { FileStaging, HomeFiles } from './home_files.ts';
import { HomeCatalogRelay } from './catalog_relay.ts';
import { HomeBackendControlRelay } from './backend_control_relay.ts';
import { observe_promise } from '../core/promise_observer.ts';
import { as_object } from './protocol.ts';
import {
  busy_workspace_tickets,
  can_clean_workspace,
  read_workspace_states_for_tickets,
  register_workspace as register_ticket_workspace,
} from '../ticket_workspaces/data.ts';
import {
  require_current_incarnation_in_transaction,
  require_incarnation_owner,
} from './home_presence_store.ts';

import {
  COMMAND_POLL_HOLD_SECONDS,
  LEASE_SERVER_LIMIT_SECONDS,
  COMMAND_OUTCOME_SERVER_LIMIT_SECONDS,
  MAX_COMMAND_OUTCOMES_PER_REPORT,
  LIVE_READ_SERVER_LIMIT_SECONDS,
} from './configuration.ts';

export interface HomeExecutorOptions {
  readonly db_path: string;
  readonly changes: ChangeSignal;
  readonly media_signal: AbortSignal;
  readonly application_revision?: string;
  readonly machine_id: string;
  /** One for all machines, because a home passes between two of them. */
  readonly moving_homes?: MovingHomes;
  /** The start of this conversation's agent waits for a program update, or no longer waits. */
  readonly program_wait?: (conversation_id: string, waiting: boolean) => void;
}
/** The supplied database and every child-process owner belong to the server invocation. */
export class HomeExecutor {
  readonly machine_id: string;
  private readonly database: Database;
  private readonly clock: Clock;
  readonly db_path: string;
  readonly application_revision: string;
  readonly mailbox: SqliteCommandMailbox;
  readonly presence: MachinePresenceService;
  readonly runs: MachineRuns;
  readonly inbox: MachineInbox;
  readonly catalog: HomeCatalogRelay;
  readonly backend_controls: HomeBackendControlRelay;
  readonly message_files: ConversationMessageFiles;
  readonly files: HomeFiles;
  private readonly moving_homes: MovingHomes;
  private readonly program_wait: HomeExecutorOptions['program_wait'];
  app!: FastifyInstance;
  updates: MachineUpdateServiceContract | null = null;
  write_admission: WriteAdmission | undefined;
  private readonly owned = new Set<Promise<unknown>>();
  private closed = false;
  private actual_stop: Promise<void> | null = null;
  private resolve_settlement!: () => void;
  private reject_settlement!: (error: unknown) => void;
  private readonly actual_settlement = new Promise<void>((resolve, reject) => {
    this.resolve_settlement = resolve;
    this.reject_settlement = reject;
  });
  constructor(database: Database, clock: Clock, options: HomeExecutorOptions) {
    this.database = database;
    this.clock = clock;
    this.machine_id = options.machine_id;
    this.db_path = options.db_path;
    this.application_revision = options.application_revision ?? 'unknown';
    this.program_wait = options.program_wait;
    this.mailbox = new SqliteCommandMailbox(database, { machine_id: this.machine_id });
    this.presence = new MachinePresenceService(database, this.mailbox, {
      changes: options.changes,
      machine_id: this.machine_id,
      application_revision: this.application_revision,
    });
    const folder = new MemoryFolder(options.db_path);
    this.runs = new MachineRuns(database, this.presence, this.mailbox, () => {
      const choices = folder.read_choices();
      if (choices !== null && typeof choices.enabled !== 'boolean')
        throw Error('Invalid memory choice');
      return choices?.enabled === true;
    });
    const staging = new FileStaging(options.db_path, this.machine_id);
    this.inbox = new MachineInbox(new InboxStore(database, staging), clock, this.runs);
    this.catalog = new HomeCatalogRelay(database, this.runs, this.presence, this.mailbox);
    this.backend_controls = new HomeBackendControlRelay(this.mailbox, this.presence);
    this.message_files = new ConversationMessageFiles(options.db_path);
    this.moving_homes = options.moving_homes ?? new MovingHomes(options.db_path);
    this.files = new HomeFiles(options.db_path, this.inbox, this.mailbox, this.message_files, {
      signal: options.media_signal,
      moving_homes: this.moving_homes,
    });
    this.presence.incarnation_replaced = (replaced, current) =>
      this.runs.incarnation_replaced(replaced, current);
    this.presence.returned = async () => this.catalog.connected();
    this.presence.leased = () => this.runs.stop_revoked_agents();
    this.runs.revoked_agent_gone = () =>
      database.read((sql) => remove_folders_of_deleted_managers(sql, options.db_path));
    void this.actual_settlement.catch(() => {});
  }
  private admit(): void {
    if (this.closed) throw new ServerLifecycleError('Executor endpoint is closed.');
  }
  bind_conversations(conversations: SqliteProcessConversationSystem): void {
    this.inbox.conversations = {
      take_backend_event: (turn, event, options) =>
        conversations.take_backend_event(turn, event as unknown as BackendEventValue, options),
      take_answer_application: (...args) => conversations.take_answer_application(...args),
      fence_replaced_remote_child: (reference, options) =>
        conversations.fence_replaced_remote_child(reference, options),
    };
    this.inbox.agent_writes.conversations = conversations;
    this.runs.conversations = conversations;
  }
  configure(
    conversations: SqliteProcessConversationSystem,
    app: FastifyInstance,
    write_admission?: WriteAdmission,
  ): void {
    this.bind_conversations(conversations);
    this.app = app;
    this.inbox.agent_writes.app = app;
    this.write_admission = write_admission;
    this.mailbox.start_admission = conversations.start_admission;
    const resume_work = () => {
      this.deliver_held_messages(conversations);
      // A server start skips the recovery of a Ticket whose machine is away. When the machine
      // connects, for example the server's own machine code after the switch, it runs now.
      void this.recover_waiting_turns(conversations).catch((error: unknown) => {
        if (!is_shutdown_business_cancellation(error))
          console.error(`Recovery for machine ${this.machine_id} failed`, error);
      });
    };
    this.presence.returned = () => {
      this.catalog.connected();
      resume_work();
    };
    write_admission?.on_computer_released((machine_id) => {
      if (machine_id === this.machine_id && !this.closed) resume_work();
    });
  }
  /** Messages accepted while this machine was away wait in order. Its return delivers them. */
  private deliver_held_messages(conversations: SqliteProcessConversationSystem): void {
    const conversation_ids = this.database.read((sql) =>
      conversations_with_queues(sql).filter(
        (id) => conversation_machine_id(sql, id) === this.machine_id,
      ),
    );
    for (const conversation_id of conversation_ids) {
      const state = conversations.conversation_state(conversation_id);
      if (state !== null) conversations.schedule_drain(state);
    }
  }
  private async recover_waiting_turns(conversations: SqliteProcessConversationSystem) {
    // A Ticket's turn follows its Ticket's machine; the Chief's, a Manager's or any other
    // conversation's turn follows the machine its conversation records.
    const conversation_ids = this.database.read((sql) =>
      sql
        .all<{ conversation_id: string }>(
          "SELECT DISTINCT d.source_conversation_id AS conversation_id FROM deploy_interruptions d WHERE d.recovery_state='awaiting_action'",
        )
        .map((row) => row.conversation_id)
        .filter((id) => conversation_machine_id(sql, id) === this.machine_id),
    );
    if (conversation_ids.length === 0) return;
    await recover_conversations(conversations, this.database, {
      conversation_ids,
      signal: conversations.shutdown_signal,
    });
  }
  bind_updates(service: MachineUpdateServiceContract): void {
    this.updates = service;
    this.presence.update_check = () => service.check();
  }
  open_runs() {
    const remote = this.runs.as_factory();
    return retained_open_runs([remote]);
  }
  async start(): Promise<void> {
    this.admit();
    this.runs.require_conversations();
    this.presence.record();
    this.mailbox.high_sequence();
    await this.runs.resume_replacement_drains();
  }
  private async owned_work<T>(
    work: () => Promise<T>,
    answer_within?: number,
    protect_update = false,
  ): Promise<T> {
    this.admit();
    const { promise: task, resolve, reject } = Promise.withResolvers<T>();
    this.owned.add(task);
    void task.then(
      () => this.owned.delete(task),
      () => this.owned.delete(task),
    );
    try {
      resolve(
        !protect_update || !this.write_admission
          ? work()
          : this.write_admission.lease('machine', (admitted) => {
              if (!admitted) throw new PlannerError('retry_later', 'Home update in progress.');
              return work();
            }),
      );
    } catch (error) {
      reject(error);
    }
    if (answer_within === undefined) return task;
    const answer = await observe_promise(task, answer_within * 1000);
    if (!answer.completed) throw new PlannerError('retry_later', 'the VPS is still saving this');
    return answer.value;
  }
  /** The endpoint stays until the server restarts, but no request of its machine reaches it. */
  async machine_removed(settled: MailboxSettlements): Promise<void> {
    this.presence.machine_removed();
    await this.mailbox.publish_settlements(settled);
  }
  health() {
    return this.presence.health();
  }
  health_payload(): WireValue<'JsonObject'> {
    const health = this.health();
    const payload = as_object(health, 'ExecutorHealthRead');
    const records = health.cleanup_uncertainties ?? [];
    if (records.every((record) => record.ticket_id)) return payload;
    // The machine names a Ticket or nothing. The home knows The Boss, each Manager and the Ticket
    // of a command run.
    return this.database.read((sql) => ({
      ...payload,
      cleanup_uncertainties: records.map((record) => {
        const { ticket_id, conversation_id: id } = record;
        if (ticket_id) return record;
        const run = id.startsWith(COMMAND_RUN_STREAM_PREFIX)
          ? sql.get<{ ticket_id: string }>(
              'SELECT ticket_id FROM command_runs WHERE attempt_id=?',
              [id.slice(COMMAND_RUN_STREAM_PREFIX.length)],
            )
          : undefined;
        return { ...record, ...(run ?? { agent: canonical_principal(sql, id) }) };
      }),
    })) as unknown as WireValue<'JsonObject'>;
  }
  stall_sources(): readonly StallSource[] {
    return [this.mailbox.stall_source(), this.runs.stall_source(), this.presence.stall_source()];
  }
  record_contact(): void {
    this.presence.record_contact();
  }
  require_current(options: {
    incarnation_header: string | null;
    protocol_header: string | null;
  }): ExecutorIdentity {
    return this.presence.require_current(options);
  }
  lease(
    request: WireValue<'LeaseRequest'>,
  ): Promise<WireValue<'LeaseReply'> | WireValue<'LeaseRefused'>> {
    return this.owned_work(() => {
      this.runs.require_conversations();
      return this.presence.accept_lease(request);
    }, LEASE_SERVER_LIMIT_SECONDS);
  }
  workspace_states(
    identity: ExecutorIdentity,
    request: WireValue<'WorkspaceStatesRequest'>,
  ): Promise<WorkspaceStates> {
    return this.owned_work(async () => {
      // The machine forgets a report when this answer reaches it.
      const reports = request.account_folders?.filter(
        ({ outcome, stays_because }) => outcome !== undefined || stays_because !== undefined,
      );
      if (reports?.length)
        this.database.write((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          keep_removal_reports(tx, this.machine_id, reports, this.clock.nowUnix());
        });
      return this.database.read((sql) => {
        require_current_incarnation_in_transaction(
          sql,
          identity.executor_incarnation,
          this.machine_id,
        );
        // Only the same machine can recover its previous executors' verification keys.
        const key =
          request.simulator_issuer &&
          request.ticket_ids.length === 1 &&
          sql.get<{ simulator_public_key: string | null }>(
            "SELECT i.simulator_public_key FROM executor_incarnations i JOIN executor_child_assignments a USING(executor_incarnation) WHERE i.machine_id=? AND i.executor_incarnation=? AND a.principal_kind='ticket' AND a.principal_id=? LIMIT 1",
            [this.machine_id, request.simulator_issuer, request.ticket_ids[0]!],
          )?.simulator_public_key;
        const busy = busy_workspace_tickets(sql);
        // A cloud computer goes as a whole, after the home asked for work that only it has.
        // Without an answer about an ended or paused Ticket, it clears nothing before that.
        const clears_folders = !is_cloud_computer(sql, this.machine_id);
        // Each Ticket is answered on its own. A deleted Ticket reads as deleted, so its
        // folder goes. An ended Ticket of another machine is answered too, so the home's
        // served copy of its files follows the seven-day clock. Another machine's live
        // Ticket is left out, and only its folder waits.
        return {
          ...(key ? { simulator_public_key: key } : {}),
          states: read_workspace_states_for_tickets(sql, request.ticket_ids).filter((state) =>
            state.deleted || state.done_at !== null
              ? clears_folders && !busy.has(state.ticket_id)
              : this.owns_ticket(sql, state.ticket_id) &&
                (!state.is_backlogged || (clears_folders && !busy.has(state.ticket_id))),
          ),
          at_vps_ms: this.clock.nowUnix() * 1000,
          ...(request.manager_ids
            ? {
                deleted_manager_ids: deleted_manager_ids(sql, this.machine_id, request.manager_ids),
              }
            : {}),
          ...(request.account_folders
            ? { removed_accounts: removed_accounts(sql, request.account_folders) }
            : {}),
        };
      });
    }, LIVE_READ_SERVER_LIMIT_SECONDS);
  }
  /** One credential value for a command that runs on this machine. See `command_runs/home.ts`. */
  command_run_credential(
    identity: ExecutorIdentity,
    read: WireValue<'CommandRunCredentialRead'>,
    saved_keys: SavedKeys,
  ): Promise<WireValue<'CommandRunCredentialValue'>> {
    return this.owned_work(async () => {
      this.database.read((sql) => {
        require_current_incarnation_in_transaction(
          sql,
          identity.executor_incarnation,
          this.machine_id,
        );
        admit_command_run_credential(sql, this.machine_id, read);
      });
      return command_run_credential_value(read, saved_keys);
    }, LIVE_READ_SERVER_LIMIT_SECONDS);
  }
  register_workspace(
    identity: ExecutorIdentity,
    registration: WireValue<'WorkspaceRegistrationRequest'>,
  ): Promise<void> {
    return this.owned_work(
      async () => {
        this.database.write((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          if (registration.child.executor_incarnation !== identity.executor_incarnation)
            throw new PlannerError(
              'agent_forbidden',
              'workspace child belongs to another executor',
            );
          const assignment = acting_child_owner(tx, registration.child);
          if (assignment === null || assignment[0] !== 'ticket')
            throw new PlannerError('agent_forbidden', 'workspace child has no Ticket assignment');
          register_ticket_workspace(
            tx,
            assignment[1],
            registration.child.conversation_id,
            registration.workspace,
          );
        });
      },
      LIVE_READ_SERVER_LIMIT_SECONDS,
      true,
    );
  }
  /** The machine declares its Worker setup step while this child's start command is open. */
  report_worker_setup(
    identity: ExecutorIdentity,
    report: WireValue<'WorkerSetupReport'>,
  ): Promise<void> {
    return this.owned_work(
      async () => {
        this.database.write((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          if (report.child.executor_incarnation !== identity.executor_incarnation)
            throw new PlannerError('agent_forbidden', 'setup child belongs to another executor');
          const assignment = acting_child_owner(tx, report.child);
          if (assignment === null)
            throw new PlannerError('agent_forbidden', 'setup child has no open assignment');
          // A report that arrives after its start settled, or from a start the Ticket has
          // since replaced, declares nothing.
          if (
            !(assignment[0] === 'ticket'
              ? tx.get('SELECT 1 FROM tickets WHERE id=? AND conversation_id=?', [
                  assignment[1],
                  report.child.conversation_id,
                ])
              : tx.get('SELECT 1 FROM agents WHERE agent_key=? AND conversation_id=?', [
                  supervisor_agent_key(supervisor_with_id(assignment[1])),
                  report.child.conversation_id,
                ])) ||
            !tx.get(
              "SELECT 1 FROM executor_commands WHERE machine_id=? AND executor_incarnation=? AND child_id=? AND conversation_id=? AND operation='start' AND state IN ('waiting','delivered')",
              [
                this.machine_id,
                report.child.executor_incarnation,
                report.child.child_id,
                report.child.conversation_id,
              ],
            )
          )
            return;
          report_move_setup(
            tx,
            report.child.conversation_id,
            report.step,
            this.clock.now().getTime(),
          );
          this.program_wait?.(report.child.conversation_id, report.step === 'waiting_for_program');
          if (assignment[0] === 'ticket' && report.step !== 'waiting_for_program')
            apply(tx, 'worker_setup_declared', assignment[1], {
              conversation_id: report.child.conversation_id,
              machine_id: this.machine_id,
              step: report.step,
              now: this.clock.nowUnix(),
            });
        });
      },
      LIVE_READ_SERVER_LIMIT_SECONDS,
      true,
    );
  }
  retire_workspace(
    identity: ExecutorIdentity,
    state: WorkspaceState,
    workspace: WireValue<'WorkspaceIdentity'>,
  ): Promise<WireValue<'WorkspaceRetirementReply'>> {
    return this.owned_work(
      async () =>
        this.database.read((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          if (is_cloud_computer(tx, this.machine_id)) return { authorized: false };
          // A deleted Ticket has no owner left to check. Its folder on this machine's disk goes.
          if (!read_workspace_states_for_tickets(tx, [state.ticket_id])[0]?.deleted)
            this.require_ticket_owner(tx, state.ticket_id);
          // The physical data tree is this machine's disk when machine code of this machine
          // registered any workspace in it. The check names the data tree, not the workspace
          // id: clearing the checkout gives the folder a new id, and a folder that the server
          // registered before the switch to machine code has no machine-code registration.
          const proof = tx.get(
            'SELECT 1 FROM ticket_workspace_conversations w ' +
              'JOIN executor_child_assignments a ON a.conversation_id=w.conversation_id ' +
              'JOIN executor_incarnations i ON i.executor_incarnation=a.executor_incarnation ' +
              'WHERE w.machine_id=? AND i.machine_id=? LIMIT 1',
            [workspace.machine_id, this.machine_id],
          );
          if (proof === undefined) return { authorized: false };
          return { authorized: can_clean_workspace(tx, state) };
        }),
      LIVE_READ_SERVER_LIMIT_SECONDS,
      true,
    );
  }
  private require_ticket_owner(sql: ReadSql, ticket_id: string): void {
    if (!this.owns_ticket(sql, ticket_id))
      throw new PlannerError('agent_forbidden', 'Ticket belongs to another machine');
  }
  private owns_ticket(sql: ReadSql, ticket_id: string): boolean {
    const owned = sql.get(
      'SELECT 1 FROM tickets WHERE id=? AND machine_id=? UNION ALL ' +
        'SELECT 1 FROM executor_child_assignments a JOIN executor_incarnations i ' +
        "USING(executor_incarnation) WHERE a.principal_kind='ticket' AND a.principal_id=? " +
        'AND i.machine_id=? LIMIT 1',
      [ticket_id, this.machine_id, ticket_id, this.machine_id],
    );
    return owned !== undefined;
  }
  async poll(
    identity: ExecutorIdentity,
    after: WireValue<'WaitingConversation'>['oldest_sequence'],
    wait_seconds: number,
    options: { signal?: AbortSignal; local?: boolean } = {},
  ): Promise<WireValue<'MailboxPollReply'>> {
    this.admit();
    if (after < 0 || !(wait_seconds >= 0 && wait_seconds <= COMMAND_POLL_HOLD_SECONDS))
      throw new PlannerError('validation', 'invalid poll cursor or wait');
    if (!this.write_admission) return this.mailbox.poll(identity, after, wait_seconds, options);
    return this.write_admission.lease('machine', (admitted) => {
      if (!admitted) throw new PlannerError('retry_later', 'Home update in progress.');
      return this.mailbox.poll(identity, after, wait_seconds, options);
    });
  }
  record_outcomes(
    identity: ExecutorIdentity,
    report: WireValue<'CommandOutcomeReport'>,
  ): Promise<WireValue<'CommandOutcomeReply'>> {
    if (report.outcomes.length > MAX_COMMAND_OUTCOMES_PER_REPORT)
      throw new PlannerError('validation', 'too many results in one report');
    return this.owned_work(
      () => this.mailbox.record_results(identity, report),
      COMMAND_OUTCOME_SERVER_LIMIT_SECONDS,
      true,
    );
  }
  async accept_items(
    identity: ExecutorIdentity,
    conversation_id: string,
    batch: WireValue<'ItemBatch'>,
  ): Promise<WireValue<'ItemBatchReply'>> {
    const reply = await this.owned_work(
      () => this.inbox.accept_batch(conversation_id, batch, identity),
      undefined,
      true,
    );
    if (reply.receipts.length) this.presence.note_conversation_activity(conversation_id);
    return reply;
  }
  private ticket_file_authority(
    identity: ExecutorIdentity,
    manifest: WireValue<'FileManifest'>,
  ): () => void {
    if (manifest.scope === 'home') return this.home_authority(identity, manifest.owner_id, 'send');
    return () =>
      this.database.read((sql) => {
        require_current_incarnation_in_transaction(
          sql,
          identity.executor_incarnation,
          this.machine_id,
        );
        if (manifest.scope === 'manager') {
          require_manager_files_machine(sql, manifest.owner_id, this.machine_id);
          // An older home on this machine must not change what the home serves.
          if (read_awaited_home(sql, manifest.owner_id) !== null)
            throw new PlannerError('retry_later', 'This machine does not have the moved home yet');
        }
        // Only the machine where the Ticket runs now. `owns_ticket` also accepts earlier machines,
        // so that they can clean up their own folders.
        else if (this.require_ticket_here(sql, manifest.owner_id).files_await_machine)
          // After a move, the home's copy is the true one. An older copy on this machine must not
          // replace or remove it.
          throw new PlannerError(
            'agent_forbidden',
            "This machine does not have the moved Ticket's files yet",
          );
      });
  }
  private require_ticket_here(
    sql: ReadSql,
    ticket_id: string,
  ): { readonly files_await_machine: number } {
    const ticket = sql.get<{ files_await_machine: number }>(
      'SELECT files_await_machine FROM tickets WHERE id=? AND machine_id=?',
      [ticket_id, this.machine_id],
    );
    if (ticket === undefined)
      throw new PlannerError('agent_forbidden', 'Ticket runs on another machine');
    return ticket;
  }
  /**
   * The home of a Manager or of The Boss is open to two machines only: the old one while a move
   * collects it, and the new one until it has it.
   */
  private home_authority(
    identity: ExecutorIdentity,
    owner_id: string,
    use: 'send' | 'bring',
  ): () => void {
    return () =>
      this.database.read((sql) => {
        require_current_incarnation_in_transaction(
          sql,
          identity.executor_incarnation,
          this.machine_id,
        );
        this.require_home_here(sql, owner_id);
        const awaited = read_awaited_home(sql, owner_id) !== null;
        if (use === 'bring' ? !awaited : awaited || !this.moving_homes.is_collected(owner_id))
          throw new PlannerError('agent_forbidden', 'This home does not move now');
      });
  }
  private require_home_here(sql: ReadSql, owner_id: string): void {
    const owner = supervisor_with_id(owner_id);
    if (owner.kind === 'manager') read_manager(sql, owner_id);
    if (agent_machine_id(sql, owner) !== this.machine_id)
      throw new PlannerError('agent_forbidden', 'The agent of this home runs on another machine');
  }
  /** The files of the home that the server still needs from the old machine. */
  missing_home_files(
    identity: ExecutorIdentity,
    owner_id: string,
    list_sha256: string,
  ): Promise<WireValue<'FileManifest'>[]> {
    this.admit();
    this.home_authority(identity, owner_id, 'send')();
    return this.moving_homes.missing_manifests(owner_id, list_sha256);
  }
  /** The new machine has the home, so the server keeps no copy of it. A repeated report is fine. */
  home_arrived(identity: ExecutorIdentity, owner_id: string, move_id: string): Promise<void> {
    return this.owned_work(
      async () => {
        const arrived = this.database.write((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          this.require_home_here(tx, owner_id);
          if (read_awaited_home(tx, owner_id)?.move_id !== move_id) return false;
          write_awaited_home(tx, owner_id, null);
          return true;
        });
        if (arrived) await this.moving_homes.remove(owner_id);
      },
      undefined,
      true,
    );
  }
  /** A machine reads only the files of a Ticket that runs on it now. */
  private ticket_read_authority(identity: ExecutorIdentity, ticket_id: string): () => void {
    return () =>
      this.database.read((sql) => {
        require_current_incarnation_in_transaction(
          sql,
          identity.executor_incarnation,
          this.machine_id,
        );
        this.require_ticket_here(sql, ticket_id);
      });
  }
  ticket_files(
    identity: ExecutorIdentity,
    ticket_id: string,
  ): AsyncGenerator<WireValue<'TicketFileListLine'>> {
    this.admit();
    this.ticket_read_authority(identity, ticket_id)();
    return this.files.served_files('ticket', ticket_id);
  }
  /** What the home serves of a Manager that runs on this machine, so that nothing travels twice. */
  manager_files(
    identity: ExecutorIdentity,
    manager_id: string,
  ): AsyncGenerator<WireValue<'TicketFileListLine'>> {
    this.admit();
    this.home_authority(identity, manager_id, 'bring')();
    return this.files.served_files('manager', manager_id);
  }
  unsent_ticket_files(ticket_id: string): Promise<string[]> {
    this.admit();
    return this.files.unsent_ticket_files(ticket_id);
  }
  ticket_file(identity: ExecutorIdentity, manifest: WireValue<'FileManifest'>): Promise<InputFile> {
    this.admit();
    if (manifest.scope !== 'ticket' && manifest.scope !== 'home')
      throw new PlannerError('validation', 'Only Ticket files and a moved home go to a machine');
    return this.files.ticket_file(
      manifest,
      manifest.scope === 'home'
        ? this.home_authority(identity, manifest.owner_id, 'bring')
        : this.ticket_read_authority(identity, manifest.owner_id),
    );
  }
  /** The new machine holds the moved Ticket's files, so the home takes its changes from now on. */
  ticket_files_arrived(identity: ExecutorIdentity, ticket_id: string): Promise<void> {
    return this.owned_work(
      async () =>
        this.database.write((tx) => {
          require_current_incarnation_in_transaction(
            tx,
            identity.executor_incarnation,
            this.machine_id,
          );
          this.require_ticket_here(tx, ticket_id);
          apply(tx, 'files_arrived', ticket_id, { now: Math.floor(Date.now() / 1000) });
        }),
      LIVE_READ_SERVER_LIMIT_SECONDS,
      true,
    );
  }
  private current_file_manifest(manifest: WireValue<'FileManifest'>): WireValue<'FileManifest'> {
    if (manifest.scope !== 'manager') return manifest;
    return {
      ...manifest,
      owner_id: this.database.read((sql) => current_manager_id(sql, manifest.owner_id)),
    };
  }
  save_ticket_file(
    identity: ExecutorIdentity,
    sha256: string,
    manifest: WireValue<'FileManifest'>,
    content_length: WireValue<'FileManifest'>['byte_count'] | null,
    chunks: UploadSource,
  ): Promise<void> {
    return this.owned_work(
      () => {
        const current = this.current_file_manifest(manifest);
        return this.files.save_ticket_file(
          sha256,
          current,
          content_length,
          chunks,
          this.ticket_file_authority(identity, current),
        );
      },
      undefined,
      true,
    );
  }
  remove_ticket_file(
    identity: ExecutorIdentity,
    manifest: WireValue<'FileManifest'>,
  ): Promise<void> {
    if (manifest.scope === 'home')
      throw new PlannerError('validation', 'A machine cannot remove a file of a moving home');
    return this.owned_work(
      () => {
        const current = this.current_file_manifest(manifest);
        return this.files.remove_ticket_file(
          current,
          this.ticket_file_authority(identity, current),
        );
      },
      undefined,
      true,
    );
  }
  input_file(
    identity: ExecutorIdentity,
    command_id: string,
    stored_file_id: string,
  ): Promise<InputFile> {
    this.admit();
    return this.files.input_file(identity, command_id, stored_file_id);
  }
  check_preview_current(identity: ExecutorIdentity): void {
    this.database.read((sql) =>
      require_current_incarnation_in_transaction(
        sql,
        identity.executor_incarnation,
        this.machine_id,
      ),
    );
  }
  private require_agent_request(
    identity: ExecutorIdentity,
    child: WireValue<'ChildReference'>,
  ): void {
    this.admit();
    this.database.read((sql) => {
      require_current_incarnation_in_transaction(
        sql,
        identity.executor_incarnation,
        this.machine_id,
      );
      require_incarnation_owner(sql, child.executor_incarnation, this.machine_id);
    });
    this.runs.authority(child);
  }
  attachment_sender(identity: ExecutorIdentity, child: WireValue<'ChildReference'>) {
    this.require_agent_request(identity, child);
    const principal = this.database.read((sql) => current_agent_owner(sql, child));
    return agent_request_context(principal, child.conversation_id);
  }
  /** A running agent, the Ticket of a running command, or null for a program that names neither. */
  caller(
    identity: ExecutorIdentity,
    { child, command_run }: Pick<WireValue<'ServiceCall'>, 'child' | 'command_run'>,
  ): RequestContext | null {
    if (child !== null) return this.attachment_sender(identity, child);
    this.admit();
    return this.database.read((sql) => {
      require_current_incarnation_in_transaction(
        sql,
        identity.executor_incarnation,
        this.machine_id,
      );
      if (command_run === null) return null;
      const { ticket_id } = require_open_command_run(sql, this.machine_id, command_run);
      const principal = { kind: 'ticket' as const, id: ticket_id };
      return { principal, conversationId: current_conversation(sql, principal) };
    });
  }
  /** Who sent a request of `git` or `gh` from this machine. */
  github_caller(
    identity: ExecutorIdentity,
    from: Pick<RelayRequest, 'child' | 'command_run'>,
  ): GitHubCaller {
    const ctx = this.caller(identity, from);
    return { ctx, ticket_id: ctx?.principal.kind === 'ticket' ? ctx.principal.id : null };
  }
  /** The connector sets the time limit. A second call does not wait for the first. */
  async service_call(
    identity: ExecutorIdentity,
    call: WireValue<'ServiceCall'>,
  ): Promise<WireValue<'JsonObject'>> {
    const context = this.caller(identity, call);
    if (context === null) throw new PlannerError('validation', 'A service call names nobody.');
    const { pathname, search } = new URL(call.path, 'http://home');
    const command = call.child === null && call.command_run !== null;
    const write =
      command && pathname === COMMAND_REQUEST_PATH && call.body ? agent_request(call.body) : null;
    if (!write) {
      const allowed =
        call.body === null
          ? command || is_service_read(pathname)
          : is_service_call('POST', pathname);
      if (!allowed) throw new PlannerError('validation', 'This is not a service call.');
    }
    const answer = await inject_agent_request(
      this.app,
      context,
      write ?? {
        method: call.body === null ? 'GET' : 'POST',
        url: pathname + search,
        body: call.body,
      },
    );
    const told = agent_response_json(answer.statusCode, answer.body, answer.headers);
    if (says_not_taken(answer.headers)) {
      const { message } = told.error as { message?: unknown };
      throw new NotTaken(String(message));
    }
    return told;
  }
  async read(
    identity: ExecutorIdentity,
    read: WireValue<'LiveReadRequest'>,
  ): Promise<WireValue<'JsonObject'>> {
    this.require_agent_request(identity, read.child);
    // Machine code updates after the home. Until then it still asks this before each command.
    if (read.path === '/api/executor/capabilities') {
      return { ticket_send_back: true, cli_request: true };
    }
    if (!read.path.startsWith('/') || read.path.startsWith('//'))
      throw new PlannerError('validation', 'an executor read path must be a server path');
    // Ordinary route authority judges the read, as for a local agent.
    const principal = this.database.read((sql) => current_agent_owner(sql, read.child));
    const target = new URL(read.path, 'http://executor');
    // The path can carry its own query, as `staff api` sends it.
    const params = new URLSearchParams(target.search);
    for (const [name, value] of Object.entries(read.params)) {
      const values = Array.isArray(value) ? value : [value];
      for (const element of values)
        params.append(
          name,
          element === null
            ? ''
            : typeof element === 'string'
              ? element
              : typeof element === 'boolean'
                ? String(element).toLowerCase()
                : typeof element === 'number'
                  ? JSON.stringify(element)
                  : JSON.stringify(element),
        );
    }
    target.search = params.toString();
    const controller = new AbortController();
    const answer = await observe_promise(
      inject_agent_request(
        this.app,
        agent_request_context(principal, read.child.conversation_id),
        { method: 'GET', url: target.pathname + target.search, body: null },
        controller.signal,
      ),
      LIVE_READ_SERVER_LIMIT_SECONDS * 1000,
    );
    if (!answer.completed) {
      controller.abort();
      throw new PlannerError('retry_later', 'the read took too long');
    }
    return agent_response_json(answer.value.statusCode, answer.value.body, answer.value.headers);
  }
  stop(options: StopOptions): Promise<void> {
    if (this.actual_stop === null) {
      this.closed = true;
      this.inbox.begin_stop();
      this.actual_stop = this.actual_settlement;
      const pending = [...this.owned];
      const drain = (async () => {
        // Admitted saves can still enqueue run bookkeeping from their committed results.
        const retained = await Promise.allSettled(pending);
        const services = [
          this.runs,
          this.catalog,
          this.backend_controls,
          this.inbox,
          this.files,
          this.presence,
        ];
        for (const service of services) void service.stop(options).catch(() => {});
        // Catalog and backend cancellation own their final mailbox withdrawals.
        const mailbox_drain = Promise.allSettled([
          this.catalog.settled(),
          this.backend_controls.settled(),
        ]).then(async () => {
          const results = await Promise.allSettled([
            Promise.resolve().then(() => this.mailbox.stop(options)),
            this.mailbox.settled(),
          ]);
          const errors = results.flatMap((result) =>
            result.status === 'rejected' && !(result.reason instanceof ShutdownDeadlineExceeded)
              ? [result.reason]
              : [],
          );
          if (errors.length) throw new AggregateError(errors, 'Executor mailbox shutdown failed.');
        });
        const results = [
          ...retained,
          ...(await Promise.allSettled([
            ...services.map((service) => service.settled()),
            mailbox_drain,
          ])),
        ];
        const errors = [
          ...new Set(
            results.flatMap((result) =>
              result.status === 'rejected' &&
              !(result.reason instanceof PlannerError) &&
              !is_shutdown_business_cancellation(result.reason) &&
              !(result.reason instanceof ShutdownDeadlineExceeded)
                ? [result.reason]
                : [],
            ),
          ),
        ];
        if (errors.length) throw new AggregateError(errors, 'Executor shutdown failed.');
      })();
      void drain.then(this.resolve_settlement, this.reject_settlement);
    }
    return observe_shutdown(
      this.actual_settlement,
      options,
      'Executor work remains unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.actual_settlement;
  }
}
