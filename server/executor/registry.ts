import { skill_set } from './skill_transfers.ts';
import { decode_value } from './protocol_values.ts';
import type { WireValue } from './contracts.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { awaited_ticket_files } from '../tickets/data/index.ts';
import type { WorkMoveOwner, WorkMoveSource } from '../work_moves/contracts.ts';
import { begin_home_move } from '../work_moves/home_moves.ts';
import type { HomeMove } from '../work_moves/home_moves.ts';
import { owners_with_awaited_home } from '../work_moves/homes_data.ts';
import { MovingHomes } from './moving_homes.ts';
import { HttpError } from '../core/http/errors.ts';
/** One executor owner per destination, shared by startup adoption and new work. */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type {
  BackendChildFactory,
  BackendEventSink,
  ChildReference,
  RetainedBackendChildFactory,
  RetainedRunSelection,
  RetainedBackendRun,
} from '../conversation/backends/contracts.ts';
import { BackendSpawnFailed } from '../conversation/backends/contracts.ts';
import type { RemoteCatalogSource } from '../conversation/model_resolution/contracts.ts';
import { retained_open_runs } from '../conversation/runtime/remote.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { MachineUpdateServiceContract } from '../environments/updates/machine/contracts.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { StallSource } from '../stalls/contracts.ts';
import type { CleanupResult } from '../worker_supervision/contracts.ts';
import { cleanup_result } from '../worker_supervision/inspection.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import type { MachineRemoteChild } from './home_remote_child.ts';
import { HomeExecutor } from './home_transport.ts';
import type { MachineBackendControls } from './backend_control_relay.ts';
import type { HomeExecutorOptions } from './home_transport.ts';
import type {
  CommandRunRequest,
  CommandRunStopRequest,
  PreviewRequest,
  TicketCodeRequest,
  TicketCodeResult,
  MacSourcesRequest,
  ServerMoveNotice,
  KeptWork,
  WorkMoveSourceRequest,
  WorkMoveSourceResult,
} from './wire.generated.ts';
import { CommandRunReceiverSlot } from '../command_runs/home.ts';
import { CommandRunRefused } from '../command_runs/contracts.ts';
import type { CommandRunReceiver } from '../command_runs/contracts.ts';
import { RelayChannels, type MachineRelay } from './relay.ts';
import type { PreviewMachine } from '../previews/remote.ts';
import { PreviewError } from '../previews/contracts.ts';
import {
  PREVIEW_REGISTRATION_LIMIT_SECONDS,
  WORK_MOVE_FILES_LIMIT_SECONDS,
} from './configuration.ts';

declare module 'fastify' {
  interface FastifyInstance {
    executor_registry?: HomeExecutorRegistry | null;
  }
}

export type HomeExecutorRegistryOptions = Omit<HomeExecutorOptions, 'machine_id'>;

/** What the home knows of each repository is newer than a checkout from an earlier stay. */
function without_older_work(
  { checkout_note, ...answer }: WorkMoveSource,
  { published_revision, further }: WireValue<'WorkspaceRepository'>,
): WorkMoveSource {
  const known = new Set(
    further?.flatMap((item) => (item.published_revision == null ? [] : [item.name])),
  );
  return {
    ...answer,
    ...(published_revision == null
      ? checkout_note !== undefined && { checkout_note }
      : { published_branch: null, published_revision: null }),
    ...(answer.further && { further: answer.further.filter(({ name }) => !known.has(name)) }),
  };
}
export class HomeExecutorRegistry {
  readonly db_path: string;
  private readonly database: Database;
  private readonly clock: Clock;
  private readonly options: HomeExecutorRegistryOptions;
  private readonly owners = new Map<string, HomeExecutor>();
  /** Includes an endpoint whose asynchronous start did not finish. */
  private readonly owned = new Set<HomeExecutor>();
  readonly command_runs = new CommandRunReceiverSlot();
  readonly channels: RelayChannels;
  private readonly moving_homes: MovingHomes;
  private readonly pending = new Map<string, Promise<HomeExecutor>>();
  private configuration:
    | {
        core: SqliteProcessConversationSystem;
        app: FastifyInstance;
        admission: WriteAdmission | undefined;
      }
    | undefined;
  private updates: MachineUpdateServiceContract | undefined;
  private server_move_notice: ((machine_id: string) => ServerMoveNotice | null) | undefined;
  private connections_copy: ((machine_id: string) => string | null) | undefined;
  private server_move: { is_running(): boolean } | undefined;
  private started = false;
  private starting: Promise<void> | undefined;
  private closed = false;
  private actual_stop: Promise<void> | undefined;
  private readonly completion = Promise.withResolvers<void>();

  constructor(database: Database, clock: Clock, options: HomeExecutorRegistryOptions) {
    this.database = database;
    this.clock = clock;
    this.options = options;
    this.db_path = options.db_path;
    this.moving_homes = new MovingHomes(options.db_path);
    this.channels = new RelayChannels(database);
    void this.completion.promise.catch(() => {});
  }

  private admit(): void {
    if (this.closed) throw new ServerLifecycleError('Executor registry is closed.');
  }

  private new_owner(machine_id: string): HomeExecutor {
    const owner = new HomeExecutor(this.database, this.clock, {
      ...this.options,
      machine_id,
      moving_homes: this.moving_homes,
    });
    owner.inbox.command_runs = this.command_runs;
    owner.mailbox.command_runs = this.command_runs;
    this.owned.add(owner);
    const configuration = this.configuration;
    if (configuration)
      owner.configure(configuration.core, configuration.app, configuration.admission);
    if (this.updates) this.bind_owner_updates(owner, this.updates);
    if (this.server_move_notice) this.bind_owner_server_move(owner, this.server_move_notice);
    if (this.connections_copy) this.bind_owner_connections(owner, this.connections_copy);
    return owner;
  }

  /** Run after schema admission and before retained turns enter reconciliation. */
  load(sql: ReadSql): void {
    this.admit();
    for (const { machine_id } of sql.all<{ machine_id: string }>(
      'SELECT machine_id FROM machine_executor_credentials JOIN machines USING(machine_id) WHERE removed_at_ms IS NULL AND credential_sha256 IS NOT NULL',
    )) {
      if (!this.owners.has(machine_id)) this.owners.set(machine_id, this.new_owner(machine_id));
    }
  }

  get(machine_id: string): HomeExecutor | null {
    return this.owners.get(machine_id) ?? null;
  }

  ensure(machine_id: string): Promise<HomeExecutor> {
    this.admit();
    const pending = this.pending.get(machine_id);
    if (pending) return pending;
    const existing = this.get(machine_id);
    if (existing) return Promise.resolve(existing);
    const creation = Promise.resolve().then(async () => {
      this.admit();
      const registered = this.database.read((sql) =>
        sql.get('SELECT 1 FROM machine_executor_credentials WHERE machine_id=?', [machine_id]),
      );
      if (!registered) throw new Error('Unknown executor destination');
      const owner = this.new_owner(machine_id);
      if (this.started) await owner.start();
      this.admit();
      this.owners.set(machine_id, owner);
      return owner;
    });
    this.pending.set(machine_id, creation);
    void creation.then(
      () => this.pending.delete(machine_id),
      () => this.pending.delete(machine_id),
    );
    return creation;
  }

  /** Ends when the machine sent the Ticket's files. Its Worker can still run, so this is no proof. */
  async work_move_files_sent(machine_id: string, ticket_id: string): Promise<void> {
    await this.ask_work_move_source(machine_id, {
      owner_kind: 'ticket',
      owner_id: ticket_id,
      files_only: true,
    });
  }
  async work_move_source(machine_id: string, owner: WorkMoveOwner): Promise<WorkMoveSource> {
    if (owner.kind !== 'ticket')
      return this.ask_work_move_source(machine_id, {
        owner_kind: owner.kind,
        owner_id: owner.kind === 'chief' ? 'chief' : owner.id,
      });
    const { repository, never_worked_there } = this.database.read((sql) => ({
      repository: read_ticket_workspace_repository(sql, owner.id),
      never_worked_there: awaited_ticket_files(sql, owner.id) !== null,
    }));
    const answer = await this.ask_work_move_source(machine_id, {
      owner_kind: 'ticket',
      owner_id: owner.id,
      repository,
    });
    // Without the files of the last move, its checkout is from an earlier stay.
    const source = never_worked_there ? without_older_work(answer, repository) : answer;
    // This names files for a person. It never decides about the move.
    const files_unsent = await this.get(machine_id)!
      .unsent_ticket_files(owner.id)
      .catch((error: unknown) => {
        console.warn(`Cannot check which files of ${owner.id} the home can send`, error);
        return [];
      });
    return {
      ...source,
      files_unsent,
      ...(source.published_revision === null && repository.repository_url !== null
        ? {
            home_start:
              repository.published_branch != null && repository.published_revision != null
                ? { branch: repository.published_branch, revision: repository.published_revision }
                : {
                    branch:
                      repository.starting_branch ??
                      repository.default_branch ??
                      'the default branch of origin',
                    revision: null,
                  },
          }
        : {}),
    };
  }
  exclude_server_move(
    bind: (homes_collected: () => readonly string[]) => { is_running(): boolean },
  ): void {
    this.server_move = bind(() => this.moving_homes.collected_owners());
  }
  /** The caller must end the move, also after a failure. */
  begin_home_move(owner: Exclude<WorkMoveOwner, { kind: 'ticket' }>): HomeMove {
    this.admit();
    // The server move copies the database, so it must not miss a home that is recorded later.
    if (this.server_move?.is_running())
      throw new HttpError(409, 'The server moves now. Move this agent after that.');
    return begin_home_move(
      {
        database: this.database,
        homes: this.moving_homes,
        ask: async (machine_id, request) =>
          (
            await this.ask_until_answered(machine_id, request, () =>
              this.moving_homes.last_received(request.owner_id),
            )
          ).home ?? {},
      },
      owner,
    );
  }
  /** The move of the server and the removal of a machine exclude each other. */
  server_moves(): boolean {
    return this.server_move?.is_running() ?? false;
  }
  /** What only this machine has. It can read each Ticket folder and ask origin about it. */
  async kept_work(machine_id: string): Promise<KeptWork> {
    const answer = await this.ask_until_answered(machine_id, {
      owner_kind: 'machine',
      owner_id: randomUUID(),
    });
    if (!answer.kept_work)
      throw new HttpError(409, 'The machine did not say which work only it has.');
    return answer.kept_work;
  }
  private async ask_work_move_source(
    machine_id: string,
    request: WorkMoveSourceRequest,
  ): Promise<WorkMoveSource> {
    const answer = await this.ask_until_answered(machine_id, request);
    const { files_refused, files_refused_count, checkout_note } = answer;
    return { ...answer.proof!, files_refused, files_refused_count, checkout_note };
  }
  private async ask_until_answered(
    machine_id: string,
    request: WorkMoveSourceRequest,
    /** A large home on a slow line can take hours, so its limit counts from its last bytes. */
    last_received: () => number = () => 0,
  ): Promise<WorkMoveSourceResult> {
    const started = performance.now();
    for (;;) {
      const answer = await this.ask_work_move_source_once(machine_id, request);
      // Large files take longer than one answer can. A machine says so only while files arrive.
      const deadline = Math.max(started, last_received()) + WORK_MOVE_FILES_LIMIT_SECONDS * 1000;
      if (answer.files_sending === true && performance.now() < deadline) continue;
      if (answer.error || !answer.proof)
        throw new HttpError(409, answer.error ?? 'The source machine could not verify its work.');
      return answer;
    }
  }
  private async ask_work_move_source_once(
    machine_id: string,
    request: WorkMoveSourceRequest,
  ): Promise<WorkMoveSourceResult> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint?.presence.is_present())
      throw new HttpError(503, 'The source machine is unavailable.');
    if (endpoint.presence.current_identity()?.supports_work_moves !== true)
      throw new HttpError(503, 'Update source machine code before a work move.');
    const command = await endpoint.mailbox.put_work_move_request(request);
    try {
      const result = await endpoint.mailbox.wait_result(command.command_id, 60);
      const answer = result?.work_move_result;
      if (!answer) throw new HttpError(503, 'The source machine did not answer.');
      return answer;
    } finally {
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  preview_machine(machine_id: string): PreviewMachine {
    this.admit();
    const endpoint = this.get(machine_id);
    const identity = endpoint?.presence.current_identity() ?? null;
    if (!endpoint || identity === null || !endpoint.presence.is_present())
      throw new PreviewError("The Ticket's machine is away.", 503);
    if (!endpoint.presence.supports_ticket_previews())
      throw new PreviewError("Update the Ticket's machine code before a preview.", 503);
    return {
      machine_id,
      incarnation: identity.executor_incarnation,
      protocol: String(identity.protocol_version),
      require_current: () => endpoint.check_preview_current(identity),
      present: () => endpoint.presence.is_present(),
    };
  }

  async register_preview(machine_id: string, request: PreviewRequest): Promise<void> {
    this.preview_machine(machine_id);
    const endpoint = this.get(machine_id)!;
    const command = await endpoint.mailbox.put_preview_request(request);
    try {
      const result = await endpoint.mailbox.wait_result(
        command.command_id,
        PREVIEW_REGISTRATION_LIMIT_SECONDS,
      );
      const answer = result?.preview_result;
      if (!answer) throw new PreviewError("The Ticket's machine did not answer.", 503);
      if (answer.error !== null) throw new PreviewError(answer.error);
    } finally {
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  has_skill_issues(id: string) {
    return this.get(id)?.presence.record()?.lease?.skill_issues;
  }

  skill_status(id: string) {
    const endpoint = this.get(id);
    const lease = endpoint?.presence.record()?.lease;
    if (!lease) return;
    const { version, names } = skill_set(this.database, id);
    if (lease.installed_skills !== undefined) {
      if (lease.installed_skills !== version)
        return endpoint?.presence.is_present()
          ? 'Agents wait for the full skill update.'
          : 'Skills will update when this computer reconnects.';
      return;
    }
    const missing = lease.personal_skills
      ? endpoint?.runs.missing_skills.filter((name) => names.includes(name))
      : names;
    if (missing?.length)
      return 'Update this computer. These skills did not arrive: ' + missing.join(', ') + '.';
  }

  private readonly incoming_skills = new Map<
    string,
    { machine_id: string; parts: Buffer[]; size: number }
  >();
  accept_skill_part(machine: string, id: string, offset: number, bytes: Buffer) {
    const upload = this.incoming_skills.get(id);
    if (!upload || upload.machine_id !== machine || offset !== upload.size)
      throw new HttpError(409, 'This skill request changed.');
    upload.parts.push(bytes);
    upload.size += bytes.length;
  }

  async ask_discovery(
    machine_id: string,
    request: import('./wire.generated.ts').DiscoveryRequest,
    limit_seconds: number,
    defer_copy = false,
  ): Promise<(import('./wire.generated.ts').DiscoveryResult & { parts?: Buffer[] }) | null> {
    this.admit();
    const endpoint = this.get(machine_id);
    const lease = endpoint?.presence.record()?.lease;
    const needs_connections =
      request.operation === 'list_connections' || request.operation === 'copy_connection';
    if (
      !endpoint?.presence.is_present() ||
      !(needs_connections ? lease?.found_connections : lease?.personal_skills)
    )
      return null;
    const id = randomUUID();
    const separate = endpoint.presence.record()?.lease?.installed_skills !== undefined;
    const upload = { machine_id, parts: [] as Buffer[], size: 0 };
    if (separate) this.incoming_skills.set(id, upload);
    try {
      const command = await endpoint.mailbox.put_discovery_request(
        separate ? { ...request, transfer_id: id } : request,
      );
      try {
        let before;
        do {
          before = upload.size;
          const result = await endpoint.mailbox.wait_result(command.command_id, limit_seconds);
          if (result?.discovery_result && upload.size) {
            if (defer_copy && request.operation === 'copy') return { parts: upload.parts };
            const value = JSON.parse(Buffer.concat(upload.parts).toString('utf8'));
            return (
              decode_value({ ...result, discovery_result: value }, 'CommandResult')
                .discovery_result ?? null
            );
          }
          if (result) return result.discovery_result ?? null;
        } while (upload.size !== before);
        return null;
      } finally {
        await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
      }
    } finally {
      this.incoming_skills.delete(id);
    }
  }

  async ask_ticket_code(
    machine_id: string,
    request: TicketCodeRequest,
    limit_seconds: number,
  ): Promise<TicketCodeResult | null> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint?.presence.is_present() || !endpoint.presence.supports_ticket_code()) return null;
    const command = await endpoint.mailbox.put_ticket_code_request(request);
    try {
      const result = await endpoint.mailbox.wait_result(command.command_id, limit_seconds);
      return result?.ticket_code_result ?? null;
    } finally {
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  /** Which machines hold the reader of messages and contacts, and if they are there now. */
  messages_presence(machine_id: string): 'present' | 'away' | null {
    const presence = this.get(machine_id)?.presence;
    if (!presence?.supports_messages()) return null;
    return presence.is_present() ? 'present' : 'away';
  }
  /**
   * The first machine of a new Mac home runs from the package of the home, which has no Messages
   * helper. Its code is the code of this home, so it can take the helper.
   */
  takes_messages_helper(machine_id: string): boolean {
    const presence = this.get(machine_id)?.presence;
    const updates = this.update_service_for(machine_id);
    return (
      presence !== undefined &&
      updates?.platform === 'darwin' &&
      presence.is_present() &&
      !presence.supports_messages() &&
      updates.current_app_sha !== null &&
      presence.current_identity()?.application_revision === updates.current_app_sha
    );
  }
  /**
   * Null when the machine is away. A mailbox command is saved, so the messages go only through
   * the channel.
   */
  async ask_mac_sources(
    machine_id: string,
    request: Omit<MacSourcesRequest, 'channel'>,
  ): Promise<{ readonly error: string | null; readonly relay: MachineRelay | null } | null> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (
      !endpoint ||
      (this.messages_presence(machine_id) !== 'present' && !this.takes_messages_helper(machine_id))
    )
      return null;
    const channel = this.channels.expect(machine_id);
    const command = await endpoint.mailbox.put_mac_sources_request({
      ...request,
      channel: channel.id,
    });
    try {
      const result = await endpoint.mailbox.wait_result(command.command_id, 3);
      const relay = channel.take();
      if (!result?.mac_sources_result) {
        relay?.close();
        return null;
      }
      return { ...result.mac_sources_result, relay };
    } finally {
      channel.take();
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  /** "Command stages in the core" binds the one receiver of every machine's run results. */
  bind_command_run_receiver(receiver: CommandRunReceiver): void {
    this.admit();
    this.command_runs.receiver = receiver;
  }
  /**
   * Puts a run in its machine's mailbox. A machine that is away gets it when it returns. A
   * machine whose code predates command runs is refused, and its other work goes on.
   */
  async send_command_run(
    machine_id: string,
    request: CommandRunRequest,
    options: { in_transaction?: (tx: TransactionSql) => void } = {},
  ): Promise<void> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint || endpoint.presence.current_identity() === null)
      throw new CommandRunRefused('machine_unknown', "The Ticket's machine has not connected.");
    if (!endpoint.presence.supports_command_runs())
      throw new CommandRunRefused(
        'update_machine_code',
        "Update the Ticket's machine code before a command run.",
      );
    // Older machine code would run the command without the moved Ticket's files.
    if (request.bring_ticket_files && !endpoint.presence.brings_ticket_files())
      throw new CommandRunRefused(
        'update_machine_code',
        "Update the Ticket's machine code. It cannot bring the moved Ticket's files.",
      );
    await endpoint.mailbox.put_command_run(
      { ...request, ...endpoint.runs.memory_choice() },
      options,
    );
  }
  /** Stops a run, as a stop of an agent turn does. A run that already ended needs nothing. */
  async stop_command_run(machine_id: string, request: CommandRunStopRequest): Promise<void> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint)
      throw new CommandRunRefused('machine_unknown', "The Ticket's machine has not connected.");
    await endpoint.mailbox.put_command_run_stop(request);
  }

  configure(
    core: SqliteProcessConversationSystem,
    app: FastifyInstance,
    admission?: WriteAdmission,
  ): void {
    this.admit();
    this.configuration = { core, app, admission };
    for (const owner of this.owned) owner.configure(core, app, admission);
    core.configure_worker_cleanup_recheck((source, ticket_id) =>
      this.recheck_cleanup(source, ticket_id),
    );
  }

  bind_updates(service: MachineUpdateServiceContract): void {
    this.admit();
    this.updates = service;
    for (const owner of this.owned) this.bind_owner_updates(owner, service);
  }

  private bind_owner_updates(owner: HomeExecutor, service: MachineUpdateServiceContract): void {
    owner.bind_updates(service.for_machine(owner.machine_id));
    // Authentication can change the persisted platform after this endpoint loads.
    owner.presence.update_check = () => service.for_machine(owner.machine_id).check();
  }

  /** Each lease reply to a move's target machine names the move. */
  bind_server_move(notice: (machine_id: string) => ServerMoveNotice | null): void {
    this.admit();
    this.server_move_notice = notice;
    for (const owner of this.owned) this.bind_owner_server_move(owner, notice);
  }

  /** Each lease reply names the connections that the home has now. */
  bind_connections(hash: (machine_id: string) => string | null): void {
    this.admit();
    this.connections_copy = hash;
    for (const owner of this.owned) this.bind_owner_connections(owner, hash);
  }

  private bind_owner_connections(
    owner: HomeExecutor,
    hash: (machine_id: string) => string | null,
  ): void {
    owner.presence.connections_copy = () => hash(owner.machine_id);
  }

  private bind_owner_server_move(
    owner: HomeExecutor,
    notice: (machine_id: string) => ServerMoveNotice | null,
  ): void {
    owner.presence.server_move_notice = () => notice(owner.machine_id);
  }

  update_service_for(machine_id: string): MachineUpdateServiceContract | null {
    return this.updates?.for_machine(machine_id) ?? null;
  }

  start(): Promise<void> {
    this.admit();
    if (!this.starting) {
      // Later ensures start their endpoint before they publish it in the registry.
      this.started = true;
      this.starting = Promise.all([
        ...[...this.owners.values()].map((owner) => owner.start()),
        this.moving_homes.remove_all_except(this.database.read(owners_with_awaited_home)),
      ]).then(() => {});
    }
    return this.starting;
  }

  stop(options: StopOptions): Promise<void> {
    if (!this.actual_stop) {
      this.closed = true;
      this.actual_stop = this.completion.promise;
      const owners = [...this.owned];
      // Each endpoint retains its actual work after its deadline observer expires.
      for (const owner of owners) void owner.stop(options).catch(() => {});
      const pending = [...this.pending.values(), ...(this.starting ? [this.starting] : [])];
      const drain = Promise.allSettled(pending).then(async () => {
        const results = await Promise.allSettled(owners.map((owner) => owner.settled()));
        await this.moving_homes.stop();
        const failures = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, 'Executor registry shutdown failed.');
      });
      void drain.then(this.completion.resolve, this.completion.reject);
    }
    return observe_shutdown(
      this.completion.promise,
      options,
      'Executor registry work remains unfinished at the shutdown deadline.',
    );
  }

  settled(): Promise<void> {
    return this.completion.promise;
  }

  is_present(machine_id: string): boolean {
    return this.get(machine_id)?.presence.is_present() ?? false;
  }

  catalog_for(machine_id: string): RemoteCatalogSource | null {
    return this.get(machine_id)?.catalog ?? null;
  }

  backend_controls_for(machine_id: string): MachineBackendControls | null {
    return this.get(machine_id)?.backend_controls ?? null;
  }

  stall_sources(): readonly StallSource[] {
    return [...this.owners].flatMap(([machine_id, owner]) =>
      owner.stall_sources().map((source) => ({
        tracked_waits: (sql: ReadSql, now_ms: number) =>
          source.tracked_waits(sql, now_ms).map((wait) => ({ ...wait, machine_id })),
      })),
    );
  }

  retained_runs(selection?: RetainedRunSelection): readonly RetainedBackendRun[] {
    return [...this.owners.values()].flatMap((owner) => owner.runs.retained_runs(selection));
  }

  open_runs() {
    const factory = this.as_factory();
    return retained_open_runs([factory]);
  }

  private owner_of(source: ChildReference, ticket_id: string | null = null): HomeExecutor | null {
    const row = this.database.read((sql) =>
      sql.get<{ machine_id: string }>(
        "SELECT i.machine_id FROM executor_incarnations i JOIN executor_child_assignments a USING(executor_incarnation) WHERE i.executor_incarnation=? AND a.child_id=? AND a.conversation_id=? AND (? IS NULL OR (a.principal_kind='ticket' AND a.principal_id=?))",
        [
          source.executor_incarnation,
          source.child_id,
          source.conversation_id,
          ticket_id,
          ticket_id,
        ],
      ),
    );
    return row ? this.get(row.machine_id) : null;
  }

  recover(
    reference: ChildReference,
    options: { event_sink?: BackendEventSink | null } = {},
  ): MachineRemoteChild | null {
    return this.owner_of(reference)?.runs.recover(reference, options) ?? null;
  }

  async recheck_cleanup(source: ChildReference, ticket_id: string): Promise<CleanupResult> {
    this.admit();
    const owner = this.owner_of(source, ticket_id);
    return owner === null
      ? cleanup_result(false, 'The retained Worker source has no executor assignment')
      : owner.runs.recheck_cleanup(source, ticket_id);
  }

  create(options: Parameters<BackendChildFactory>[0]): MachineRemoteChild {
    this.admit();
    const machine_id = this.database.read((sql) =>
      conversation_machine_id(sql, options.resolved_start.conversation_id),
    );
    const owner = machine_id === null ? null : this.get(machine_id);
    if (!owner) throw new BackendSpawnFailed("The conversation's machine code is unavailable");
    return owner.runs.create(options);
  }

  as_factory(): RetainedBackendChildFactory {
    return Object.assign((options: Parameters<BackendChildFactory>[0]) => this.create(options), {
      recover: this.recover.bind(this),
      retained_runs: this.retained_runs.bind(this),
    });
  }
}
