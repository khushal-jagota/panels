import {
  answer_home,
  clean_message_files,
  messages_app,
  serve_messages,
} from '../../imessage/machine.ts';
import { BackendLaunchGuard } from '../runner/backend_launch_guard.ts';
import { MachineFailures } from '../transport/failures.ts';
/** One independent Mac invocation. It keeps spool custody until every producer actually joins. */
import { SimulatorClones } from '../simulators/clones.ts';
import { mac_simctl } from '../simulators/simctl.ts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { usual_server_roots } from '../server_move/logic.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { create_worker_supervision_runtime } from '../../../worker_supervision/composition.ts';
import { delete_finished_records, reconcile } from '../../../worker_supervision/inspection.ts';
import { join } from 'node:path';
import { MIRROR_WARMUP_SECONDS, NETWORK_MIRROR_WARMUP_SECONDS } from '../configuration.ts';
import { warm_mirror } from '../../../ticket_workspaces/filesystem/mirror.ts';
import { local_server_address } from '../../../server_link/logic.ts';
import { migrate_once } from '../legacy_worker_cleanup.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import {
  observe_shutdown,
  is_shutdown_business_cancellation,
} from '../../../conversation/shutdown.ts';
import { ConversationMessageFiles } from '../../../conversation/record/message_files.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../../../execution_configuration.ts';
import { parse_identity } from '../../protocol.ts';
import { credential_path } from '../../credential_file.ts';
import { ExecutorValidationError } from '../../protocol_errors.ts';
import { machine_runtime_settings } from '../../../core/config.ts';
import { handoff_identity } from '../runtime/handoff.ts';
import { read_record } from '../runtime/records.ts';
import type { ExecutorIdentity } from '../../../execution_identity.ts';
import { validate_executor_launch } from '../configuration.ts';
import {
  expand_executor_path,
  legacy_process_inspector,
  mac_agent_process_platform,
} from '../platform.ts';
import { FilesService } from '../files.ts';
import { found_items } from '../connections/discovery.ts';
import { ConnectionReader } from '../connections/reader.ts';
import { OldCopies } from '../connections/old_copies.ts';
import { string_too_long, skill_storage_message } from '../../../skills/size.ts';
import { SkillTransfer } from '../skills/transfer.ts';
import { MachineSkillsPublisher } from '../skills/index.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { open_command_journal } from '../storage/journal.ts';
import type { AsyncCommandJournal } from '../storage/journal_contracts.ts';
import { MachineRunner } from '../runner/index.ts';
import { MachineCleanupLoop } from '../runner/cleanup_loop.ts';
import { MachineMailbox } from '../mailbox/index.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import { MachineHttpClient } from '../transport/http.ts';
import { MachineFileTransport } from '../transport/files.ts';
import { MachinePresence, MachineLeaseLoop } from '../transport/presence.ts';
import { MachineOutboxSender } from '../transport/outbox.ts';
import { MachineArtifactSync, artifact_sync_folders } from '../transport/artifact_sync.ts';
import { KeptWorkSearch } from '../removal/kept_work.ts';
import { order_removal } from '../removal/order.ts';
import { HomeDepartures } from '../transport/home_departure.ts';
import { MachineInputs } from '../inputs.ts';
import { AgentGateway } from '../ipc/gateway.ts';
import { GatewayOutbox, waiting_agent } from '../ipc/outbox.ts';
import { remove_gbrain_helper } from '../../imessage/gbrain_helper.ts';
import { MachinePreviews } from '../../../previews/machine.ts';
import { RemovedAccounts } from '../login_folders/removed_accounts.ts';
import { DeletedChatFolders } from '../runner/deleted_chat_folders.ts';
import { DeletedManagerFolders } from '../runner/deleted_manager_folders.ts';
import { work_folders_are_served } from '../server_folders.ts';
import { production_server_move } from '../server_move/production.ts';
import type { MachineServerMove } from '../server_move/runner.ts';
import { MachineSignIns } from '../../../agent_sign_ins/machine/index.ts';
import { GitHubMachine } from '../../../github/machine.ts';
import { MachineGitHubAccess } from '../../../github/relay/machine_access.ts';
import { GitHubAtMachine } from '../../../github/relay/at_machine.ts';
import { GIT_TOOLS } from '../../../github/logic/tools.ts';
import { child_ticket_id } from '../runner/logic/child_owner.ts';
import { copy_folder, MachineDoor } from '../../../connections/replica/door.ts';
import { home_fault } from '../transport/errors.ts';
import type { MachineCatalog } from '../catalog/index.ts';
import { failure_detail } from '../failure_detail.ts';
import { StayAwake, stay_awake_command_path } from './stay_awake.ts';
import type {
  MachineHostOptions,
  MachineHostBindings,
  MachineHostContext,
  MachineOwnedService,
  MachineHostUpdates,
} from './contracts.ts';

/** Startup failure cleanup stays best-effort; the startup error is still rethrown. */
function startup_cleanup_failed(error: unknown): void {
  console.warn('Mac host startup cleanup failed:', failure_detail(error));
}
export class MachineHostService {
  readonly configuration: MachineHostOptions;
  private startup_failed = false;
  private readonly reports: MachineFailures;
  readonly bindings: MachineHostBindings;
  readonly outbox: OutboxStore;
  readonly journal: AsyncCommandJournal;
  readonly backend_launch_guard = new BackendLaunchGuard();
  readonly child_processes = new ChildProcesses();
  readonly one_shot_children = new OneShotChildren(this.child_processes);
  // Mac supervision still needs launchctl after both ordinary process owners seal.
  private readonly supervision_commands = new OneShotChildren();
  readonly worker_supervision = create_worker_supervision_runtime({
    one_shot_children: this.supervision_commands,
  });
  readonly files: FilesService;
  readonly update_files: FilesService;
  readonly runtime: ReturnType<typeof machine_runtime_settings>;
  readonly skills: MachineSkillsPublisher;
  readonly identity: ExecutorIdentity;
  readonly client: MachineHttpClient;
  readonly transfer: MachineFileTransport;
  readonly presence: MachinePresence;
  readonly runner: MachineRunner;
  readonly cleanup_loop: MachineCleanupLoop;
  readonly mailbox: MachineMailbox;
  readonly gateway: AgentGateway;
  readonly gateway_outbox: GatewayOutbox;
  readonly agent_sign_ins: MachineSignIns;
  readonly github: GitHubMachine;
  readonly github_access: MachineGitHubAccess;
  readonly connections: MachineDoor;
  private readonly connection_reader: ConnectionReader;
  readonly github_door: GitHubAtMachine;
  readonly catalog: MachineCatalog;
  readonly previews: MachinePreviews;
  readonly lease: MachineLeaseLoop;
  private readonly stay_awake: StayAwake;
  readonly sender: MachineOutboxSender;
  readonly ticket_file_sync: MachineArtifactSync;
  readonly manager_file_sync: MachineArtifactSync;
  readonly home_departures: HomeDepartures;
  readonly updates: MachineHostUpdates;
  readonly server_move: MachineServerMove;
  private readonly server_link: MachineServerLink;
  private readonly controller = new AbortController();
  private starting: Promise<void> | undefined;
  private cleanup: Promise<void> | undefined;
  private options: StopOptions | undefined;
  private exit_code = 0;
  private readonly failures = new Set<unknown>();
  private readonly stopping = new Set<MachineOwnedService>();
  private resolve_actual!: () => void;
  private reject_actual!: (error: unknown) => void;
  private readonly actual = new Promise<void>((resolve, reject) => {
    this.resolve_actual = resolve;
    this.reject_actual = reject;
  });
  private constructor(
    configuration: MachineHostOptions,
    bindings: MachineHostBindings,
    outbox: OutboxStore,
    journal: AsyncCommandJournal,
    identity: ExecutorIdentity,
    files: FilesService,
    update_files: FilesService,
    runtime: ReturnType<typeof machine_runtime_settings>,
    replay_pending: boolean,
  ) {
    this.configuration = configuration;
    this.bindings = bindings;
    this.outbox = outbox;
    this.journal = journal;
    this.files = files;
    this.update_files = update_files;
    this.runtime = runtime;
    void this.actual.catch(() => {});
    this.identity = identity;
    const on_failure = (error: unknown) => this.failed(error);
    this.skills = new MachineSkillsPublisher(on_failure);
    this.presence = new MachinePresence(identity, Date.now, process.pid, () => ({
      ...outbox.delivery_status(),
    }));
    const server_link = (this.server_link = new MachineServerLink(
      configuration.paths.root,
      configuration.panels_server_url,
    ));
    const http_options = { ...configuration.http, server_link };
    this.client =
      bindings.client?.(
        configuration.panels_server_url,
        configuration.executor_id,
        identity,
        http_options,
      ) ??
      new MachineHttpClient(
        configuration.panels_server_url,
        configuration.executor_id,
        identity,
        http_options,
      );
    this.reports = new MachineFailures(configuration.paths.root, (body) =>
      this.client.report_failures(body, this.controller.signal),
    );
    this.previews = new MachinePreviews(this.client, configuration.paths.ticket_folders);
    this.transfer = new MachineFileTransport(this.client, this.files);
    this.home_departures = new HomeDepartures({
      files: this.files,
      transfer: this.transfer,
      list_folder: configuration.paths.run,
      departed_folder: configuration.paths.departed_homes,
      warn: console.warn,
    });
    this.agent_sign_ins = new MachineSignIns({
      folder: configuration.paths.run,
      ask: (backend_key, signal) => this.client.agent_sign_in(backend_key, signal),
    });
    const adapters = bindings.adapters(this);
    this.connection_reader = new ConnectionReader(
      expand_executor_path('~', adapters.environment),
      adapters.environment,
    );
    const old_copies = new OldCopies({
      file: join(configuration.paths.root, 'old-copies.json'),
      account_home: expand_executor_path('~', adapters.environment),
      reader: this.connection_reader,
      keeping_programs: async () => {
        const kept = await Promise.all(
          adapters.drivers.map(async ({ executor, host, manifest }) =>
            (await executor.keeps_old_copies?.(host)) ? manifest.mcp_config?.program_name : null,
          ),
        );
        return kept.filter((program) => program != null);
      },
      runs: () =>
        this.runner.native_children
          .retained_children()
          .map(({ localized_start: { backend_key, workspace_folder, old_copies_off } }) => ({
            backend_key,
            folder: workspace_folder,
            old_copies_off: old_copies_off ?? [],
          })),
    });
    const skill_transfer = new SkillTransfer(
      configuration.paths.root,
      (key, offset) => this.client.skill_part(key, offset, this.controller.signal),
      async (copies) => {
        const drivers = [
          ...adapters.drivers,
          ...adapters
            .added_accounts()
            .map(({ program, account_id }) => adapters.account(program, account_id)),
        ];
        const homes = drivers.flatMap(({ host, manifest }) =>
          host.home && manifest.home
            ? [
                {
                  path: host.home,
                  skills_directory: manifest.home.skills.directory,
                  skill_form: manifest.home.skills.form,
                },
              ]
            : [],
        );
        await this.skills.update_personal(configuration.paths.root, homes, copies);
      },
    );
    this.github = new GitHubMachine({
      environment: adapters.environment,
      executable_path: (name) => adapters.executable_path(name),
      one_shot_children: this.one_shot_children,
    });
    const is_cloud_computer = existsSync(stay_awake_command_path(configuration.paths.root));
    this.github_access = new MachineGitHubAccess({
      folder: join(configuration.paths.run, 'github'),
      home: expand_executor_path('~', adapters.environment),
      identify: (id, secret) => this.runner.github_caller(id, secret),
      send: (request, body, reply, signal) => {
        this.catalog.github_used();
        return this.github_door.send(request, body, reply, signal);
      },
      ...(is_cloud_computer && {
        commit_author: () => this.client.commit_author(this.controller.signal),
      }),
    });
    this.catalog = bindings.catalog(adapters, this, on_failure, this.client);
    let warming: { url: string; done: Promise<void> } | undefined;
    const workspace_git = {
      children: this.one_shot_children,
      environment: adapters.environment,
      git_environment: this.github_access.own_git_environment,
      pending_mirror: (url: string) => (warming?.url === url ? warming.done : undefined),
    };
    const simulators =
      process.platform === 'darwin'
        ? new SimulatorClones(
            configuration.paths,
            mac_simctl(this.child_processes),
            identity.executor_incarnation,
            (ticket_id, issuer) =>
              this.client.workspace_states([ticket_id], this.controller.signal, issuer),
          )
        : undefined;
    this.runner = new MachineRunner({
      simulators,
      incarnation: identity.executor_incarnation,
      journal,
      outbox,
      secrets: () => [
        ['MACHINE_CREDENTIAL', this.client.machine_credential],
        ...this.agent_sign_ins.secrets().map((secret) => ['AGENT_SIGN_IN', secret] as const),
      ],
      supports_agent_turns: () => this.presence.agent_started_turns,
      supports_native_timers: () => this.presence.native_timers,
      confirm_agent_turn: async (submission_id, cancelled) => {
        const signal = AbortSignal.any([this.controller.signal, cancelled]);
        while (!signal.aborted) {
          const receipt = await this.gateway_outbox.wait_confirmed(submission_id, 60, signal);
          if (receipt !== null) return receipt;
        }
        return null;
      },
      inputs: new MachineInputs(this.transfer, this.files, configuration.paths, on_failure),
      now_ms: Date.now,
      workspace_git,
      register_workspace: (child, workspace) => this.client.register_workspace(child, workspace),
      report_worker_setup: (child, step) => this.client.report_worker_setup(child, step),
      // Served folders are the home's own copy, so nothing travels.
      ticket_files_unsent: async (ticket_id) =>
        this.work_folders_are_served()
          ? { problem: null }
          : this.ticket_file_sync.send_before_move(ticket_id),
      home_departures: this.home_departures,
      kept_work: () =>
        new KeptWorkSearch({
          paths: configuration.paths,
          home: expand_executor_path('~', adapters.environment),
          tickets: this.ticket_file_sync,
          managers: this.manager_file_sync,
          departures: this.home_departures,
          deleted_managers: (ids, signal) => this.client.deleted_manager_ids(ids, signal),
          git: workspace_git,
          server: () => this.server_link.current(),
        }).find(this.controller.signal),
      check_workspace: async (state) => {
        const { states } = await this.client.workspace_states(
          [state.ticket_id],
          this.controller.signal,
        );
        return states.some(
          (current) =>
            current.ticket_id === state.ticket_id &&
            current.done_at === state.done_at &&
            current.deleted === state.deleted,
        );
      },
      retire_workspace: (state, workspace) => this.client.retire_workspace(state, workspace),
      child_processes: this.child_processes,
      cleanup: {
        runtime: this.worker_supervision,
        read_commands: (query) => journal.cleanup_evidence(query),
        files: this.files,
        inspect_legacy: legacy_process_inspector(this.one_shot_children),
      },
      native: {
        staff_command: bindings.staff_command,
        backend_launch_guard: this.backend_launch_guard,
        github: this.github_access,
        on_backend_launch: (backend: string) => this.catalog.launched(backend),
        report_failure: this.reports.report,
        paths: configuration.paths,
        workspace_home: expand_executor_path('~', adapters.environment),
        factory: (start, launch) => adapters.factory(start, launch),
        old_copies,
        native_skill_home: (backend, account_id) => adapters.native_skill_home(backend, account_id),
        bring_ticket_files: (ticket_id, move, signal) =>
          this.ticket_file_sync.bring_before_start(ticket_id, move, signal, {
            served: this.work_folders_are_served(),
          }),
        bring_home: (owner_id, folder, list, move, signal) =>
          this.manager_file_sync.bring_home_before_start(owner_id, folder, list, move, signal, {
            served: this.work_folders_are_served(),
          }),
        files: this.files,
        skills: this.skills,
        skill_transfer,
        message_files: new ConversationMessageFiles(configuration.paths.message_files_anchor),
        on_failure,
      },
    });
    this.cleanup_loop = new MachineCleanupLoop(this.runner);
    if (replay_pending) this.runner.begin_planned_replay();
    this.mailbox = new MachineMailbox({
      report_failure: this.reports.report,
      on_disconnect: () => this.lease.reconnect(),
      warm_repository: async (url, signal) => {
        if (warming || local_server_address(this.client.server_url) === null) return;
        const seconds = url.startsWith('file:///')
          ? MIRROR_WARMUP_SECONDS
          : NETWORK_MIRROR_WARMUP_SECONDS;
        const done = warm_mirror(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]),
          git_execution: workspace_git,
          mirror_root: join(configuration.paths.root, 'cache', 'git-mirrors'),
        }).catch(() => {
          // A missed hint never fails the machine. Ticket preparation always fetches for itself.
        });
        warming = { url, done };
        try {
          await done;
        } finally {
          warming = undefined;
        }
      },
      client: this.client,
      runner: this.runner,
      journal,
      catalog: this.catalog,
      previews: this.previews,
      discover_skills: async (request) => {
        const account_home = expand_executor_path('~', adapters.environment);
        if (request.operation === 'list_connections') {
          const { servers, unreadable_programs, waiting } = await old_copies.look();
          const observed =
            request.include_runtime_tools !== false ? old_copies.observed_tools() : [];
          const items = await old_copies.describe(found_items(servers, observed));
          return {
            connections: items.map(({ projects, ...rest }) => ({
              ...rest,
              ...(projects ? { projects: [...projects] } : {}),
            })),
            ...(unreadable_programs.length
              ? { unreadable_programs: [...unreadable_programs] }
              : {}),
            ...(waiting ? { waiting_program: waiting.program } : {}),
            ...(waiting?.folder ? { waiting_folder: waiting.folder } : {}),
          };
        }
        if (request.operation === 'copy_connection') {
          if (!request.id || !request.revision || !request.copy_token) {
            return { error: 'Missing connection copy details.', error_code: 'changed' };
          }
          const read = await this.connection_reader.copy(request.id, request.revision);
          if (!read.ok) {
            const { message, code, mcp_address, header_name } = read;
            return {
              error: message,
              error_code: code,
              ...(mcp_address ? { mcp_address } : {}),
              ...(header_name ? { header_name } : {}),
            };
          }
          const delivered = await this.client.deliver_connection_copy({
            copy_token: request.copy_token,
            id: read.id,
            revision: read.revision,
            name: read.name,
            host: read.host,
            endpoint: read.endpoint,
            endpoint_has_secret: read.endpoint_has_secret,
            key_hash: read.key_hash,
            found_hash: read.found_hash,
            headers: read.headers,
          });
          return delivered ? {} : { error: 'Try again.', error_code: 'home_away' };
        }
        const result =
          request.operation === 'issues'
            ? { error: [...skill_transfer.issues, ...this.skills.issues].join(' ') }
            : await this.files.discover_skills(account_home, request);
        if (!request.transfer_id) return result;
        try {
          await this.client.send_skills(
            request.transfer_id,
            Buffer.from(JSON.stringify(result)),
            this.controller.signal,
          );
        } catch (error) {
          if (string_too_long(error)) return { error: skill_storage_message };
          throw error;
        }
        return {};
      },
      mac_sources: {
        answer: async (request) => {
          if (!request.messages || process.platform !== 'darwin' || !request.channel)
            return { error: 'Update Regular Staff.' };
          serve_messages(
            await this.client.channel(request.channel),
            this.one_shot_children,
            async (asked, bytes) => {
              const had_helper = messages_app() !== null;
              const answer = await answer_home(
                asked,
                bytes,
                this.one_shot_children,
                join(configuration.paths.root, 'updates'),
              );
              if (!had_helper && messages_app()) this.lease.wake();
              return answer;
            },
          );
          return { error: null };
        },
      },
      incarnation: identity.executor_incarnation,
      on_failure,
    });
    this.gateway_outbox = new GatewayOutbox(outbox);
    this.connections = new MachineDoor({
      folder: copy_folder(configuration.paths.root),
      child_processes: this.child_processes,
      programs: { github: GIT_TOOLS },
      home: {
        near: () => this.lease.near(),
        fault: home_fault,
        fetch_copy: () => this.client.connections_copy(this.controller.signal),
        log_done: (done) => this.client.connections_done(done, this.controller.signal),
      },
    });
    this.github_door = new GitHubAtMachine({
      door: this.connections,
      at_home: (request, body, reply, signal) => this.client.github(request, body, reply, signal),
      caller: ({ child, command_run }) => {
        if (command_run)
          return {
            ctx: {
              principal: { kind: 'ticket', id: command_run.ticket_id },
              conversationId: null,
            },
            ticket_id: command_run.ticket_id,
            waits: null,
          };
        if (child === null) return null;
        const running = this.runner.native_children.get(child.child_id);
        if (!running) throw new Error('The agent of this GitHub request ended.');
        const { owner, reference } = running;
        return {
          ctx: {
            principal: {
              kind: owner.kind === 'conversation' ? 'unidentified' : owner.kind,
              id: 'id' in owner ? owner.id : owner.kind,
            },
            conversationId: reference.conversation_id,
          },
          ticket_id: child_ticket_id(owner),
          waits: waiting_agent(running, this.runner, this.gateway_outbox),
        };
      },
    });
    this.gateway = new AgentGateway({
      simulators,
      runner: this.runner,
      outbox: this.gateway_outbox,
      presence: this.presence,
      connections: this.connections,
      client: this.client,
      request_exit: () => this.request_exit(0),
      settle_catalogs: () => this.catalog.settle(),
      on_failure,
    });
    const context: MachineHostContext = {
      identity,
      runtime,
      child_processes: this.child_processes,
      one_shot_children: this.one_shot_children,
      worker_supervision: this.worker_supervision,
      backend_launch_guard: this.backend_launch_guard,
      client: this.client,
      files: this.files,
      update_files: this.update_files,
      transfer: this.transfer,
      outbox,
      gateway_outbox: this.gateway_outbox,
      journal,
      runner: this.runner,
      presence: this.presence,
      paths: configuration.paths,
      request_exit: (code) => this.request_exit(code),
      on_failure,
    };
    this.sender = new MachineOutboxSender({
      store: outbox,
      client: this.client,
      contact_ms: () => this.presence.contact_ms,
      notify_confirmed: (receipt) => this.gateway_outbox.notify_confirmed(receipt),
      warn: console.warn,
      on_failure: (error) => on_failure(error instanceof Error ? error : new Error(String(error))),
    });
    const artifact_sync = (scope: 'ticket' | 'manager') =>
      new MachineArtifactSync({
        staff_command: bindings.staff_command,
        ...artifact_sync_folders(configuration.paths, scope),
        store: outbox,
        files: this.files,
        transfer: this.transfer,
        now_ns: () => BigInt(Date.now()) * 1_000_000n,
        warn: console.warn,
      });
    this.ticket_file_sync = artifact_sync('ticket');
    this.manager_file_sync = artifact_sync('manager');
    this.updates = bindings.updates(context);
    this.server_move = production_server_move({
      root: configuration.paths.root,
      machine_id: configuration.executor_id,
      panels_server_url: configuration.panels_server_url,
      http: configuration.http,
      client: this.client,
      files: this.files,
      saved_folders: configuration.paths.server_folders,
      child_processes: this.child_processes,
    });
    this.stay_awake = new StayAwake({
      root: configuration.paths.root,
      child_processes: this.child_processes,
      works: () => this.runner.works(),
      sends: () =>
        outbox.pending_count() > 0 ||
        this.ticket_file_sync.sending() ||
        this.manager_file_sync.sending(),
      home_answers: () => this.presence.leased(),
      can_sleep_now: () => this.lease.wake(),
    });
    this.lease = new MachineLeaseLoop({
      can_sleep: () => this.stay_awake.can_sleep(),
      simulators,
      client: this.client,
      workspace_root: configuration.paths.ticket_folders,
      presence: this.presence,
      outbox,
      journal,
      runner: this.runner,
      deleted_manager_folders: new DeletedManagerFolders({
        paths: configuration.paths,
        keeps_folders: () => is_cloud_computer || this.work_folders_are_served(),
        client: this.client,
        children: () => this.runner.native_children.retained_children(),
        warn: console.warn,
      }),
      // The home machine runs this too, because these folders are not in the files that it serves.
      deleted_chat_folders: new DeletedChatFolders({
        chats: () => adapters.private_chats(),
        client: this.client,
        children: () => this.runner.native_children.retained_children(),
        forget_answers: (conversation_id) => outbox.forget_answers({ conversation_id }),
        warn: console.warn,
      }),
      // The home machine runs this too, because only its machine code can sign out.
      removed_accounts: new RemovedAccounts({
        executor_root: configuration.paths.root,
        adapters,
        catalog: this.catalog,
        client: this.client,
        runner: this.runner,
        git: workspace_git,
        warn: console.warn,
      }),
      updates: this.updates,
      server_move: this.server_move,
      use_home_sign_ins: (in_use) => this.agent_sign_ins.use(in_use),
      skill_transfer,
      skill_issues: () => !!(skill_transfer.issues.length || this.skills.issues.length),
      after_lease: (connections_copy) => {
        this.follow_file_sync();
        this.connections.leased(connections_copy);
      },
      driver_kinds: adapters.drivers.map((driver) => driver.driver_kind),
      replaced: () => this.request_exit(1),
      staff_command: bindings.staff_command,
      messages: () => messages_app() !== null,
      holds_old_server:
        configuration.paths.server_folders !== null ||
        usual_server_roots(process.platform === 'darwin' ? 'darwin' : 'linux', homedir()).some(
          existsSync,
        ),
      known_server: () => this.server_link.current().server_id,
      removed: async (server_id) => {
        // The same process goes on with the removal after everything here stopped. A restart does too.
        await order_removal(configuration.paths, { server_id });
        this.request_exit(1);
      },
      on_failure: (error) => on_failure(error instanceof Error ? error : new Error(String(error))),
      warn: console.warn,
    });
  }
  static async open(
    configuration: MachineHostOptions,
    bindings: MachineHostBindings,
    cleanup_options: StopOptions,
  ): Promise<MachineHostService> {
    validate_executor_launch(
      configuration.executor_id,
      configuration.revision,
      configuration.panels_server_url,
    );
    let identity = parse_identity(
      configuration.identity ?? {
        protocol_version: PROTOCOL_VERSION,
        supports_work_moves: true,
        supports_user_input_decline: true,
        application_revision: configuration.revision,
        ...(configuration.build_id === undefined ? {} : { build_id: configuration.build_id }),
        spool_format_version: SPOOL_FORMAT_VERSION,
        executor_incarnation: randomUUID(),
        connection_generation: 0,
      },
    );
    let service: MachineHostService | undefined, startup_failure: Error | undefined;
    const on_failure = (error: Error) => {
      startup_failure ??= error;
      service?.failed(error);
    };
    const files = new FilesService(),
      update_files = new FilesService();
    files.on_failure(on_failure);
    update_files.on_failure(on_failure);
    const runtime = configuration.runtime ?? machine_runtime_settings();
    let outbox: OutboxStore | undefined;
    try {
      let replay_pending = false;
      if (runtime.handoff_path !== null) {
        identity = await handoff_identity(identity, update_files, runtime.handoff_path);
        replay_pending =
          (await read_record(update_files, runtime.handoff_path))?.replay_pending === true;
      }
      outbox = await OutboxStore.open(
        configuration.paths.spool,
        {
          monotonic: () => performance.now() / 1000,
          now_ns: () => BigInt(Date.now()) * 1_000_000n,
        },
        cleanup_options,
        on_failure,
      );
      const journal = await open_command_journal(
        outbox,
        identity.executor_incarnation,
        {
          outputs_module: new URL('../runner/logic/outcomes.ts', import.meta.url),
          now_ms: () => Date.now(),
          on_failure,
        },
        cleanup_options,
      );
      service = new MachineHostService(
        configuration,
        bindings,
        outbox,
        journal,
        identity,
        files,
        update_files,
        runtime,
        replay_pending,
      );
      if (startup_failure) throw startup_failure;
      return service;
    } catch (error) {
      if (service) {
        await service.stop(cleanup_options).catch(startup_cleanup_failed);
        await service.settled().catch(startup_cleanup_failed);
      } else {
        for (const result of await Promise.allSettled([
          files.stop(cleanup_options),
          update_files.stop(cleanup_options),
        ]))
          if (result.status === 'rejected') startup_cleanup_failed(result.reason);
        for (const result of await Promise.allSettled([files.settled(), update_files.settled()]))
          if (result.status === 'rejected') startup_cleanup_failed(result.reason);
        if (outbox) {
          await outbox.stop(cleanup_options).catch(startup_cleanup_failed);
          await outbox.settled().catch(startup_cleanup_failed);
        }
      }
      throw error;
    }
  }
  /** True while the current address is the local link of the folders this machine works in. */
  private work_folders_are_served(): boolean {
    return work_folders_are_served(this.configuration.paths.server_folders, this.client.server_url);
  }
  /**
   * Served folders need no file sync. Once the address leaves that local link, as after the
   * server moved to another machine, the Ticket and Manager files start to travel.
   */
  private follow_file_sync(): void {
    if (this.work_folders_are_served()) return;
    this.ticket_file_sync.start();
    this.manager_file_sync.start();
  }
  /** The version before reads with these helpers, so they stay until it cannot come back. */
  private clean_after_earlier_helpers(): void {
    void clean_message_files(this.one_shot_children);
    const messages = messages_app();
    if (messages)
      void remove_gbrain_helper(messages, homedir(), this.one_shot_children).catch(
        (error: unknown) => console.warn('GBrain Helper could not be removed', String(error)),
      );
  }
  private failed(error: unknown): void {
    this.failures.add(error);
    this.request_exit(1);
  }
  start(): Promise<void> {
    if (this.options) return Promise.reject(new ServerLifecycleError('Mac host is shutting down.'));
    this.starting ??= (async () => {
      void this.reports.start();
      await this.client.use_saved_credential(
        credential_path(this.configuration.paths.root),
        this.bindings.staff_command,
      );
      this.controller.signal.throwIfAborted();
      try {
        await migrate_once(
          this.configuration.paths.run,
          {
            runtime: this.worker_supervision,
            files: this.files,
            inspect_legacy: legacy_process_inspector(this.one_shot_children),
            platform: {
              snapshot: (signal) =>
                mac_agent_process_platform(this.one_shot_children).snapshot(signal),
              signal: (target, signum, signal) =>
                mac_agent_process_platform(this.one_shot_children).signal(target, signum, signal),
            },
            warn: console.warn,
          },
          this.controller.signal,
        );
      } catch (error) {
        this.controller.signal.throwIfAborted();
        if (
          !(error instanceof SyntaxError) &&
          !(error instanceof ExecutorValidationError) &&
          !(error instanceof Error && 'code' in error)
        )
          throw error;
        console.warn('Legacy cleanup compatibility pass:', error);
      }
      const reconciliation = await reconcile(
        join(this.configuration.paths.run, 'worker-processes'),
        { runtime: this.worker_supervision },
      );
      for (const owned of reconciliation.records)
        if (!owned.result.complete)
          console.warn(
            `Worker cleanup remains unproven ticket=${owned.ticket_id} conversation=${owned.conversation_id} record=${owned.record_path}: ${owned.result.reason}`,
          );
      const { stopped } = await this.runner.refresh_worker_cleanup({ revoke_pending: true });
      await delete_finished_records(join(this.configuration.paths.run, 'worker-processes'), {
        runtime: this.worker_supervision,
        ended: stopped,
        now_ms: Date.now(),
      });
      this.controller.signal.throwIfAborted();
      await this.github_access.start();
      this.controller.signal.throwIfAborted();
      await this.agent_sign_ins.start();
      await this.gateway.start(this.configuration.paths.ipc_socket);
      this.controller.signal.throwIfAborted();
      await this.mailbox.start(() => {
        this.controller.signal.throwIfAborted();
        this.updates.start(() => {
          this.lease.wake();
          this.clean_after_earlier_helpers();
        });
        this.sender.start();
        this.follow_file_sync();
        this.server_move.start();
        this.cleanup_loop.start();
        // Load the skill publisher before the first launch. Each start still installs its snapshot.
        this.skills.start();
        this.lease.start();
      });
      await this.stay_awake.start();
    })();
    void this.starting.catch((error) => {
      if (!this.controller.signal.aborted) {
        this.startup_failed = true;
        this.failed(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return this.starting;
  }
  request_exit(code: number): void {
    if (code !== 0 && this.exit_code === 0) this.exit_code = code;
    this.bindings.exiting?.(this.exit_code);
    void this.stop(
      this.options ?? { deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS },
    ).catch((error: unknown) => console.error('Mac host stop failed:', failure_detail(error)));
  }
  async run(): Promise<number> {
    try {
      await this.start();
    } catch (error) {
      if (!(this.controller.signal.aborted && is_shutdown_business_cancellation(error)))
        throw error;
    }
    await this.actual;
    return this.exit_code;
  }
  private begin_stop(owner: MachineOwnedService): void {
    this.stopping.add(owner);
    try {
      void owner.stop(this.options!).catch((error) => {
        if (
          !(error instanceof ShutdownDeadlineExceeded) &&
          !(
            error instanceof ServerLifecycleError && error.cause instanceof ShutdownDeadlineExceeded
          )
        )
          this.failures.add(error);
      });
    } catch (error) {
      this.failures.add(error);
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.options ??= options;
    if (!this.cleanup) {
      this.cleanup = Promise.resolve().then(() => this.drain());
      void this.cleanup.then(this.resolve_actual, this.reject_actual);
      this.reports.stop(this.exit_code, this.startup_failed);
      this.runner.seal();
      this.child_processes.seal();
      this.one_shot_children.seal();
      this.connection_reader.stop();
      this.controller.abort();
      for (const owner of [
        this.gateway,
        this.connections,
        this.github_access,
        this.agent_sign_ins,
        this.github_door,
        this.previews,
        this.mailbox,
        this.stay_awake,
        this.lease,
        this.updates,
        this.server_move,
        this.sender,
        this.ticket_file_sync,
        this.manager_file_sync,
        this.home_departures,
        this.catalog,
        this.cleanup_loop,
        this.runner,
        this.client,
      ])
        this.begin_stop(owner);
    } else for (const owner of this.stopping) this.begin_stop(owner);
    return observe_shutdown(
      this.actual,
      options,
      'Mac host ownership remains unfinished at the shutdown deadline.',
    );
  }
  private async join(operations: readonly Promise<unknown>[]): Promise<void> {
    for (const result of await Promise.allSettled(operations))
      if (
        result.status === 'rejected' &&
        !(this.controller.signal.aborted && is_shutdown_business_cancellation(result.reason))
      )
        this.failures.add(result.reason);
  }
  private async drain(): Promise<void> {
    await this.join([
      this.starting ?? Promise.resolve(),
      ...[...this.stopping].map((owner) => owner.settled()),
      this.child_processes.settled(),
      this.one_shot_children.settled(),
    ]);
    await this.join([
      (async () => {
        // stop() observes the deadline. File owners wait for actual metadata cleanup.
        void this.worker_supervision.close(this.options!).catch(() => {});
        await this.worker_supervision.shutdown_settled;
      })(),
    ]);
    this.supervision_commands.seal();
    await this.join([this.supervision_commands.settled()]);
    for (const owner of [this.update_files, this.files, this.journal, this.outbox]) {
      this.begin_stop(owner);
      await this.join([owner.settled()]);
    }
    if (this.failures.size)
      throw new AggregateError(
        [...this.failures],
        'Mac host cleanup failed after actual settlement.',
      );
  }
  settled(): Promise<void> {
    return this.actual;
  }
}
