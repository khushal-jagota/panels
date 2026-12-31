import './core/take_settings.ts';
import { dirname } from 'node:path';
import { UsageEngine } from './conversation/usage/UsageEngine.ts';
import { run_backend_request } from './executor/backend_controls.ts';
import type { BackendRequest } from './executor/wire.generated.ts';
import { access_of_agent, acts_without_a_yes_now } from './subagents/access.ts';
import { read_dangerous_mode } from './dangerous_mode/data.ts';
import { HOME_MACHINE_ID } from './execution_identity.ts';
import { sourceTestArea } from './measure_sources/testing/routes.ts';
import { notificationTestArea } from './notifications/testing.ts';
import { moverTestArea } from './needs/testing.ts';
import type { Area } from './core/authority/register.ts';
import { startServer } from './core/start.ts';
import { CLIENT_COMPATIBILITY } from './client_versions/policy.ts';
import { remember_ticket_choice, replace_saved_model } from './runtime/conversation_start.ts';
import { SqliteProcessConversationSystem } from './conversation/system.ts';
import { WAITS } from './stalls/registry.ts';
import { ConversationMessageFiles } from './conversation/record/message_files.ts';
import { ScriptedBackendRegistry } from './conversation/testing/scripted_registry.ts';
import { scriptedConversationControls } from './conversation/testing/scripted_controls.ts';
import { browserConversationControls } from './conversation/testing/browser_controls.ts';
import { ScriptedTicketChoiceFault } from './conversation/testing/scripted_ticket_choice.ts';
import { create_test_environment_runtime } from './environments/testing/composition.ts';
import { create_backend_runtime } from './conversation/snapshot/composition.ts';
import { TicketModelSnapshots } from './conversation/snapshot/testing/ticket_models.ts';
import { BackendStateStore } from './conversation/backend_state.ts';
import { seed_machine_lease } from './machines/fixture.ts';
import {
  canonical_ticket_execution_refusal,
  conversation_execution_refusal,
} from './tickets/execution_admission.ts';

if (!(await import('./core/config.ts')).testModeFromEnvironment())
  throw new Error('The comparison host requires test mode');

// A later home asks for a newer desktop app.
const asked_bridge = Number(process.env.REGULAR_STAFF_TEST_DESKTOP_BRIDGE);
if (asked_bridge) CLIENT_COMPATIBILITY.desktop_shell.minimum_bridge_version = asked_bridge;

const registry = new ScriptedBackendRegistry();
const ticket_choice_fault = new ScriptedTicketChoiceFault();

await startServer({
  slack_address: process.env.REGULAR_STAFF_TEST_SLACK_ADDRESS,
  telegram_address: process.env.REGULAR_STAFF_TEST_TELEGRAM_ADDRESS,
  // The home's machine code reads its recorded usage. Here one reader without transcripts does it.
  createUsageControls({ config, clock }) {
    const usage = new UsageEngine(dirname(config.db_path), [], {
      ratesFetcher: () => null,
      now: () => clock.now().getTime(),
    });
    const home = {
      available: true,
      request: (request: BackendRequest) =>
        run_backend_request(request, undefined, { recorded_usage: usage }),
    };
    return (machine_id) => (machine_id === HOME_MACHINE_ID ? home : null);
  },
  createEnvironments: create_test_environment_runtime,
  createBackendServices(context) {
    const runtime = create_backend_runtime({
      database: context.database,
      config: context.config,
      now: () => context.clock.now(),
    });
    const snapshots = new TicketModelSnapshots();
    snapshots.model = 'sample-primary';
    snapshots.models = ['sample-primary'];
    const backend_models = process.env.REGULAR_STAFF_TEST_BACKEND_MODELS;
    if (backend_models) snapshots.backend_models = JSON.parse(backend_models);
    runtime.backend_snapshots = snapshots;
    return runtime;
  },
  createConversationCore: (context) => {
    const { config, database, record, clock, changes } = context;
    const core = new SqliteProcessConversationSystem({
      store: record.store,
      readers: record.readers,
      write_admission: context.write_admission,
      execution_refusal: (id) =>
        database.read((sql) =>
          conversation_execution_refusal(sql, id, canonical_ticket_execution_refusal),
        ),
      wait_registry: WAITS,
      backend_registry: registry.registry,
      message_files: new ConversationMessageFiles(config.db_path),
      unix_time_now: () => clock.nowUnix(),
      require_runtime_ownership: context.require_runtime_ownership,
      require_signal_current: () => context.publication.current_read(),
      save_attempt: context.publication.save_attempt,
      on_shutdown: context.revoke_signal,
      publish_event: (event) => record.live_tail.publish_event(event),
      publish_frame: (id, frame) => record.live_tail.publish_frame(id, frame),
      access_at_start: (program, conversation_id) =>
        database.read((sql) => access_of_agent(sql, program, conversation_id)),
      acts_without_a_yes: (program, conversation_id) =>
        database.read((sql) => acts_without_a_yes_now(sql, program, conversation_id)),
      dangerous_mode: () => database.read(read_dangerous_mode).enabled,
      publish_status_changed: (id) => record.live_tail.publish_status_changed(id),
      emit_change: () => changes.emit(),
      on_held_model_change: ticket_choice_fault.wrap((conversation_id, model, reasoning_effort) =>
        remember_ticket_choice(
          database,
          conversation_id,
          { model, reasoning_effort },
          clock.nowUnix(),
        ),
      ),
      on_model_replaced: (conversation_id, previous_model, selection) =>
        replace_saved_model(database, conversation_id, previous_model, selection, clock.nowUnix()),
      delivery_model_refusal: (...args) =>
        new BackendStateStore(database).delivery_model_refusal(...args),
    });
    return registry.attach_core(core);
  },
  testAreas: (context): readonly Area[] => [
    sourceTestArea({ ...context, assert_database_owned: context.require_runtime_ownership }),
    notificationTestArea,
    moverTestArea(
      { ...context, assert_database_owned: context.require_runtime_ownership },
      context.shutdown_options,
    ),
    ...scriptedConversationControls(context, registry, ticket_choice_fault),
    ...browserConversationControls(context, registry),
  ],
  beforePublication(database) {
    // Scripted agents stand in for the home's machine code. Readiness requires its lease.
    database.write((tx) => seed_machine_lease(tx, HOME_MACHINE_ID), { changeSignal: 'silent' });
  },
});
