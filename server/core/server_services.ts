import { Deferred } from './deferred.ts';
import {
  remove_folders_of_deleted_managers,
  settle_quarantined_manager_files,
} from '../files/lifecycle.ts';
import { resume_recipient_deliveries } from '../message_delivery/recovery.ts';
import { tasks_on } from '../cloud/data.ts';
import { cloud_is_on } from '../cloud/switch.ts';
import type { CloudComputers } from '../cloud/index.ts';
import { bind_cloud_setup } from '../cloud_setup/bound.ts';
import { CloudSetup } from '../cloud_setup/index.ts';
import { personal_skill_routes } from '../skills/personal_routes.ts';
import { ConnectionCopyInbox } from '../connections/copy_inbox.ts';
import { FoundMarks } from '../connections/found_marks.ts';
import { found_connection_routes } from '../connections/found_routes.ts';
import { create_cloud_setup_routes } from '../cloud_setup/routes.ts';
import { Subagents } from '../subagents/index.ts';
import { create_subagent_routes } from '../subagents/routes.ts';
import { CommandApprovals } from '../command_approvals/index.ts';
import { create_command_approval_routes } from '../command_approvals/routes.ts';
import Fastify from 'fastify';
import { install_request_lifetime } from './http/lifetime.ts';
import { initialize_server_location, read_persisted_server_location } from '../server_link/data.ts';
import { install_earlier_headers } from './http/renamed_headers.ts';
import { install_server_link } from '../server_link/http.ts';
import { remove_copy_after_move, startup_move_hold } from '../server_move/hold.ts';
import { dirname, join } from 'node:path';
import { begin_startup_phase } from './startup_diagnostics.ts';
import { start_home_labels } from '../tickets/core/home_labels.ts';
import { start_facts_rebuild } from '../conversation/record/data/rebuild_facts.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import type { FastifyInstance, FastifyListenOptions } from 'fastify';
import { BackendPickerResources } from '../conversation/snapshot/resource_versions.ts';
import { createAreasRuntime } from '../areas.ts';
import { createApp } from '../app.ts';
import { ChatPreviews } from '../files/chat_previews.ts';
import { buildClock } from './clock.ts';
import { OWNER, PlannerError } from './contracts.ts';
import { applicationRootFromEnvironment, type Config } from './config.ts';
import { ATTENTION_CHANGED, ChangeSignal } from './changes/index.ts';
import { checkpointDatabase, createDatabase } from './database/index.ts';
import { DatabaseReaders } from '../database_readers/index.ts';
import { require_application_schema } from './database/admission.ts';
import { recover_interrupted_install } from '../environments/updates/interrupted_install.ts';
import { notify_chief as notify_chief_of_integrity_faults } from '../tickets/integrity_notice.ts';
import { acquireLock } from './locks/index.ts';
import type { OwnedAreaContext } from './authority/register.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import {
  createConversationRoutes,
  createRecordedConversationRoutes,
} from '../conversation/routes.ts';
import { createConversationSearchRoutes } from '../conversation/search/routes.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { create_github_routes } from '../github/routes.ts';
import { HomeGitHub } from '../github/compose.ts';
import { facts_after_ticket_audit } from '../github/data.ts';
import { CLOUD_ACCOUNT } from '../cloud/data.ts';
import { fly_accounts } from '../fly/accounts.ts';
import { fly_program } from '../fly/compose.ts';
import { CheckWaits } from '../github/check_waits/index.ts';
import { joined_macs } from '../executor/imessage/home.ts';
import { home_machine_id } from '../machines/home.ts';
import { createBackendRoutes } from '../conversation/snapshot/routes.ts';
import { createDriverRoutes } from '../drivers/http/routes.ts';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import { bind_model_source } from '../conversation/backend_state.ts';
import { create_backend_runtime } from '../conversation/snapshot/composition.ts';
import { CredentialRequestOperations } from '../connections/keys/requests/service.ts';
import { ConnectionOperations } from '../connections/service.ts';
import { unsettled_restore_of_home } from '../connections/restored.ts';
import type { CardServices } from '../boss_chat/cards/contracts.ts';
import { program_name, programs_on, transcribe_voice_note } from '../boss_chat/app.ts';
import { BossChat } from '../boss_chat/index.ts';
import { SlackPlace, slack_routes } from '../boss_chat/slack/index.ts';
import { TelegramPlace, telegram_routes } from '../boss_chat/telegram/index.ts';
import { SavedKeys } from '../connections/keys/index.ts';
import { move_voice_key } from '../conversation/voice_transcription/key.ts';
import { PrivateTexts } from '../connections/private_texts.ts';
import { AgentSignIns } from '../agent_sign_ins/index.ts';
import { create_agent_sign_in_routes } from '../agent_sign_ins/routes.ts';
import { create_connections } from '../connections/compose.ts';
import {
  createConnectionRoutes,
  createServiceFileRoute,
  createSignInReturnRoute,
} from '../connections/routes.ts';
import { createCredentialRequestRoutes } from '../connections/keys/requests/routes.ts';
import type { UsageHttpRuntime } from '../conversation/usage/contracts.ts';
import { refresh_route } from '../agent_accounts/routes.ts';
import { read_usage_accounts } from '../conversation/backend_usage/accounts.ts';
import { start_allowance_refresh } from '../conversation/usage/allowance_refresh.ts';
import { create_operation, work_move_runtime } from '../work_moves/operations.ts';
import { createUsageRoutes } from '../conversation/usage/routes.ts';
import { UsageAccountResources } from '../conversation/backend_usage/resource_versions.ts';
import { RecordedUsageWindows } from '../conversation/usage/recorded_windows.ts';
import { RecordedUsageResources } from '../conversation/usage/resource_versions.ts';
import { run_automatic_recovery } from '../conversation/deploy_interruptions/coordinator.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { createAttachmentUploadRoutes } from '../conversation/attachment_uploads/routes.ts';
import { create_memory_routes, memory_files } from '../memory/routes.ts';
import type { Memory } from '../memory/memory.ts';
import { create_wrapped_routes } from '../wrapped/routes.ts';
import { WrappedMonths } from '../wrapped/service.ts';
import { MemorySources } from '../memory_sources/index.ts';
import { create_memory_source_routes } from '../memory_sources/routes.ts';
import { apply_without_record, Events } from '../calendar/index.ts';
import { CalendarResources } from '../calendar/resource_versions.ts';
import { create_calendar_routes } from '../calendar/routes.ts';
import { createVoiceRoutes } from '../conversation/voice_transcription/routes.ts';
import { remove_unused_stage_designs } from '../worker_types/stage_designs.ts';
import { remove_unnamed_proposal_files, stored_proposal_files } from '../tickets/proposal_files.ts';
import { CLEANUP_INTERVAL_SECONDS } from '../conversation/attachment_uploads/configuration.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { capture_conversation_attention } from '../notifications/attention.ts';
import type { EnvironmentRuntime } from '../environments/contracts.ts';
import { HttpRequestScope } from './http/lifetime.ts';
import { open_executor_links } from './http/executor_link.ts';
import type { PrivateSocket } from './http/private_socket.ts';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
  ComposedBackgroundService,
} from '../lifecycle/contracts.ts';
import {
  compose_background_services,
  dispatcher_admitted,
  reconcile_background_attention,
} from '../lifecycle/background.ts';
import type {
  ConversationCompositionContext,
  TestCompositionContext,
  ServerOptions,
} from './start.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { command_run_receiver } from '../runtime/command_step_start.ts';
import { ServiceResources } from './service_resources.ts';

interface ServerLifetime {
  media_lifetime: AbortController;
  request_lifetime: HttpRequestScope;
  child_processes: OwnedChildProcesses;
  one_shot_children: OwnedOneShotChildren;
  isClosing(): boolean;
  shutdown_options(): StopOptions;
}

/** Service constructors reserve custody before any factory or asynchronous continuation. */
export class ServerServices {
  readonly resources = new ServiceResources();
  readonly environments = this.resources.service<EnvironmentRuntime>(
    'environment services',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  readonly recorded_usage_windows = new RecordedUsageWindows();
  readonly areas = createAreasRuntime(() => [
    new RecordedUsageResources(this.recorded_usage_windows),
    ...(this.calendar.value ? [new CalendarResources(this.calendar.value)] : []),
    ...(this.backend.value
      ? [
          new BackendPickerResources(this.backend.value),
          new UsageAccountResources(this.backend.value),
        ]
      : []),
  ]);
  readonly conversationWrites = new ConversationHttpWriteScope();
  readonly background = this.resources.service<ComposedBackgroundService>(
    'background services',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  readonly backend = this.resources.service<BackendHttpRuntime>(
    'backend services',
    (value, stop) => value.shutdown?.(stop),
    (value) => value.settled(),
  );
  readonly executor = this.resources.service<HomeExecutorRegistry>(
    'executor services',
    (value, stop) => value.stop(stop),
    (value) => value.settled(),
  );
  readonly core = this.resources.service<SqliteProcessConversationSystem>(
    'conversation core',
    (value, stop) => value.shutdown(stop),
    (value) => value.settled(),
  );
  readonly memory = this.resources.service<Memory>(
    'memory',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  readonly wrapped = this.resources.service<WrappedMonths>('wrapped months', (value) =>
    value.close(),
  );
  readonly uploads = this.resources.service<AttachmentUploadService>(
    'attachment transfers',
    (value, stop) => value.drain(stop),
    (value) => value.settled(),
  );
  readonly cloud = this.resources.service<CloudComputers>(
    'cloud computers',
    (value) => value.stop(),
    (value) => value.settled(),
  );
  readonly cloud_setup = this.resources.service<CloudSetup>('cloud setup', (value) => value.stop());
  readonly command_approvals = this.resources.service<CommandApprovals>(
    'command approvals',
    (value) => value.stop(),
  );
  readonly subagents = this.resources.service<Subagents>(
    'sub-agents',
    (value) => value.stop(),
    (value) => value.settled(),
  );
  readonly app = this.resources.service<FastifyInstance>('HTTP server', (value) => value.close());
  readonly credentials = this.resources.service<CredentialRequestOperations>(
    'credential requests',
    (value, stop) => value.finish_operations(stop),
    (value) => value.settled(),
  );
  readonly agent_sign_ins = this.resources.service<AgentSignIns>('agent sign-ins', (value) =>
    value.close(),
  );
  readonly connections = this.resources.service<ConnectionOperations>(
    'connections',
    (value, stop) => value.close(stop),
    (value) => value.cards.settled(),
  );
  readonly memory_sources = this.resources.service<MemorySources>(
    'memory sources',
    (value) => value.close(),
    (value) => value.settled(),
  );
  readonly calendar = this.resources.service<Events>(
    'calendar',
    (value) => value.close(),
    (value) => value.settled(),
  );
  /** Its look runs on the clock of the areas, which also stops it. */
  private check_waits: CheckWaits | undefined;
  readonly github = this.resources.service<HomeGitHub>(
    'GitHub access',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  database: ReturnType<typeof createDatabase> | undefined;
  readers: DatabaseReaders | undefined;
  #readers_ready: Promise<void> | undefined;
  dispatcher: ReturnType<typeof acquireLock> = null;
  private readonly home_address = new Deferred<string | null>();
  publication: SignalPublicationCoordinator | undefined;
  environmentsStarting: Promise<void> | undefined;
  attachment_cleanup_timer: ReturnType<typeof setInterval> | undefined;
  executor_link: PrivateSocket | undefined;
  attachment_cleanup_work: Promise<unknown> | undefined;
  recovery: Promise<void> | undefined;
  readonly write_admission: WriteAdmission;
  private stop_facts_rebuild: (() => Promise<void>) | undefined;
  private stop_home_labels: (() => void) | undefined;
  private normal_work_timer: ReturnType<typeof setInterval> | undefined;
  private normal_work_release: Promise<void> | undefined;
  #ownership_current = true;
  #signalRevoked = false;
  readonly config: Config;
  readonly options: ServerOptions;
  readonly lifetime: ServerLifetime;

  constructor(config: Config, options: ServerOptions, lifetime: ServerLifetime) {
    this.config = config;
    this.options = options;
    this.lifetime = lifetime;
    // The one write gate. A conversation system that a test host supplies brings its own.
    this.write_admission =
      options.conversationSystem?.write_admission ??
      new WriteAdmission(join(dirname(config.db_path), 'update-barrier.json'));
  }

  requireOwnership = (): void => {
    if (!this.#ownership_current) throw new Error('the conversation runtime is shut down');
  };
  revokeSignal = (): void => {
    if (this.#signalRevoked) return;
    this.#signalRevoked = true;
    this.publication?.invalidate('shutdown');
  };
  close_database(): void {
    this.database?.close();
    this.#ownership_current = false;
  }
  assert_startup_open(): void {
    if (this.lifetime.isClosing()) throw new Error('Server closed during startup');
  }

  async create_record() {
    this.assert_startup_open();
    const { config, options, areas } = this;
    const { media_lifetime, one_shot_children, child_processes } = this.lifetime;
    const changes = new ChangeSignal();
    const clock = buildClock(config);
    const interrupted = await recover_interrupted_install({
      database: config.db_path,
      app_root: applicationRootFromEnvironment(),
      app_sha: config.app_sha,
    });
    // The previous app is back in place. Exit, so the service manager starts it.
    if (interrupted === 'rolled_back')
      throw new Error(
        'An interrupted update was undone; Regular Staff restarts on the previous version',
      );
    this.assert_startup_open();
    require_application_schema(config.db_path);
    const database = createDatabase(config.db_path, {
      commitSteps: areas.commitSteps,
      onChange: () => changes.emit(),
      onNotice: (notice) => {
        if (notice === ATTENTION_CHANGED) changes.attention.emit();
      },
    });
    this.database = database;
    if (config.read_threads_lists || config.read_threads_versions) {
      this.readers = new DatabaseReaders(config.db_path, () =>
        checkpointDatabase(database, 'PASSIVE'),
      );
      // They load while the rest starts, and `create_http` waits for them. So an update with a
      // broken reader fails its start. A test server starts each one with its first read, because
      // their code takes about a second to load.
      if (!config.test_mode) {
        this.#readers_ready = this.readers.start();
        void this.#readers_ready.catch(() => {});
      }
    }
    initialize_server_location(database);
    const publication = new SignalPublicationCoordinator({
      database,
      require_runtime_ownership: this.requireOwnership,
      published: (tx, conversation_id, attention, before) => {
        capture_conversation_attention(tx, conversation_id, clock.nowUnix(), attention, before);
        // A wait for checks starts and ends without an event, and an open conversation shows it.
        if (before && before.activity !== attention.activity)
          areas.getRuntime().live_tail.publish_status_changed(conversation_id);
      },
    });
    this.publication = publication;
    areas.bindPublication(publication);
    const integrity_issues = areas.prepare(database, clock);
    if (!config.test_mode && (config.dispatch_enabled || config.notifications_enabled))
      this.dispatcher = acquireLock(config.dispatcher_lock_path);
    const executor =
      options.createExecutor?.({
        database,
        config,
        clock,
        changes,
        media_signal: media_lifetime.signal,
        one_shot_children,
        child_processes,
        program_wait: (conversation_id, waiting) =>
          areas.getRuntime().live_tail.set_waiting_for_program(conversation_id, waiting),
      }) ?? null;
    this.executor.own(executor ?? undefined);
    database.read((sql) => executor?.load(sql));
    // The Ticket core takes every machine's command results.
    executor?.bind_command_run_receiver(command_run_receiver(() => clock.nowUnix()));
    const saved_keys = new SavedKeys(database, config, () => clock.nowUnix());
    const before_record: Omit<ConversationCompositionContext, 'record'> = {
      database,
      saved_keys,
      config,
      clock,
      changes,
      publication,
      require_runtime_ownership: this.requireOwnership,
      revoke_signal: this.revokeSignal,
      one_shot_children,
      child_processes,
      executor,
      write_admission: this.write_admission,
      memory: () => this.memory.value ?? undefined,
    };
    const open_runs = options.readOpenRuns?.(before_record) ?? new Map();
    areas.initialize(database, config, clock, open_runs);
    saved_keys.move_old_values();
    move_voice_key(saved_keys, config);
    this.agent_sign_ins.own(
      new AgentSignIns(
        database,
        new PrivateTexts(database, config.db_path, () => clock.nowUnix()),
        {
          folder: join(dirname(config.db_path), 'agent-sign-ins'),
          environment: process.env,
          child_processes,
          one_shot_children,
        },
        { may_renew: () => this.runs_the_agents() },
      ),
    );
    const context: ConversationCompositionContext = {
      ...before_record,
      record: { ...areas.getRuntime(), readers: this.readers },
    };
    return { context, integrity_issues };
  }

  /** A trial home, or a second home on the same data, must not touch the boxes or renew a sign-in. */
  private runs_the_agents(): boolean {
    return dispatcher_admitted(this.config, this.dispatcher !== null);
  }

  create_conversation(context: ConversationCompositionContext) {
    const { options, config, areas, conversationWrites } = this;
    const { database, clock, publication, one_shot_children } = context;
    const { media_lifetime } = this.lifetime;
    const core = options.createConversationCore?.(context);
    this.core.own(core);
    this.assert_startup_open();
    const credentials = core
      ? new CredentialRequestOperations({
          database,
          core,
          writes: conversationWrites,
          now: () => clock.nowUnix(),
        })
      : undefined;
    this.credentials.own(credentials);
    const { child_processes } = context;
    const github = core
      ? new HomeGitHub({
          child_processes,
          home_machine: () =>
            this.executor.value?.backend_controls_for(database.read(home_machine_id)) ?? null,
        })
      : undefined;
    this.github.own(github);
    const connections =
      core && github
        ? create_connections(
            {
              ...{ database, core, config, child_processes },
              macs: joined_macs(database, () => this.executor.value),
              saved_keys: context.saved_keys,
              availabilityChanged: () => context.changes.emit(),
              writes: conversationWrites,
              now: () => clock.nowUnix(),
            },
            {
              github: { ...github.program, facts_for_machine: facts_after_ticket_audit },
              [CLOUD_ACCOUNT]: fly_program({
                task_count: tasks_on,
                // An account that is connected can still have boxes, so it can always sign in again.
                can_sign_in: () =>
                  database.read((sql) => cloud_is_on(sql) || fly_accounts(sql).length > 0),
              }),
            },
          )
        : undefined;
    this.connections.own(connections);
    if (connections && options.createMemory)
      this.memory_sources.own(
        new MemorySources({ database, connections, now: () => clock.nowUnix() }),
      );
    if (connections) {
      const calendar = new Events({
        ...{ database, connections, apply: apply_without_record },
        now_ms: () => clock.now().getTime(),
        can_write: () => this.write_admission.admits('write'),
      });
      connections.agent_actions = calendar.agent_actions;
      this.calendar.own(calendar);
    }
    const github_access = github && connections ? github.connect(database, connections) : undefined;
    this.check_waits = github_access
      ? new CheckWaits({
          ...{ database, clock, github: github_access },
          write_admission: this.write_admission,
        })
      : undefined;
    const uploads = new AttachmentUploadService(database, config.db_path, {
      signal: media_lifetime.signal,
    });
    this.uploads.own(uploads);
    const conversation_http = core
      ? { core, record: context.record, writes: conversationWrites }
      : null;
    const backendServices =
      options.createBackendServices?.(context) ??
      create_backend_runtime({
        database,
        config,
        now: () => clock.now(),
        one_shot_children,
      });
    this.backend.own(backendServices);
    bind_model_source(database, (machine) =>
      backendServices.machine_backends
        ? backendServices.machine_catalog(machine)
        : backendServices.backend_snapshots,
    );
    this.assert_startup_open();
    const conversationSystem = options.conversationSystem ?? core;
    const with_agents = { ...context, core, backends: backendServices };
    const memory = options.createMemory?.(with_agents);
    this.memory.own(memory);
    const find_writer = options.createWrappedWriter?.(with_agents);
    if (find_writer)
      this.wrapped.own(
        new WrappedMonths({
          ...{ database, readers: this.readers, find_writer },
          now: () => clock.nowUnix(),
        }),
      );
    this.assert_startup_open();
    if (core)
      areas.bindRuntimeFacts(async (conversation_id) => ({
        running: await core.is_running(conversation_id),
      }));
    publication.bind_runtime((conversation_id) => core?.runtime_turn(conversation_id) ?? null);
    options.beforePublication?.(database);
    this.assert_startup_open();
    publication.initialize();
    // The alerts read what this server just published, not what the last one left.
    if (this.runs_the_agents()) reconcile_background_attention({ database });
    areas.attachNavigation();
    const testContext: TestCompositionContext = {
      ...context,
      shutdown_options: this.lifetime.shutdown_options,
      core,
      conversationSystem,
      backendServices,
      connections,
    };
    return {
      core,
      credentials,
      connections,
      github_access,
      uploads,
      conversation_http,
      backendServices,
      conversationSystem,
      testContext,
    };
  }

  async create_environments(context: TestCompositionContext) {
    const environments = await this.options.createEnvironments?.(context);
    this.environments.own(environments);
    this.assert_startup_open();
    const executor = this.executor.value;
    if (executor) {
      if (!environments?.machine_updates)
        throw new Error('Configured executor requires the invocation Mac update service.');
      executor.bind_updates(environments.machine_updates);
      const copies = this.connections.value?.copies;
      if (copies) executor.bind_connections((machine_id) => copies.hash(machine_id));
      if (environments.server_move_notice)
        executor.bind_server_move(environments.server_move_notice);
      if (environments.exclude_home_moves)
        executor.exclude_server_move(environments.exclude_home_moves);
    }
    return environments;
  }

  create_background(context: TestCompositionContext, environments: EnvironmentRuntime | undefined) {
    const { options } = this;
    const { core, connections } = context;
    const keys = this.credentials.value;
    const boss_chat =
      core && connections && keys && this.create_boss_chat(context, { core, connections, keys });
    const ownedContext: OwnedAreaContext = {
      readers: this.readers,
      database: context.database,
      saved_keys: context.saved_keys,
      config: context.config,
      clock: context.clock,
      changes: context.changes,
      signalAuthority: context.publication,
      conversationSystem: context.conversationSystem,
      connections: this.connections.value,
      small_agent: options.createSmallAgent?.(context),
      check_waits: this.check_waits,
      home_address: this.home_address.promise,
      assert_database_owned: context.require_runtime_ownership,
    };
    const background = compose_background_services(ownedContext, {
      dispatcher_owned: this.dispatcher !== null,
      enable_worker_readiness: options.enableWorkerReadiness,
      command_runs: this.executor.value ?? null,
      before_poll: environments
        ? () => {
            const environmentHold = environments.before_worker_readiness_poll();
            const explicitHold = options.beforeWorkerReadinessPoll?.() ?? false;
            return environmentHold || explicitHold;
          }
        : options.beforeWorkerReadinessPoll,
      areaLoops: options.areaLoops,
      notificationDelivery: options.notificationDelivery,
      stallChecker: options.stallChecker,
      boss_chat: boss_chat && (() => boss_chat),
    });
    this.background.own(background);
    return background;
  }

  private boss_chat_app(
    context: TestCompositionContext,
    system: CardServices['core'],
  ): CardServices['app'] {
    const { database, clock, config, saved_keys } = context;
    const backends = this.backend.value!;
    return {
      memory: () => this.memory.value?.front,
      transcribe: (bytes, media_type) =>
        transcribe_voice_note(config, saved_keys, bytes, media_type),
      programs: (machine_id) => programs_on(backends, database, machine_id),
      program_name: (backend_key) => program_name(backends, backend_key),
      usage: (sql) =>
        read_usage_accounts(sql, backends.backend_state?.usage_refresh.view() ?? null),
      refresh_usage: () => start_allowance_refresh(this.usage_runtime(context), database),
      move_boss: (machine_id) => {
        const registry = this.executor.value;
        if (!registry) throw new PlannerError('validation', 'Machine work is unavailable.');
        const services = {
          ...{ database, system, registry },
          now: () => clock.nowUnix(),
          principal: OWNER,
        };
        const runtime = work_move_runtime(database);
        runtime.assert_open();
        const operation = create_operation(services, machine_id, { kind: 'chief' });
        runtime.submit(services, operation);
        return operation.operation_id;
      },
    };
  }
  private usage_runtime(context: ConversationCompositionContext): UsageHttpRuntime {
    const { options } = this;
    const backends = this.backend.value!;
    return {
      conversation_runtime_available: (options.conversationSystem ?? this.core.value) !== undefined,
      backend_state: backends.backend_state,
      backend_ids: backends.backend_ids,
      machine_backends: options.createUsageControls?.(context) ?? backends.machine_backends,
      recorded_windows: this.recorded_usage_windows,
      announce: () => context.changes.emit(),
      run: async (operation) => await this.conversationWrites.run(operation),
      allowance_refresh: { backends },
    };
  }

  private create_boss_chat(
    context: TestCompositionContext,
    parts: Pick<CardServices, 'core' | 'connections' | 'keys'>,
  ): ComposedBackgroundService {
    const { database, clock, changes, config, saved_keys } = context;
    const origin = config.trusted_ingress_canonical_origin;
    const { db_path } = config;
    const app = this.boss_chat_app(context, parts.core);
    const chat = new BossChat(
      { ...parts, saved_keys, app, database, db_path, clock, changes, origin },
      [
        {
          id: 'slack',
          name: 'Slack',
          command_prefix: '/boss ',
          make: (saved) => {
            const slack = new SlackPlace({
              saved,
              saved_keys,
              changes,
              now: () => clock.nowUnix(),
              home_address: origin,
              slack_address: this.options.slack_address,
            });
            this.areas.bind_boss_chat_settings(slack_routes(slack));
            return slack;
          },
        },
        {
          id: 'telegram',
          name: 'Telegram',
          command_prefix: '/',
          make: (saved) => {
            const telegram = new TelegramPlace({
              saved,
              saved_keys,
              now: () => clock.nowUnix(),
              home_address: origin,
              telegram_address: this.options.telegram_address,
            });
            this.areas.bind_boss_chat_settings(telegram_routes(telegram));
            return telegram;
          },
        },
      ],
    );
    return {
      // Connections clears the mark of a restore at the end of its first check, which starts later.
      start: () => chat.start(unsettled_restore_of_home(config.db_path)),
      close: () => chat.close(),
      settled: () => chat.settled(),
    };
  }

  async create_http(
    context: ConversationCompositionContext,
    conversation: ReturnType<ServerServices['create_conversation']>,
    environments: EnvironmentRuntime | undefined,
  ) {
    const { options, config, areas, conversationWrites } = this;
    const { database, changes, clock, publication } = context;
    const {
      core,
      credentials,
      connections,
      github_access,
      uploads,
      conversation_http,
      backendServices,
      conversationSystem,
      testContext,
    } = conversation;
    const { media_lifetime, request_lifetime } = this.lifetime;
    const executor = this.executor.value ?? null;
    const agent_sign_ins = this.agent_sign_ins.value!;
    if (connections) {
      const { cards } = connections;
      const setup = new CloudSetup({ database, changes, cards });
      bind_cloud_setup(database, setup);
      this.cloud_setup.own(setup);
      this.command_approvals.own(
        new CommandApprovals({
          database,
          changes,
          connections,
          now: () => context.clock.nowUnix(),
        }),
      );
    }
    if (connections && core)
      this.subagents.own(new Subagents({ database, changes, core, cards: connections.cards }));
    const cloud_setup = this.cloud_setup.value;
    const subagents = this.subagents.value;
    const command_approvals = this.command_approvals.value;
    this.assert_startup_open();
    const testAreas =
      typeof options.testAreas === 'function'
        ? options.testAreas(testContext)
        : (options.testAreas ?? []);
    this.assert_startup_open();
    const background = this.create_background(testContext, environments);
    const application_ready = begin_startup_phase('HTTP composition');
    const usage = this.usage_runtime(context);
    const connection_copy_inbox = new ConnectionCopyInbox();
    const found_marks = new FoundMarks(executor);
    const app = await createApp(config, {
      own_app: (created) => {
        this.app.own(created);
      },
      request_lifetime,
      database,
      saved_keys: context.saved_keys,
      agent_sign_ins,
      readers: this.readers,
      changes,
      previews: areas.previews,
      chatPreviews: new ChatPreviews(this.lifetime.one_shot_children),
      uploads,
      areas: [
        ...areas.areas,
        {
          prefix: '/api',
          routes: personal_skill_routes(executor, github_access, () => changes.emit()),
        },
        {
          prefix: '/api',
          routes: found_connection_routes({
            executor,
            connections,
            copy_inbox: connection_copy_inbox,
            marks: found_marks,
          }),
        },
        {
          prefix: '/api/conversation',
          routes: createConversationSearchRoutes(this.lifetime.one_shot_children),
        },
        { prefix: '/api', routes: refresh_route(usage) },
        { prefix: '/api', routes: createCredentialRequestRoutes(credentials ?? null) },
        { prefix: '/api', routes: create_agent_sign_in_routes(agent_sign_ins) },
        ...(cloud_setup
          ? [{ prefix: '/api', routes: create_cloud_setup_routes(cloud_setup) }]
          : []),
        ...(command_approvals
          ? [{ prefix: '/api', routes: create_command_approval_routes(command_approvals) }]
          : []),
        ...(subagents ? [{ prefix: '/api', routes: create_subagent_routes(subagents) }] : []),
        { prefix: '/api', routes: createConnectionRoutes(connections ?? null, found_marks) },
        { prefix: '', routes: createSignInReturnRoute(connections ?? null) },
        { prefix: '', routes: createServiceFileRoute(connections ?? null) },
        {
          prefix: '/api/conversation/usage',
          routes: createUsageRoutes(usage),
        },
        {
          prefix: '/api/conversation/attachment-uploads',
          routes: createAttachmentUploadRoutes(uploads, conversation_http),
        },
        {
          prefix: '/api/conversation',
          routes: createVoiceRoutes({ signal: media_lifetime.signal, writes: conversationWrites }),
        },
        ...(this.memory.value
          ? [
              { prefix: '/api', routes: create_memory_routes(this.memory.value) },
              { prefix: '', routes: memory_files(this.memory.value.front) },
            ]
          : []),
        ...(this.wrapped.value
          ? [{ prefix: '/api', routes: create_wrapped_routes(this.wrapped.value) }]
          : []),
        ...(this.memory_sources.value
          ? [{ prefix: '/api', routes: create_memory_source_routes(this.memory_sources.value) }]
          : []),
        ...(this.calendar.value
          ? [{ prefix: '/api', routes: create_calendar_routes(this.calendar.value) }]
          : []),
        ...(environments?.areas ?? []),
        { prefix: '/api', routes: createDriverRoutes(backendServices) },
        {
          prefix: '/api',
          routes: create_github_routes({
            machine_controls: (id) => backendServices.machine_backends?.(id) ?? null,
            access: github_access ?? null,
            check_waits: this.check_waits ?? null,
          }),
        },
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(backendServices, {
            available: conversationSystem !== undefined,
            writes: conversationWrites,
          }),
        },
        {
          prefix: '/api/conversation',
          routes: conversation_http
            ? createConversationRoutes(conversation_http)
            : createRecordedConversationRoutes({
                record: context.record,
                writes: this.conversationWrites,
              }),
        },
        ...testAreas,
      ],
      clock,
      signalAuthority: publication,
      conversationSystem,
      writeAdmission: this.write_admission,
      waitingScreensRoot: environments?.waiting_screens_root,
      streamCloseSink: environments?.stream_close_sink,
      executor,
      github: github_access,
      copies: connections?.copies,
      connection_copy_inbox,
      executorRoutes: environments?.executor_routes,
      httpExposure: options.httpExposure,
    });
    application_ready();
    this.app.own(app);
    this.assert_startup_open();
    if (executor) {
      if (!core) throw new Error('Configured executor requires the invocation conversation core.');
      executor.configure(core, app, this.write_admission);
    }
    if (executor && core) {
      const { write_admission } = this;
      const sign_ins = this.agent_sign_ins.value!;
      const connections = this.connections.value!;
      const home = { database, changes, config, clock, app, write_admission };
      const parts = { sign_ins, connections, system: core, registry: executor };
      this.cloud.own(options.createCloudComputers?.({ ...home, ...parts }) ?? undefined);
    }
    core?.start_admission.configure_destinations(
      // Scripted test hosts have no executor. Normal production always needs a present machine.
      (destination) =>
        !this.write_admission.holds_computer(destination) &&
        (executor?.is_present(destination) ?? config.test_mode),
    );
    const routes_ready = begin_startup_phase('HTTP routes');
    await app.ready();
    await this.#readers_ready;
    routes_ready();
    this.assert_startup_open();
    return { app, background };
  }

  start_recovery(
    context: ConversationCompositionContext,
    conversation: ReturnType<ServerServices['create_conversation']>,
    integrity_issues: ReturnType<ReturnType<typeof createAreasRuntime>['prepare']>,
  ): void {
    const { core, uploads } = conversation;
    if (!core) return;
    uploads.recover_and_cleanup();
    context.database.write(remove_unused_stage_designs);
    this.assert_startup_open();
    const clean_proposal_files = () =>
      remove_unnamed_proposal_files(
        () =>
          context.database.read(
            (sql) =>
              new Set([
                ...stored_proposal_files(sql),
                ...sql
                  .all<{ sha256: string }>(
                    'SELECT sha256 FROM ticket_filed_html UNION SELECT sha256 FROM manager_page_html',
                  )
                  .map((row) => row.sha256),
              ]),
          ),
        context.config.db_path,
      );
    this.attachment_cleanup_timer = setInterval(() => {
      if (this.lifetime.isClosing() || this.attachment_cleanup_work !== undefined) return;
      this.attachment_cleanup_work = core.write_admission.lease('save', async (admitted) => {
        if (!admitted) return;
        uploads.recover_and_cleanup();
        await clean_proposal_files();
      });
      void this.attachment_cleanup_work
        .catch((error) => {
          console.error('Attachment upload cleanup failed', error);
        })
        .finally(() => {
          this.attachment_cleanup_work = undefined;
        });
    }, CLEANUP_INTERVAL_SECONDS * 1000);
    this.attachment_cleanup_timer.unref();
    const recovery = Promise.resolve().then(async () => {
      await core.write_admission.lease('send', async (admitted) => {
        if (!admitted) return;
        await notify_chief_of_integrity_faults(
          context.database,
          core,
          context.clock,
          integrity_issues,
        );
        await core.settle_permission_asks_after_restart();
        await core.tell_agents_of_background_tasks_lost_at_restart();
      });
      await run_automatic_recovery(core, context.database);
      resume_recipient_deliveries(core);
    });
    this.recovery = recovery;
    void recovery.then(
      () => {
        if (this.recovery === recovery) this.recovery = undefined;
      },
      (error) => {
        if (!is_shutdown_business_cancellation(error))
          console.error('Conversation startup recovery failed', error);
        if (this.recovery === recovery) this.recovery = undefined;
      },
    );
  }

  async stop_normal_work_release(): Promise<void> {
    const facts = this.stop_facts_rebuild?.();
    this.stop_home_labels?.();
    clearInterval(this.normal_work_timer);
    this.normal_work_timer = undefined;
    await Promise.all([facts, this.normal_work_release]);
  }

  async setup(): Promise<string> {
    const location = read_persisted_server_location(this.config.db_path);
    if (location?.state === 'moved') {
      const app = Fastify({ logger: false, exposeHeadRoutes: false });
      this.app.own(app);
      install_request_lifetime(app, this.lifetime.request_lifetime);
      install_earlier_headers(app);
      install_server_link(app, () => location);
      await remove_copy_after_move(dirname(this.config.db_path));
      return this.listen(app);
    }
    // A server inside a move starts sealed, and only the move reopens it. A server behind an
    // update marker starts sealed by its write gate.
    const move_hold = startup_move_hold(dirname(this.config.db_path));
    if (move_hold !== null) this.write_admission.close('move', 'sealed', move_hold);
    const record_ready = begin_startup_phase('record');
    const { context, integrity_issues } = await this.create_record();
    record_ready();
    const conversation_ready = begin_startup_phase('conversation');
    if (this.options.prepareConversationComposition) {
      await this.options.prepareConversationComposition(
        context,
        this.lifetime.media_lifetime.signal,
      );
      this.assert_startup_open();
    }
    const conversation = this.create_conversation(context);
    conversation_ready();
    const environments_ready = begin_startup_phase('environment composition');
    const environments = await this.create_environments(conversation.testContext);
    environments_ready();
    this.assert_startup_open();
    const { app, background } = await this.create_http(context, conversation, environments);
    this.assert_startup_open();
    await environments?.recover_update_pause?.();
    const startup_frozen = this.write_admission.writes_closed;
    let normal_started = false;
    let normal_starting: Promise<void> | undefined;
    const release_normal_work = (): Promise<void> => {
      if (normal_starting) return normal_starting;
      normal_starting = Promise.resolve().then(async () => {
        if (this.lifetime.isClosing()) return;
        // Before a conversation can set up a new home folder for a Manager.
        context.database.read((sql) => {
          settle_quarantined_manager_files(sql, this.config.db_path);
          remove_folders_of_deleted_managers(sql, this.config.db_path);
        });
        const executor_ready = begin_startup_phase('executor');
        await this.executor.value?.start();
        executor_ready();
        this.assert_startup_open();
        this.areas.cleanConversationOutput();
        this.assert_startup_open();
        const navigation_ready = begin_startup_phase('navigation');
        await this.areas.startNavigationServices();
        navigation_ready();
        this.assert_startup_open();
        this.start_recovery(context, conversation, integrity_issues);
        this.environmentsStarting = Promise.resolve().then(() => {
          if (!this.lifetime.isClosing()) return environments?.start();
        });
        const environments_started = begin_startup_phase('environment services');
        await this.environmentsStarting;
        environments_started();
        this.assert_startup_open();
        if (conversation.core && !this.config.test_mode) {
          const janitor_ready = begin_startup_phase('idle child janitor');
          await conversation.core.start_idle_child_janitor();
          janitor_ready();
          this.assert_startup_open();
        }
        const background_ready = begin_startup_phase('background services');
        await background.start();
        background_ready();
        this.credentials.value?.start_deliveries();
        this.connections.value?.start_checks();
        this.cloud_setup.value?.start();
        this.command_approvals.value?.start();
        this.subagents.value?.start_looking();
        if (this.runs_the_agents()) {
          this.cloud.value?.start();
          this.agent_sign_ins.value?.start_keeping();
          this.calendar.value?.start();
        }
        this.assert_startup_open();
        this.memory.value?.start();
        const memory = this.memory.value?.front;
        const sources = this.memory_sources.value;
        sources?.start(() => memory?.reading() ?? null, memory?.old_macs);
        this.memory.value?.agents_changed.subscribe(() => sources?.agents_changed());
        normal_started = true;
      });
      return normal_starting;
    };
    const previews_ready = begin_startup_phase('previews');
    await this.areas.startPreviewServices();
    previews_ready();
    this.assert_startup_open();
    if (!startup_frozen) await release_normal_work();
    let next_probe = 0;
    this.normal_work_timer = setInterval(() => {
      if (this.lifetime.isClosing() || this.normal_work_release) return;
      // External installer writes have no application change signal. Probe retained
      // ownership again even when the attempt and marker files do not change.
      const now = performance.now();
      // Notice a committed install on the next tick. Keep costly orphan recovery throttled.
      if (this.write_admission.writes_closed && now < next_probe) {
        this.write_admission.refresh();
        if (this.write_admission.writes_closed) return;
      }
      next_probe = now + 2000;
      this.normal_work_release = Promise.resolve()
        .then(async () => {
          // The installer removes its marker at its end, and that reopens the gate.
          this.write_admission.refresh();
          if (this.write_admission.writes_closed) await environments?.recover_update_pause?.();
          if (this.write_admission.writes_closed || this.lifetime.isClosing()) return;
          // Producer startup is one-shot, including a rejected partial start. Orphan
          // recovery remains retryable, but cannot repeatedly await that rejection.
          if (!normal_started && normal_starting === undefined) await release_normal_work();
        })
        .catch((error: unknown) => {
          console.error('Normal work could not resume after the update trial', error);
        })
        .finally(() => {
          this.normal_work_release = undefined;
        });
    }, 250);
    this.normal_work_timer.unref();
    const address = await this.listen(app);
    if (!this.lifetime.isClosing()) {
      this.stop_facts_rebuild = start_facts_rebuild(
        context.database,
        this.write_admission,
        this.config.db_path,
      );
      this.stop_home_labels = start_home_labels(context.database, this.write_admission);
    }
    return address;
  }

  private async listen(app: FastifyInstance): Promise<string> {
    const inherited =
      this.options.listenerFd ??
      (this.options.httpExposure ? undefined : process.env.REGULAR_STAFF_SERVER_LISTENER_FD);
    const listening = begin_startup_phase('HTTP listener');
    let address: string;
    if (inherited !== undefined) {
      const fd = Number(inherited);
      if (!Number.isInteger(fd) || fd < 0) throw new Error('invalid HTTP listener descriptor');
      address = await app.listen({ fd } as FastifyListenOptions & { fd: number });
    } else address = await app.listen({ host: '127.0.0.1', port: this.config.port });
    // An inherited listener can have another port than the settings name.
    const bound = app.server.address();
    this.home_address.resolve(
      bound !== null && typeof bound === 'object' ? `http://127.0.0.1:${bound.port}` : null,
    );
    const link =
      this.options.httpExposure?.executorTransport === false
        ? undefined
        : await open_executor_links(app.server, this.config.db_path);
    this.executor_link = link;
    // The 'HTTP listener' stop closes a published link; a stop that already ran needs this one.
    if (this.lifetime.isClosing()) link?.close();
    listening();
    return address;
  }
}
