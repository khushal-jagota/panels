import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { ScriptedChild } from '../conversation/testing/scripted_child.ts';
import { Deferred } from '../core/deferred.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { create_manager, read_launch_defaults } from '../managers/data.ts';
import { send_message } from '../message_delivery/service.ts';
import { record_added_package } from '../packages/data.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { read_chief_settings } from '../worker_settings/service.ts';
import { begin_home_setup, finish_home_setup, read_home_setup, read_note } from './data.ts';
import { FirstTaskSender } from './first_task.ts';
import { choose_agent } from './service.ts';

// Risk: the first task of a person is lost, goes twice, goes after a Stop, or goes to an agent that
// the person did not choose.
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function home(options: Parameters<typeof setup>[0] = {}) {
  const core = setup(options);
  const root = mkdtempSync(join(tmpdir(), 'panels-first-task-'));
  roots.push(root);
  const db_path = join(root, 'planning.db');
  configure_conversation_start(core.database, {
    db_path: core.database_path,
    workspace_root: dirname(core.database_path),
  });
  begin_home_setup(db_path);
  core.database.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','',NULL)",
    ),
  );
  const clock = { nowUnix: () => 100 };
  const services = {
    database: core.database,
    clock,
    config: { db_path },
    conversationSystem: core.core,
  } as unknown as AreaServices;
  const card = (key: string, ready: boolean) =>
    core.database.write((tx) =>
      tx.run(
        'INSERT OR REPLACE INTO machine_backend_snapshots(machine_id,backend_key,snapshot_json) VALUES(?,?,?)',
        [
          HOME_MACHINE_ID,
          key,
          JSON.stringify({
            backend_key: key,
            installed: ready,
            identity: { status: 'authenticated', detail: null },
            available_models: ready ? [{ model_id: key + '-m', resolved_model_id: null }] : [],
            default_model_id: ready ? key + '-m' : null,
          }),
        ],
      ),
    );
  const sent = () =>
    core.database
      .read((sql) =>
        sql.all<{ message_id: string; state: string }>(
          "SELECT message_id,state FROM messages WHERE recipient_kind='chief' ORDER BY message_order",
        ),
      )
      .map(({ message_id, state }) => [message_id.replace(/_[0-9a-f-]+$/, ''), state]);
  return { ...core, services, db_path, card, sent };
}

test('a start that failed goes again once', async () => {
  const h = home();
  const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
  h.card('codex', true);
  finish_home_setup(h.db_path, 'the task');
  void h.child.then((child) => {
    child.start = async () => {
      throw new Error('the agent broke');
    };
  });
  const sender = new FirstTaskSender(h.services);
  sender.begin();
  await vi.waitFor(() => expect(failure).toHaveBeenCalled());
  expect(h.sent()).toEqual([['first_task', 'refused']]);
  await vi.waitFor(() => {
    sender.begin();
    expect(read_note(h.db_path)).toBeNull();
  });
  sender.begin();
  expect(h.sent()).toEqual([
    ['first_task', 'refused'],
    ['first_task', 'delivered'],
  ]);
});

test('the third failed start is the last, and its message stays', async () => {
  const h = home();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(ScriptedChild.prototype, 'start').mockRejectedValue(new Error('the agent broke'));
  h.card('codex', true);
  finish_home_setup(h.db_path, 'the task');
  const sender = new FirstTaskSender(h.services);
  await vi.waitFor(() => {
    sender.begin();
    expect(read_note(h.db_path)).toBeNull();
  });
  sender.begin();
  expect(h.sent()).toEqual(Array(3).fill(['first_task', 'refused']));
  const shown = h.database.read((sql) =>
    sql.all(
      "SELECT m.message_id FROM agents a JOIN messages m USING(conversation_id) WHERE a.agent_key='manager_chief'",
    ),
  );
  expect(shown).toHaveLength(1);
});

test.each([
  // Without a saved session, the conversation refuses each new message.
  { session: 'lost', failed_starts: 0, after: Array(3).fill(['first_task', 'refused']) },
  {
    session: 'saved',
    failed_starts: 1,
    after: [
      ['first_task', 'refused'],
      ['first_task', 'delivered'],
    ],
  },
])(
  'a task for a conversation whose session is $session is refused three times, or arrives',
  async ({ session, failed_starts, after }) => {
    const h = home({ binds_session_cursor: session === 'saved' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.card('codex', true);
    finish_home_setup(h.db_path, 'the task');
    await send_message(
      h.core,
      h.database,
      h.services.clock,
      { principal: OWNER, conversationId: null },
      CHIEF,
      'hello',
      undefined,
      { sender_message_id: 'hello_1' },
    );
    const child = await h.child;
    await child.finish();
    await child.flush_events();
    await h.core.wait_until_quiescent();
    const { conversation_id } = h.database.read((sql) =>
      sql.get<{ conversation_id: string }>(
        "SELECT conversation_id FROM agents WHERE agent_key='manager_chief'",
      )!,
    );
    const state = h.core.conversation_state(conversation_id)!;
    await h.core.retire_child_for_rebind(state, state.child!);
    const start = vi.spyOn(ScriptedChild.prototype, 'start');
    for (let count = 0; count < failed_starts; count += 1)
      start.mockRejectedValueOnce(new Error('the agent broke'));
    const sender = new FirstTaskSender(h.services);
    await vi.waitFor(() => {
      sender.begin();
      expect(read_note(h.db_path)).toBeNull();
    });
    sender.wake();
    sender.begin();
    await h.core.wait_until_quiescent();
    expect(h.sent()).toEqual([['hello', 'delivered'], ...after]);
  },
);

test('another agent gets three starts of its own', async () => {
  const h = home();
  const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
  const start = vi
    .spyOn(ScriptedChild.prototype, 'start')
    .mockRejectedValue(new Error('the agent broke'));
  h.card('codex', true);
  h.card('claude', true);
  finish_home_setup(h.db_path, 'the task');
  const sender = new FirstTaskSender(h.services);
  sender.begin();
  await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
  choose_agent(h.services, 'claude', '');
  sender.agent_changed();
  await vi.waitFor(() => {
    sender.begin();
    expect(read_note(h.db_path)).toBeNull();
  });
  expect(start).toHaveBeenCalledTimes(4);
});

test('a Stop ends the task', async () => {
  const h = home();
  h.card('codex', true);
  finish_home_setup(h.db_path, 'the task');
  const slow_start = new Deferred<void>();
  void h.child.then((child) => {
    const start = child.start.bind(child);
    child.start = async (...input) => {
      await slow_start.promise;
      return start(...input);
    };
  });
  const sender = new FirstTaskSender(h.services);
  sender.begin();
  await vi.waitFor(() => expect(h.sent()).toEqual([['first_task', 'waiting']]));
  const { conversation_id } = h.database.read((sql) =>
    sql.get<{ conversation_id: string }>(
      "SELECT conversation_id FROM agents WHERE agent_key='manager_chief'",
    )!,
  );
  await h.core.interrupt(conversation_id, {
    reason: 'explicit_interrupt',
    subsystem: 'conversation_runtime',
  });
  slow_start.resolve();
  await vi.waitFor(() => expect(read_note(h.db_path)).toBeNull());
  expect(h.sent()).toEqual([['first_task', 'refused']]);
});

test('the task waits for the agent that the person chose', async () => {
  const h = home();
  h.card('claude', true);
  h.card('codex', false);
  choose_agent(h.services, 'codex', '');
  finish_home_setup(h.db_path, 'the task');
  const sender = new FirstTaskSender(h.services);
  sender.begin();
  expect(sender.read()).toEqual({
    text: 'the task',
    waits_for: 'agent',
    agent: 'codex',
    any_agent_is_ready: true,
  });
  expect(h.sent()).toEqual([]);
  h.card('codex', true);
  await vi.waitFor(() => {
    sender.wake();
    expect(h.sent()).toEqual([['first_task', 'delivered']]);
  });
  expect(h.database.read(read_chief_settings).launch_defaults.employee_backend).toBe('codex');
  expect(h.database.read(read_launch_defaults).employee_backend).toBe('codex');
});

test('a message of the person releases a task that waits for code', async () => {
  const h = home();
  h.card('codex', true);
  h.database.write((tx) => {
    const { id } = create_manager(tx, {
      title: 'Coding',
      project_id: null,
      clock: h.services.clock,
    });
    record_added_package(tx, id, 'coding');
    tx.run('UPDATE projects SET repository_url=NULL');
  });
  finish_home_setup(h.db_path, 'the task');
  const sender = new FirstTaskSender(h.services);
  sender.begin();
  expect(sender.read()).toMatchObject({ waits_for: 'code' });
  const github = (state: string) =>
    h.database.write((tx) =>
      tx.run(
        `INSERT OR REPLACE INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at)
        VALUES('one','github','GitHub','github','short_code','none',?,1,1)`,
        [state],
      ),
    );
  github('active');
  expect(sender.read()).toMatchObject({ waits_for: null });
  github('signed_out');
  await send_message(
    h.core,
    h.database,
    h.services.clock,
    { principal: OWNER, conversationId: null },
    CHIEF,
    'hello',
    undefined,
    { sender_message_id: 'hello_1' },
  );
  await vi.waitFor(() => {
    sender.wake();
    expect(read_note(h.db_path)).toBeNull();
  });
  expect(h.sent()).toEqual([
    ['hello', 'delivered'],
    ['first_task', 'delivered'],
  ]);
});

test('a home with a broken note opens without its setup', () => {
  const h = home();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  writeFileSync(join(dirname(h.db_path), 'unfinished_setup.json'), '');
  expect(new FirstTaskSender(h.services).read()).toBeNull();
  expect(read_home_setup(h.db_path)).toEqual({ unfinished_step: null });
});
