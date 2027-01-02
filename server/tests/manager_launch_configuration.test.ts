import { seed_card } from '../conversation/account_readings/fixture.ts';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { add_account } from '../agent_accounts/index.ts';
import { mark } from '../agent_sign_ins/data.ts';
import {
  resolve_chief_launch_defaults,
  write_chief_launch_defaults,
} from '../worker_settings/service.ts';
import { routes } from '../managers/routes.ts';
import { create_manager, read_unwritten_frame } from '../managers/data.ts';
import { manager_agent_key } from '../managers/supervisors.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { create, fixture, fixture_path, now, worker } from './ticket_fixture.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

function setup() {
  const database = fixture();
  const path = fixture_path(database);
  configure_conversation_start(database, { db_path: path, workspace_root: '/synthetic' });
  database.write((tx) => {
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-primary','medium')",
    );
    seed_card(tx, HOME_MACHINE_ID, 'codex', {
      models_complete: true,
      available_models: [{ model_id: 'sample-primary' }, { model_id: 'sample-secondary' }],
    });
  });
  const conversationSystem = new InMemoryConversationSystem();
  const app = Fastify();
  installCompatibility(app);
  registerArea(
    app,
    { prefix: '/api', routes },
    {
      database,
      config: loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1', REGULAR_STAFF_DB_PATH: path }),
      clock,
      conversationSystem,
    },
  );
  return { app, database, conversationSystem };
}

test('Manager creation stores explicit launch choices and starts on them, or keeps defaults', async () => {
  const { app, database, conversationSystem } = setup();
  try {
    const explicit = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Explicit model',
        project_id: 'project_vylo',
        frame: 'Start with the selected model.',
        employee_backend: 'codex',
        employee_launch_model: 'sample-secondary',
        employee_launch_reasoning_effort: 'high',
      },
    });
    expect(explicit.statusCode, explicit.body).toBe(200);
    const explicit_id = explicit.json().id as string;
    const explicit_state = database.read((sql) => ({
      manager: sql.get(
        'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
        [explicit_id],
      ),
      conversation_id: sql.get<{ conversation_id: string }>(
        'SELECT conversation_id FROM agents WHERE agent_key=?',
        [manager_agent_key(explicit_id)],
      )?.conversation_id,
    }));
    expect(explicit_state.manager).toEqual({
      manager_backend: 'codex',
      manager_model: 'sample-secondary',
      manager_reasoning_effort: 'high',
      launch_configuration_is_explicit: 1,
    });
    expect(explicit_state.conversation_id).toBeTruthy();
    expect(database.read((sql) => read_unwritten_frame(sql, explicit_id))).toBe(
      'Start with the selected model.',
    );
    expect(explicit.json()).not.toHaveProperty('goal');
    expect(conversationSystem.backend_model(explicit_state.conversation_id!)).toBe(
      'sample-secondary',
    );
    expect(conversationSystem.backend_reasoning_effort(explicit_state.conversation_id!)).toBe(
      'high',
    );

    const defaults = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Default model',
        project_id: 'project_vylo',
        frame: 'Start with the defaults.',
      },
    });
    expect(defaults.statusCode, defaults.body).toBe(200);
    const default_id = defaults.json().id as string;
    const default_state = database.read((sql) => ({
      manager: sql.get(
        'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
        [default_id],
      ),
      conversation_id: sql.get<{ conversation_id: string }>(
        'SELECT conversation_id FROM agents WHERE agent_key=?',
        [manager_agent_key(default_id)],
      )?.conversation_id,
    }));
    expect(default_state.manager).toEqual({
      manager_backend: 'codex',
      manager_model: 'sample-primary',
      manager_reasoning_effort: 'medium',
      launch_configuration_is_explicit: 0,
    });
    expect(default_state.conversation_id).toBeTruthy();
    expect(conversationSystem.backend_model(default_state.conversation_id!)).toBe('sample-primary');
    expect(conversationSystem.backend_reasoning_effort(default_state.conversation_id!)).toBe(
      'medium',
    );

    database.write((tx) =>
      tx.run("INSERT INTO backend_model_enablement VALUES('codex','switched-off',0)"),
    );
    const before_invalid = database.read(
      (sql) => sql.get<{ count: number }>('SELECT COUNT(*) AS count FROM managers')!.count,
    );
    const invalid = [
      { employee_launch_model: 'sample-secondary' },
      { employee_backend: 'codex' },
      { employee_launch_reasoning_effort: 'high' },
      {
        employee_backend: 'codex',
        employee_launch_model: 'switched-off',
        employee_launch_reasoning_effort: 'high',
      },
    ];
    for (const [index, choice] of invalid.entries()) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/managers',
        payload: { title: `Rejected ${index}`, project_id: 'project_vylo', ...choice },
      });
      expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
      expect(
        database.read(
          (sql) => sql.get<{ count: number }>('SELECT COUNT(*) AS count FROM managers')!.count,
        ),
      ).toBe(before_invalid);
    }
  } finally {
    await app.close();
  }
});

test('Manager configuration updates choices, pins existing backends, and applies access checks', async () => {
  const { app, database } = setup();
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Configured Manager',
        project_id: 'project_vylo',
        frame: 'Start a conversation.',
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    const target_id = created.json().id as string;
    const legacy_id = 'si_configured';
    database.write((tx) =>
      tx.run('INSERT INTO manager_id_replacements VALUES (?,?)', [legacy_id, target_id]),
    );
    const update = await app.inject({
      method: 'PUT',
      url: `/api/managers/${legacy_id}/launch-defaults`,
      payload: {
        employee_backend: 'codex',
        employee_launch_model: 'sample-secondary',
        employee_launch_reasoning_effort: 'high',
      },
    });
    expect(update.statusCode, update.body).toBe(200);
    expect(
      database.read((sql) =>
        sql.get(
          'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
          [target_id],
        ),
      ),
    ).toEqual({
      manager_backend: 'codex',
      manager_model: 'sample-secondary',
      manager_reasoning_effort: 'high',
      launch_configuration_is_explicit: 1,
    });

    // An app that does not know accounts sends none, and must not take a chosen one away.
    const work = database.write((tx) => add_account(tx, { program: 'codex', name: 'Work', now }));
    const choice = { employee_backend: 'codex', employee_launch_reasoning_effort: 'high' };
    const save = async (model: string, account: { employee_account_id?: string | null }) => {
      const saved = await app.inject({
        method: 'PUT',
        url: `/api/managers/${target_id}/launch-defaults`,
        payload: { ...choice, employee_launch_model: model, ...account },
      });
      const kept = database.read((sql) =>
        sql.get('SELECT manager_model,manager_account_id FROM managers WHERE id=?', [target_id]),
      );
      return { status: saved.statusCode, kept };
    };
    const saved = (manager_model: string, manager_account_id: string | null) => ({
      status: 200,
      kept: { manager_model, manager_account_id },
    });
    const named = { employee_account_id: work.account_id };
    expect(await save('sample-primary', named)).toEqual(saved('sample-primary', work.account_id));
    expect(await save('sample-secondary', {})).toEqual(saved('sample-secondary', work.account_id));
    expect((await save('sample-primary', { employee_account_id: 'acc_none' })).status).toBe(400);
    expect(await save('sample-primary', { employee_account_id: null })).toEqual(
      saved('sample-primary', work.account_id),
    );
    const first_account = { employee_account_id: 'codex' };
    expect(await save('sample-secondary', first_account)).toEqual(
      saved('sample-secondary', 'codex'),
    );

    // A machine change cannot silently change the saved account.
    await save('sample-primary', named);
    const chief = { ...choice, employee_launch_model: 'sample-primary' };
    database.write((tx) => {
      write_chief_launch_defaults(tx, { ...chief, ...named });
      mark(tx, HOME_MACHINE_ID);
    });
    expect(await save('sample-secondary', {})).toEqual(saved('sample-secondary', work.account_id));
    await save('sample-secondary', first_account);
    expect((await save('sample-primary', named)).status).toBe(400);
    const boss = (account: { employee_account_id?: string }) =>
      database.read((sql) => resolve_chief_launch_defaults(sql, { ...chief, ...account }));
    expect(boss({})).toMatchObject(named);
    database.write((tx) => write_chief_launch_defaults(tx, boss(first_account)));
    expect(() => boss(named)).toThrow('A cloud computer cannot use the account "Work".');

    const backend_change = await app.inject({
      method: 'PUT',
      url: `/api/managers/${target_id}/launch-defaults`,
      payload: {
        employee_backend: 'claude',
        employee_launch_model: 'other-provider-choice',
        employee_launch_reasoning_effort: null,
      },
    });
    expect(backend_change.statusCode).toBeGreaterThanOrEqual(400);
    expect(backend_change.json().error.message).toContain(
      'An existing Manager conversation cannot change backend',
    );
    expect(
      database.read(
        (sql) =>
          sql.get<{ manager_backend: string }>('SELECT manager_backend FROM managers WHERE id=?', [
            target_id,
          ])?.manager_backend,
      ),
    ).toBe('codex');

    const actor = database.write((tx) =>
      create_manager(tx, { title: 'Other Manager', project_id: 'project_vylo', clock }),
    );
    const actor_conversation = 'manager-actor-conversation';
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES (?,'codex','sample-primary','/synthetic','full',?)",
        [actor_conversation, now],
      );
      tx.run('UPDATE agents SET conversation_id=? WHERE agent_key=?', [
        actor_conversation,
        manager_agent_key(actor.id),
      ]);
    });
    const actor_headers = launch_headers(database, actor_conversation);
    const ticket = create(database, {
      title: 'Worker actor',
      employee_launch_model: 'sample-primary',
    });
    const worker_conversation = 'worker-actor-conversation';
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES (?,'codex','sample-primary','/synthetic','full',?)",
        [worker_conversation, now],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [worker_conversation, ticket.id]);
    });
    const worker_headers = launch_headers(database, worker_conversation);
    for (const headers of [actor_headers, worker_headers]) {
      const denied = await app.inject({
        method: 'PUT',
        url: `/api/managers/${legacy_id}/launch-defaults`,
        headers,
        payload: {
          employee_backend: 'codex',
          employee_launch_model: 'sample-primary',
          employee_launch_reasoning_effort: 'medium',
        },
      });
      expect(denied.statusCode).toBeGreaterThanOrEqual(400);
      expect(denied.json().error).toMatchObject({
        code: 'agent_forbidden',
        detail: { target_kind: 'manager', target_id },
      });
    }
  } finally {
    await app.close();
  }
});
