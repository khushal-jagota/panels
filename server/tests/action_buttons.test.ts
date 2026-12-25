import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createApp } from '../app.ts';
import { routes as button_routes } from '../action_buttons/routes.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { loadConfig } from '../core/config.ts';
import { create_manager } from '../managers/data.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';

// Risk: a press does its work twice, does more than its Manager can do, or reads as the words of the
// User. Gap: no other route starts work from words that an agent saved on a page.
test('a press on a saved button does its work once, as its Manager, and only for the User', async () => {
  const database = fixture();
  let now = Date.parse('2026-12-25T10:00:00Z') / 1000;
  const clock = { nowUnix: () => now, now: () => new Date(now * 1000) } as never;
  const manager = database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'buttons-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'buttons')");
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','sample-manager','high')");
    return create_manager(tx, { title: 'Garden', project_id: 'project_other', clock });
  });
  const system = new InMemoryConversationSystem();
  const sent = vi.spyOn(system, 'send');
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const app = await createApp(
    loadConfig(undefined, { PLAN_DB_PATH: db_path, PLAN_TEST_MODE: '1' }),
    {
      database,
      clock,
      conversationSystem: system,
      areas: [
        { prefix: '/api', routes: manager_routes },
        { prefix: '/api', routes: button_routes },
      ],
    },
  );
  const base = `/api/managers/${manager.id}`;
  const save = (actions: object[], block: object = {}) =>
    app.inject({
      method: 'PATCH',
      url: `${base}/page`,
      payload: {
        page: {
          kind: 'headroom.page',
          version: 1,
          title: 'Garden',
          summary: '',
          blocks: [{ type: 'buttons', id: 'go', actions, ...block }],
        },
      },
    });
  const press = (name: string, press_id: string, answer?: string, headers = {}) =>
    app.inject({
      method: 'POST',
      url: `${base}/buttons/${name}/press`,
      headers,
      payload: { press_id, answer },
    });
  const tickets = () =>
    database.read((sql) =>
      sql.all<{ title: string; manager_id: string }>('SELECT title,manager_id FROM tickets'),
    );
  const ticket = { title: 'Read {answer}', worker_type: 'exploration', brief: 'See {answer}' };
  const read = {
    name: 'read',
    label: 'Read…',
    ask: 'Link',
    do: { kind: 'create_ticket', ticket },
  };
  const later = {
    name: 'later',
    label: 'Water the ferns',
    do: {
      kind: 'create_ticket',
      ticket: { ...ticket, title: 'Water', brief: 'All of them' },
      at: '09:00',
      zone: 'UTC',
    },
  };
  const tell = { name: 'tell', label: 'Sum up', do: { kind: 'send_message', text: 'Sum up.' } };
  try {
    for (const [wrong, reason] of [
      [{ ...read, name: 'Read it' }, 'lowercase'],
      [{ ...read, label: ' ' }, 'label'],
      [{ ...read, ask: undefined }, '{answer}'],
      [{ ...tell, do: { kind: 'approve' } }, 'do.kind'],
      [{ ...tell, do: { ...tell.do, to: 'chief' } }, 'do.to'],
      [{ ...later, do: { ...later.do, at: '25:00' } }, 'button later'],
      [{ ...read, do: { ...read.do, ticket: { ...ticket, worker_type: 'none' } } }, 'button read'],
    ] as const) {
      const refused = await save([wrong]);
      expect(refused.statusCode, reason).toBeGreaterThanOrEqual(400);
      expect(refused.json().error.message).toContain(reason);
    }
    expect((await save([tell, tell])).json().error.message).toContain('same name');
    expect((await save([read, later, tell])).json().error).toBeUndefined();

    // Two open windows press at the same moment, each with its own press.
    const both = await Promise.all([
      press('read', 'a', 'fern.org'),
      press('read', 'b', 'fern.org'),
    ]);
    for (const one of both) expect(one.json()).toEqual({ done: 'Created', what: 'Read fern.org' });
    expect(tickets()).toEqual([{ title: 'Read fern.org', manager_id: manager.id }]);
    // Another answer is another press, and later the same one is too.
    await press('read', 'c', 'moss.org');
    now += 60;
    await press('read', 'd', 'fern.org');
    // The answer of this one was lost, so the page asked again.
    await press('read', 'd', 'fern.org');
    expect(tickets()).toHaveLength(3);
    expect((await press('read', 'e')).statusCode).toBeGreaterThanOrEqual(400);

    expect((await press('later', 'f')).json()).toEqual({ done: 'Tomorrow 9:00', what: 'Water' });
    now += 60;
    await press('later', 'g');
    const planned = () =>
      database.read((sql) => sql.all<{ next_at: number }>('SELECT next_at FROM manager_schedules'));
    expect(planned()).toEqual([{ next_at: Date.parse('2026-12-26T09:00:00Z') / 1000 }]);
    expect(tickets()).toHaveLength(3);

    expect((await press('tell', 'h')).json()).toMatchObject({ done: 'Sent', opens_chat: true });
    expect(JSON.stringify(sent.mock.calls.map((call) => call[1]))).toContain(
      'Sum up.\\n\\n(Button: Sum up)',
    );

    // Its own Manager cannot press it either.
    const { conversation_id } = database.read((sql) =>
      sql.get<{ conversation_id: string }>('SELECT conversation_id FROM agents WHERE agent_key=?', [
        `manager_${manager.id}`,
      ])!,
    );
    database.write((tx) =>
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES(?,'codex','/','full',0)",
        [conversation_id],
      ),
    );
    const agent = launch_headers(database, conversation_id);
    expect((await press('read', 'i', 'x', agent)).json().error.code).toBe('agent_forbidden');
    expect((await press('gone', 'j')).statusCode).toBe(404);
    expect(tickets()).toHaveLength(3);
  } finally {
    await app.close();
  }
});
