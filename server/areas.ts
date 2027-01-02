import { routes as sidebar } from './sidebar/routes.ts';
import { routes as action_buttons } from './action_buttons/routes.ts';
import { routes as schedules } from './schedules/routes.ts';
import { routes as watches } from './watches/routes.ts';
import { WatchRunner } from './watches/runner.ts';
import { routes as packages } from './packages/routes.ts';
import { schedule_clock } from './schedules/clock.ts';
import { observe_move_delivery } from './work_moves/delivery_events.ts';
import { Runtime as SourceRuntime } from './measure_sources/runtime/supervisor.ts';
import { observe_shutdown } from './conversation/shutdown.ts';
import { ShutdownDeadlineExceeded } from './lifecycle/contracts.ts';
import type { StopOptions } from './lifecycle/contracts.ts';
import { SourceScheduleLoop } from './measure_sources/schedule_loop.ts';
import { build_participants as source_participants } from './measure_sources/scheduling.ts';
import { createPreviewRoutes } from './previews/routes.ts';
import { routes as files } from './files/routes.ts';
import { routes as measures } from './measures/routes.ts';
import {
  routes as measureSources,
  admission as source_admission,
} from './measure_sources/routes.ts';
import { routes as datasets } from './datasets/routes.ts';
import { admission as measure_admission } from './measures/routes.ts';
import { configure_measure_resources } from './measures/resource_versions.ts';
import { routes as headlines } from './pages/routes.ts';
import { routes as attention } from './attention/routes.ts';
import { work_activity_routes } from './measure_sources/work_activity_routes.ts';
import { routes as conversationHistory } from './conversation/history/routes.ts';
import { configure_headline_resources } from './pages/resource_versions.ts';
import { configure_page_documents } from './pages/manager_documents.ts';
import { routes as credentials } from './connections/keys/routes.ts';
import { connection_key_requests } from './connections/keys/requests/data.ts';
import { unsettled_restore_of_home } from './connections/restored.ts';
import { connection_cards } from './connections/cards/data.ts';
import { reconcile_running_actions } from './connections/cards/data.ts';
import { pre_dispatch_validate, is_notice_submission } from './needs/data.ts';
import { report_ticket_turns } from './tickets/turn_reports.ts';
import { report_review_turns } from './tickets/review_turns.ts';
import { PromptDispatchDecision } from './conversation/contracts.ts';
import type { OwnedAreaContext } from './core/authority/register.ts';
import { routes as managers } from './managers/routes.ts';
import { routes as cloudComputers } from './cloud/routes.ts';
import { routes as machines } from './machines/routes.ts';
import { routes as devices } from './devices/routes.ts';
import { routes as workMoves } from './work_moves/routes.ts';
import { routes as messageDelivery } from './message_delivery/routes.ts';
import { configure_manager_resources } from './managers/resource_versions.ts';
import { routes as notifications } from './notifications/routes.ts';
import { routes as home_setup } from './home_setup/routes.ts';
import { routes as startingFiles } from './starting_files/routes.ts';
import { routes as agentAccess } from './agent_access/routes.ts';
import { routes as chief_changes } from './chief_changes/routes.ts';
import { routes as dangerous_mode } from './dangerous_mode/routes.ts';
import { initialize_notifications } from './notifications/data.ts';
import { close_orphaned_home_worker_setups } from './tickets/core/worker_setups.ts';
import { record_ticket_integrity } from './tickets/core/integrity.ts';
import type { Clock } from './core/clock.ts';
import type { ConversationViewRuntime } from './conversation/views/routes.ts';
import { conversation_routes } from './tickets/conversation_routes.ts';
import { routes as membership } from './membership/routes.ts';
import { configure_conversation_start } from './runtime/conversation_start.ts';
import { ticket_start_resources } from './tickets/resource_versions.ts';
import { ManagerPackageResources } from './packages/resource_versions.ts';
import { configure_chief_resources } from './worker_settings/resource_versions.ts';
import { may_start_turn } from './tickets/data/index.ts';
import { is_memory_notice_sender_message_id } from './runtime/worker_memory.ts';
import { routes as tickets } from './tickets/routes.ts';
import { field_kind, label_kind, notebook_writer, page_kind } from './notebook/index.ts';
import { routes as notebook } from './notebook/routes.ts';
import { ticket_kind } from './tickets/thing_kind.ts';
import { Things, type Kind, type Writer } from './things/index.ts';
import type { ThingKind } from './shared/thing_address.ts';
import { routes as ticketCode } from './ticket_workspaces/routes.ts';
import { finalize as artifactLinks } from './files/catalog/links.ts';
import type { ConversationEventPayload } from './conversation/events.ts';
import type { Config } from './core/config.ts';
import { add_first_accounts } from './agent_accounts/index.ts';
import { routes as agentAccounts } from './agent_accounts/routes.ts';
import { initialize_worker_settings } from './worker_settings/startup.ts';
import { routes as proposalEditor } from './proposal_editor/routes.ts';
import { routes as workerSettings } from './worker_settings/routes.ts';
import type { Area } from './core/authority/register.ts';
import type { Database, CommitStep } from './core/database/index.ts';
import { routes as projects } from './projects/routes.ts';
import { routes as reviewSkips } from './review_skips/routes.ts';
import { createRoutes as createResourceRoutes } from './resource_versions/routes.ts';
import { providers as resourceProviders } from './resource_versions/registry.ts';
import type { ResourceProvider } from './resource_versions/contracts.ts';
import { createSignalNavigationRuntime } from './navigation/index.ts';
import { createConversationRuntime } from './conversation/record/runtime.ts';
import type { OpenRunTurn, ConversationStoreOptions } from './conversation/record/contracts.ts';
import { deployment_participants } from './conversation/deploy_interruptions/participants.ts';
import type { SignalPublicationCoordinator } from './conversation/publication/coordinator.ts';

/** Each server owns one reconciled record and its publication attachment. */
export function createAreasRuntime(
  additionalResourceProviders: () => readonly ResourceProvider[] = () => [],
) {
  function recordOptions(config: Config, clock: Clock): ConversationStoreOptions {
    return {
      ...deployment_participants(config.db_path),
      event_participant(tx, conversation_id, payloads) {
        observe_move_delivery(tx, conversation_id, payloads, clock.now().getTime());
        return [
          ...connection_key_requests.observe_events(tx, conversation_id, payloads),
          ...connection_cards.observe_events(tx, conversation_id, payloads),
        ];
      },
      startup_participant(tx) {
        const grouped = new Map<string, ConversationEventPayload[]>();
        const restored_at = unsettled_restore_of_home(config.db_path);
        for (const part of [
          connection_key_requests.reconcile_deliveries(tx, restored_at),
          reconcile_running_actions(tx),
          connection_cards.reconcile_deliveries(tx, restored_at),
        ])
          for (const [id, events] of part) grouped.set(id, [...(grouped.get(id) ?? []), ...events]);
        return grouped;
      },
      integer_now: () => clock.nowUnix(),
      all_are_notices: (_sql, _conversation_id, sender_message_ids) =>
        sender_message_ids.every(is_notice_submission),
      may_start_turn,
      is_memory_notice: is_memory_notice_sender_message_id,
      transaction_participant: (tx, transition) => {
        report_ticket_turns(tx, transition, clock.nowUnix());
        report_review_turns(tx, transition, clock.nowUnix());
      },
      pre_dispatch_validate: (tx, sender_message_id, now) =>
        new PromptDispatchDecision({
          sender_message_id,
          is_manager_notice: is_notice_submission(sender_message_id),
          suppression_reason: pre_dispatch_validate(tx, sender_message_id, now),
        }),
    };
  }
  let managerPackages: ResourceProvider;
  let ticketStarts: ResourceProvider;
  const conversation = createConversationRuntime();
  const previews = createPreviewRoutes();
  let publication: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  const boss_chat_settings: Area['routes'][] = [];
  let recordReady = false;
  let attached = false;
  const commitSteps: readonly CommitStep[] = [
    (tx) => publication?.finalize_signal(tx),
    artifactLinks,
    (tx) => {
      if (attached) navigation!.navigationCommitStep(tx);
    },
  ];
  return {
    previews,
    commitSteps,
    getRuntime: conversation.getRuntime,
    cleanConversationOutput: conversation.clean_output,
    async startNavigationServices(): Promise<void> {
      await navigation!.start();
    },
    async startPreviewServices(): Promise<void> {
      await previews.start();
    },
    async startRouteServices(): Promise<void> {
      await navigation!.start();
      await previews.start();
    },
    sealPreviews(): void {
      previews.seal();
    },
    stopPreviews(options: StopOptions, http_actual: Promise<void>): Promise<void> {
      return previews.stop(options, http_actual);
    },
    previewsSettled(): Promise<void> {
      return previews.settled();
    },
    bindRuntimeFacts(facts: ConversationViewRuntime['runtime_facts']): void {
      conversation.bind_runtime_facts(facts);
    },
    prepare(database: Database, clock: Clock) {
      return database.write((tx) => record_ticket_integrity(tx, clock.nowUnix()));
    },
    initialize(
      database: Database,
      config: Config,
      clock: Clock,
      open_runs: ReadonlyMap<string, OpenRunTurn> = new Map(),
    ): void {
      database.write((tx) => initialize_notifications(tx, clock.nowUnix()));
      database.write((tx) => add_first_accounts(tx, clock.nowUnix()));
      // A Home setup ran inside the previous server process, which is gone.
      database.write((tx) => close_orphaned_home_worker_setups(tx, clock.nowUnix()));
      initialize_worker_settings(database, config);
      configure_conversation_start(database, config);
      ticketStarts = ticket_start_resources(database);
      configure_chief_resources(config);
      managerPackages = new ManagerPackageResources(config);
      configure_manager_resources(clock);
      configure_measure_resources(clock);
      configure_headline_resources(clock);
      configure_page_documents();
      // The record owns the sole store, tail, reconciliation, and epoch rotation.
      conversation.initialize(database, config, recordOptions(config, clock), open_runs);
      recordReady = true;
    },
    bindPublication(source: SignalPublicationCoordinator): void {
      publication = source;
      navigation = createSignalNavigationRuntime(source);
    },
    bind_boss_chat_settings(routes: Area['routes']): void {
      boss_chat_settings.push(routes);
    },
    attachNavigation(): void {
      navigation!.attach();
      attached = true;
    },
    get areas(): readonly Area[] {
      return [
        { prefix: '', routes: previews.routes },
        { prefix: '/api', routes: measures, admission: measure_admission },
        { prefix: '/api', routes: measureSources, admission: source_admission },
        { prefix: '/api', routes: datasets, admission: measure_admission },
        { prefix: '/api', routes: headlines },
        { prefix: '/api', routes: attention },
        { prefix: '/api', routes: work_activity_routes },
        { prefix: '/api', routes: conversationHistory },
        { prefix: '', routes: files },
        { prefix: '', routes: sidebar },
        { prefix: '/api', routes: credentials },
        { prefix: '/api', routes: managers },
        { prefix: '/api', routes: action_buttons },
        { prefix: '/api', routes: schedules },
        { prefix: '/api', routes: watches },
        { prefix: '/api', routes: packages },
        { prefix: '/api', routes: machines },
        { prefix: '/api', routes: cloudComputers },
        { prefix: '/api', routes: devices },
        { prefix: '/api', routes: agentAccounts },
        { prefix: '/api', routes: workMoves },
        { prefix: '/api', routes: messageDelivery },
        { prefix: '/api', routes: notifications },
        { prefix: '/api', routes: agentAccess },
        { prefix: '/api', routes: startingFiles },
        { prefix: '/api', routes: chief_changes },
        { prefix: '/api', routes: dangerous_mode },
        ...boss_chat_settings.map((routes) => ({ prefix: '/api', routes })),
        { prefix: '/api', routes: home_setup },
        { prefix: '/api', routes: tickets },
        { prefix: '/api', routes: ticketCode },
        { prefix: '/api', routes: conversation_routes },
        { prefix: '/api', routes: membership },
        { prefix: '/api', routes: notebook },
        { prefix: '/api', routes: projects },
        { prefix: '/api', routes: reviewSkips },
        { prefix: '/api', routes: workerSettings },
        { prefix: '/api', routes: proposalEditor },
        {
          prefix: '/api',
          routes: createResourceRoutes([
            ...resourceProviders,
            ticketStarts,
            managerPackages,
            ...additionalResourceProviders(),
          ]),
        },
        { prefix: '/api/navigation/view', routes: navigation!.routes },
        { prefix: '/api/conversation', routes: conversation.routes },
      ];
    },
    closeSubscriptions(): void {
      if (recordReady) conversation.getRuntime().live_tail.close_subscriptions();
    },
    sealRecord(): void {
      conversation.seal();
    },
    async closeRecord(): Promise<void> {
      await conversation.close();
      recordReady = false;
    },
    detachNavigation(): void {
      navigation?.close();
      attached = false;
    },
  };
}

/** The lifecycle composer opts into production loops at this composition point. */
export interface AreaLoopOptions {
  measureSources?: boolean;
}
/**
 * Each part hands in its kinds and writers here, also a kind without an address, such as a label.
 * The calendar hands in `event`.
 */
const thing_kinds: Record<Exclude<ThingKind, 'event'>, Kind> & Record<string, Kind> = {
  ticket: ticket_kind,
  page: page_kind,
  label: label_kind,
  field: field_kind,
};
const thing_writers = (clock: Clock): Record<string, Writer> => ({
  notebook: notebook_writer(clock),
});
export const create_things = (database: Database, clock: Clock): Things =>
  new Things(database, clock, { kinds: thing_kinds, writers: thing_writers(clock) });

export function composeAreaLoops(context: OwnedAreaContext, options: AreaLoopOptions = {}) {
  let sources: SourceScheduleLoop | undefined;
  let closing: Promise<void> | undefined;
  let actual_stop: Promise<void> | undefined;
  if (options.measureSources && context.config.automatic_tickets_created_after === undefined) {
    context.assert_database_owned();
    sources = new SourceScheduleLoop({
      database: context.database,
      clock: context.clock,
      participants: [
        ...source_participants(context, new SourceRuntime(context.home_address)),
        schedule_clock,
        new WatchRunner(context),
        ...(context.check_waits ? [context.check_waits] : []),
      ],
      assert_database_owned: context.assert_database_owned,
      write_admission: context.conversationSystem?.write_admission,
    });
  }
  return {
    start(): void {
      sources?.start(context.config.tick_seconds);
    },
    stop(options: StopOptions): Promise<void> {
      if (closing) return closing;
      const stop = options;
      const drains: Promise<unknown>[] = [];
      actual_stop = Promise.resolve().then(async () => {
        for (const actual of [() => sources?.settled()]) {
          try {
            drains.push(Promise.resolve(actual()));
          } catch (error) {
            drains.push(Promise.reject(error));
          }
        }
        const results = await Promise.allSettled(drains);
        const failures = results.filter((result) => result.status === 'rejected');
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            'Area loop shutdown failed',
          );
      });
      closing = observe_shutdown(
        actual_stop,
        stop,
        'Shutdown deadline expired; ownership retained: area loops',
        ['area loops'],
      );
      for (const close of [() => sources?.stop(stop)]) {
        try {
          drains.push(
            Promise.resolve(close()).catch((error: unknown) => {
              if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
            }),
          );
        } catch (error) {
          drains.push(Promise.reject(error));
        }
      }
      return closing;
    },
    settled: () => actual_stop ?? Promise.all([sources?.settled()]).then(() => {}),
  };
}
