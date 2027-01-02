import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createDatabaseFromSeed } from '../../../core/database/index.ts';
import type { ApplicationSchemaSeed } from '../../../core/database/contracts.ts';
import { startServer } from '../../../core/start.ts';
import type { ConversationCompositionContext, ServerOptions } from '../../../core/start.ts';
import { OWNER } from '../../../core/contracts.ts';
import { bootstrap_application } from '../../../environments/bootstrap.ts';
import { seed_shipped_worker_types } from '../../../worker_types/shipped.ts';
import { create_test_environment_runtime } from '../../../environments/testing/composition.ts';
import { HomeExecutorRegistry } from '../../registry.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../../execution_identity.ts';
import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';
import { replace_credential } from '../../../machines/executor_credentials.ts';
import { seed_original_mac_rows } from '../../../machines/testing/original_mac.ts';
import { compose_production_backends } from '../../../lifecycle/production_bindings.ts';
import {
  for_every_built_in_backend,
  registry_of_factories,
  unread_driver_host,
} from '../../../drivers/testing/registry.ts';
import { create_production_conversation_core } from '../../../lifecycle/production.ts';
import { create_backend_runtime } from '../../../conversation/snapshot/composition.ts';
import type { SqliteProcessConversationSystem } from '../../../conversation/system.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  WorkspacePathPolicy,
  PromptDeliveryStarted,
} from '../../../conversation/contracts.ts';
import { MessageText, text_message_content } from '../../../conversation/message_content.ts';
import type { MessageContent } from '../../../conversation/message_content.ts';
import { apply } from '../../../tickets/core/apply.ts';

async function wait_until<T>(
  read: () => T | Promise<T>,
  accepted: (value: T) => boolean,
): Promise<T> {
  const signal = AbortSignal.timeout(90_000);
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (accepted(value)) return value;
    await pause(50, undefined, { signal });
  }
}

export const NATIVE_CODEX_MODEL = 'sample-primary';

export async function start_native_server(
  reopen_credential?: string,
  options: {
    expected_protocol?: number;
    create_environments?: typeof create_test_environment_runtime;
    platform?: 'linux' | 'darwin';
    test_areas?: ServerOptions['testAreas'];
  } = {},
) {
  const path = process.env.REGULAR_STAFF_DB_PATH;
  assert.ok(path, 'A private home database path is required');
  assert.equal(process.env.REGULAR_STAFF_TEST_MODE, '1');
  const seed = JSON.parse(
    readFileSync(
      new URL('../../../core/database/application_schema.json', import.meta.url),
      'utf8',
    ),
  ) as ApplicationSchemaSeed;
  let credential = reopen_credential;
  if (credential === undefined) {
    const initial = createDatabaseFromSeed(path, seed, (tx) => {
      bootstrap_application(tx, Math.floor(Date.now() / 1000));
      seed_shipped_worker_types(tx);
      seed_original_mac_rows(tx);
    });
    credential = initial.write((tx) => replace_credential(tx, ORIGINAL_MAC_MACHINE_ID)).credential;
    initial.close();
  }
  let context!: ConversationCompositionContext;
  let core!: SqliteProcessConversationSystem;
  let registry!: HomeExecutorRegistry;
  let bound!: ReturnType<typeof compose_production_backends>;
  const server = await startServer({
    createExecutor(current) {
      registry = new HomeExecutorRegistry(current.database, current.clock, {
        db_path: path,
        changes: current.changes,
        media_signal: current.media_signal,
        application_revision: current.config.app_sha ?? 'unknown',
        program_wait: current.program_wait,
      });
      return registry;
    },
    readOpenRuns: (current) => current.executor!.open_runs(),
    createConversationCore(current) {
      context = current;
      const local = () => {
        throw new Error('Native Mac rehearsal selected a local provider');
      };
      bound = compose_production_backends(
        current,
        {
          registry: registry_of_factories(for_every_built_in_backend(() => local)),
        },
        {
          drivers: [],
          http: () =>
            create_backend_runtime({
              database: current.database,
              config: current.config,
              now: () => current.clock.now(),
              one_shot_children: current.one_shot_children,
            }),
          stall_sources: () => [],
        },
      );
      core = create_production_conversation_core(current, bound);
      return core;
    },
    createBackendServices: () => bound.http,
    createEnvironments: options.create_environments ?? create_test_environment_runtime,
    testAreas: options.test_areas,
  });
  const endpoint = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  assert.ok(endpoint);
  if (options.platform)
    context.database.write((tx) => {
      tx.run('UPDATE machine_executor_credentials SET platform=? WHERE machine_id=?', [
        options.platform!,
        ORIGINAL_MAC_MACHINE_ID,
      ]);
    });
  return {
    address: server.address,
    context,
    core,
    registry,
    endpoint,
    credential,
    machines_named(name: string) {
      return context.database
        .read((sql) =>
          sql.all<{ machine_id: string }>('SELECT machine_id FROM machines WHERE name=?', [name]),
        )
        .map((row) => row.machine_id);
    },
    diagnostics() {
      return {
        health: endpoint.health_payload(),
        conversations: [...core.conversations].map(([id, state]) => ({
          id,
          phase: state.phase,
          running_turn: state.running_turn?.token ?? null,
          child_present: state.child !== null,
          retained_child: state.retained_child_reference,
          events: context.record.store.read_events_after(id, 0),
        })),
        durable: context.database.read((sql) =>
          Object.fromEntries(
            [
              'executor_commands',
              'executor_child_assignments',
              'machine_inbox_positions',
              'conversation_lifecycle_facts',
            ].map((table) => [table, sql.all(`SELECT * FROM ${table} LIMIT 100`)]),
          ),
        ),
      };
    },
    async wait_for_presence() {
      await wait_until(() => endpoint.presence.is_present(), Boolean);
      const identity = context.database.read((sql) =>
        sql.get<{ identity_json: string }>(
          'SELECT identity_json FROM machine_presence WHERE machine_id=?',
          [ORIGINAL_MAC_MACHINE_ID],
        ),
      );
      assert.ok(identity);
      assert.equal(
        JSON.parse(identity.identity_json).protocol_version,
        options.expected_protocol ?? PROTOCOL_VERSION,
      );
      return endpoint.health_payload();
    },
    async create_turn(
      backend: string,
      content: MessageContent = text_message_content('[CASE:plain]'),
      machine_id = ORIGINAL_MAC_MACHINE_ID,
      model = backend === 'claude' ? 'sample-small' : NATIVE_CODEX_MODEL,
    ) {
      const conversation_id = 'native_' + backend + '_' + randomUUID().replaceAll('-', '');
      const ticket = context.database.write((tx) =>
        apply(tx, 'create', {
          title: 'Native ' + backend + ' rehearsal',
          principal: OWNER,
          now: context.clock.nowUnix(),
          title_max_chars: 200,
          worker_type: 'coding',
          machine_id,
          employee_backend: backend,
          employee_launch_model: model,
          employee_launch_reasoning_effort: null,
          model_source_is_historical: true,
        }),
      );
      await core.start_conversation(
        new ConversationStartRequest({
          account_id: parse_backend_instance_id(backend),
          conversation_id,
          backend_key: parse_backend_instance_id(backend),
          model,
          reasoning_effort: null,
          role_materials: new ConversationRoleMaterials({
            role_text: 'Run only the scripted native rehearsal.',
            identity_environment_variables: [
              ['PLAN_ACTOR', 'worker'],
              ['PLAN_TICKET_ID', ticket.id],
            ],
          }),
          workspace_folder: '/native-rehearsal/' + ticket.id,
          workspace_path_policy: WorkspacePathPolicy.executor_default,
          access: 'full',
        }),
      );
      context.database.write((tx) =>
        apply(tx, 'conversation_started', ticket.id, {
          conversation_id,
          backend,
          model,
          reasoning_effort: null,
          now: context.clock.nowUnix(),
        }),
      );
      const fate = await core.send(conversation_id, content, { sender_label: 'owner' });
      assert.ok(
        fate instanceof PromptDeliveryStarted,
        `Native ${backend} prompt did not start: ${JSON.stringify(fate)}`,
      );
      return { conversation_id, ticket_id: ticket.id, fate };
    },
    async turn_result(conversation_id: string) {
      let events;
      try {
        events = await wait_until(
          () => context.record.store.read_events_after(conversation_id, 0),
          (values) => values.some((event) => event.payload.kind === 'turn_ended'),
        );
      } catch (error) {
        const evidence = process.env.MAC_REHEARSAL_EVIDENCE;
        if (evidence)
          await writeFile(
            join(evidence, 'server-turn-timeout.json'),
            JSON.stringify(this.diagnostics(), null, 2),
          );
        throw error;
      }
      const answers = events.filter((event) => event.payload.kind === 'agent_message');
      assert.ok(answers.length > 0);
      assert.ok(
        answers.some(
          (event) =>
            event.payload.kind === 'agent_message' &&
            event.payload.content.some(
              (piece) =>
                piece instanceof MessageText &&
                ['plain live text', 'plain ☃ output', 'plain answer'].includes(piece.text),
            ),
        ),
      );
      assert.ok(
        events.some(
          (event) => event.payload.kind === 'turn_ended' && event.payload.ending === 'completed',
        ),
      );
      return events;
    },
    async active_stop(conversation_id: string, claude_trace: string) {
      const fate = await core.send(conversation_id, text_message_content('[CASE:interrupt-base]'), {
        sender_label: 'owner',
      });
      assert.ok(
        fate instanceof PromptDeliveryStarted,
        `Active Stop prompt did not start: ${JSON.stringify(fate)}`,
      );
      await wait_until(
        async () =>
          (await readFile(claude_trace, 'utf8'))
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
        (rows) => rows.some((row) => row.kind === 'prompt' && row.scenario === 'interrupt-base'),
      );
      assert.equal(await core.is_running(conversation_id), true);
      await this.stop_turn(conversation_id);
      assert.ok(
        ![...endpoint.runs.children.values()].some(
          (child) => child.reference.conversation_id === conversation_id,
        ),
      );
    },
    async stop_turn(conversation_id: string) {
      await core.interrupt(conversation_id);
      await wait_until(
        () => core.is_running(conversation_id),
        (running) => !running,
      );
      await core.kill(conversation_id);
    },
    async stop() {
      await server.close({ deadline: performance.now() / 1000 + 30 });
      await server.shutdown_settled;
    },
  };
}
