/**
 * Risk: A read that starts from an agent's chat finds a Manager and not The Boss, or the reverse. Its
 * credential requests, lost turns, waiting notices, search results or counts then go missing. A
 * message label also has to say who wrote and where to reply.
 */
import { expect, test } from 'vitest';
import { create, fixture, fixture_path, read } from './ticket_fixture.ts';
import { ENTRIES } from '../membership/collections.ts';
import { preview_deletion } from '../tickets/deletion.ts';
import { ticket_json } from '../tickets/views.ts';
import { OWNER } from '../core/contracts.ts';
import { load_evidence } from '../attention/data.ts';
import { read_unresolved_turns } from '../conversation/deploy_interruptions/capture.ts';
import {
  import_captured_turns,
  recovery_blocker,
} from '../conversation/deploy_interruptions/data.ts';
import { search_query } from '../conversation/search/contracts.ts';
import { search_messages } from '../conversation/search/read.ts';
import { origin_conversation } from '../connections/keys/requests/actions.ts';
import { read_avatars } from '../managers/avatars.ts';
import { create_manager, read_manager } from '../managers/data.ts';
import { read_manager_order } from '../managers/order.ts';
import { list_manager_summaries, list_managers } from '../managers/views.ts';
import { parse_manager } from '../tickets/logic/principals.ts';
import { read_work, unfinished_work } from '../work_moves/data.ts';
import { supervisor_agent_key } from '../managers/supervisors.ts';
import { activity_roles } from '../measure_sources/activity_sql.ts';
import { read_work_activity } from '../measure_sources/work_activity.ts';
import { sender_label } from '../message_delivery/service.ts';
import { waiting_recipients } from '../needs/data.ts';
import { admitCommand, admitMessage, principal as parse_target } from '../core/authority/intake.ts';
import type { Principal } from '../core/contracts.ts';

test('The Boss and a Manager are found from their own chats, and each sender has a clear label', async () => {
  const db = fixture();
  db.write((tx) => {
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('project','Project',0,0)");
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    );
  });
  const manager = db.write((tx) =>
    create_manager(tx, {
      title: 'Growth',
      project_id: 'project',
      clock: { nowUnix: () => 0, now: () => new Date(0) } as never,
    }),
  );
  const under_manager = create(db, { title: 'Fix login', manager_id: manager.id });
  const under_chief = create(db, { title: 'Plan roadmap' });
  const label = (principal: Principal) =>
    db.read((sql) => sender_label({ principal, conversationId: null }, sql));
  expect(label({ kind: 'ticket', id: under_manager.id })).toBe(
    `Worker on "Fix login" (ticket ${under_manager.id}), under Manager "Growth" (manager ${manager.id})`,
  );
  expect(label({ kind: 'ticket', id: under_chief.id })).toBe(
    `Worker on "Plan roadmap" (ticket ${under_chief.id}), under The Boss`,
  );
  expect(label({ kind: 'manager', id: manager.id })).toBe(
    `Manager "Growth" (manager ${manager.id})`,
  );
  admitMessage({ kind: 'ticket', id: under_manager.id }, { kind: 'ticket', id: under_chief.id });
  admitMessage({ kind: 'manager', id: manager.id }, { kind: 'ticket', id: under_chief.id });
  admitMessage({ kind: 'ticket', id: under_chief.id }, { kind: 'manager', id: manager.id });

  // The Boss is a row in `managers`, but no list, request or right takes it for an ordinary one.
  const as_manager = { kind: 'manager', id: 'chief' } as const;
  db.read((sql) => {
    const ids = (rows: readonly { id?: unknown }[]) => rows.map(({ id }) => id);
    expect(ids(list_managers(sql, null))).toEqual([manager.id]);
    const page = { limit: 9, offset: 0 };
    const all = { project_id: null, search: null, settled: null };
    expect(list_manager_summaries(sql, page, all)).toMatchObject({
      managers: [{ id: manager.id }],
      page: { match_count: 1 },
    });
    expect(ids(read_manager_order(sql))).toEqual([manager.id]);
    expect(ids(read_avatars(sql).managers)).toEqual([manager.id]);
    expect(unfinished_work(sql).filter(({ kind }) => kind !== 'ticket')).toEqual([
      { kind: 'manager', id: manager.id },
      { kind: 'chief' },
    ]);
    const people = load_evidence(sql, 0, 10).destinations;
    expect(people.filter(({ id }) => id === 'chief').map(({ kind }) => kind)).toEqual(['chief']);
    expect(() => read_manager(sql, 'chief')).toThrow('manager not found');
    expect(() => parse_target(as_manager)).toThrow('The Boss is named with kind chief');
    expect(() => parse_manager(as_manager)).toThrow('The Boss is named with kind chief');

    const own = { kind: 'manager', id: manager.id } as const;
    const boss_worker = { kind: 'ticket', id: under_chief.id } as const;
    const ask = (
      caller: Principal,
      method: string,
      route: string,
      params: Record<string, string> = {},
      body = {},
    ) => admitCommand(sql, caller, method, '/api' + route, params, body, {});
    for (const caller of [own, boss_worker]) {
      for (const [method, route, body] of [
        ['PATCH', '/managers/:item_id', { recap: 'Mine' }],
        ['PATCH', '/managers/:item_id/settled', { settled: true }],
        ['DELETE', '/managers/:item_id', {}],
        ['GET', '/managers/:item_id/workspace', {}],
        ['PATCH', '/managers/:item_id/page', { page: null }],
      ] as const)
        expect(() => ask(caller, method, route, { item_id: 'chief' }, body), route).toThrow(
          'does not stand above',
        );
      expect(() => ask(caller, 'GET', '/managers/chief/page')).not.toThrow();
      // The one refresh of figures that an agent can start.
      expect(() => ask(caller, 'POST', '/agent-accounts/refresh')).not.toThrow();
      // An agent sets a wait for its own checks. The rest of GitHub stays closed to it.
      expect(() => ask(caller, 'POST', '/github/check-waits')).not.toThrow();
      for (const [method, route] of [
        ['GET', '/github/repositories'],
        ['POST', '/github/projects'],
      ] as const)
        expect(() => ask(caller, method, route), route).toThrow('does not stand above');
      expect(() => ask(caller, 'POST', '/conversation/usage/refresh')).toThrow(
        'does not stand above',
      );
      expect(() => ask(caller, 'PATCH', '/managers/chief/page')).toThrow('does not stand above');
      expect(() => ask(caller, 'GET', '/managers/:item_id/page', { item_id: 'other' })).toThrow(
        'does not stand above',
      );
      expect(() => ask(caller, 'PUT', '/managers/chief/launch-defaults')).toThrow(
        'does not stand above',
      );
      for (const route of ['/managers/chief', '/projects'])
        expect(() => ask(caller, 'PATCH', route, {}), route).toThrow('does not stand above');
      expect(() =>
        admitCommand(
          sql,
          caller,
          'GET',
          '/files/managers/:manager_id/*',
          { manager_id: 'chief', '*': 'artifacts/plan.html' },
          {},
        ),
      ).toThrow('does not stand above');
    }
    ask(own, 'PATCH', '/tickets/:ticket_id', { ticket_id: under_manager.id }, { title: 'Mine' });
    expect(() =>
      ask(own, 'PATCH', '/tickets/:ticket_id', { ticket_id: under_chief.id }, { title: 'Mine' }),
    ).toThrow('does not stand above');
  });

  // The web and the iPhone app would open a Manager "chief", which does not exist.
  const outside = { manager_kind: 'chief', manager_id: null };
  const asked = { database: db, conversations: undefined, principal: OWNER, id: under_chief.id };
  expect((await preview_deletion(asked)).manager_id).toBeNull();
  expect(ticket_json(read(db, under_chief.id))).toMatchObject({ manager_id: null });
  db.read((sql) => {
    const moved = read_work(sql, { kind: 'ticket', id: under_chief.id });
    expect(moved.record).toMatchObject(outside);
  });
  for (const change of ['add', 'remove'] as const)
    expect(() =>
      db.write((tx) =>
        ENTRIES.manager_tickets[change]({
          tx,
          container_id: 'chief',
          member_id: under_manager.id,
          principal: OWNER,
          now: 5,
        }),
      ),
    ).toThrow('manager not found');

  const chats = [
    { owner: { kind: 'chief', id: 'chief' }, chat: 'boss-chat', name: 'The Boss' },
    { owner: { kind: 'manager', id: manager.id }, chat: 'growth-chat', name: 'Growth' },
  ] as const;
  db.write((tx) => {
    for (const { owner, chat } of chats) {
      // Only the link of the agent names The Boss. The history of a Manager comes from its identity.
      const identity =
        owner.kind === 'chief'
          ? []
          : [
              ['PLAN_ACTOR', 'manager'],
              ['PLAN_MANAGER_ID', owner.id],
            ];
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at,identity_environment_variables) VALUES(?,'codex','garden','full',1,1,?)",
        [chat, JSON.stringify(identity)],
      );
      tx.run(
        'INSERT INTO conversation_events VALUES(?,1,\'prompt\',\'{"text":"prune the roses","sender_label":"owner"}\',2)',
        [chat],
      );
      tx.run("INSERT INTO conversation_events VALUES(?,2,'agent_turn_started','{}',2)", [chat]);
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES(?,'turn','1',1,'turn','running',NULL)",
        [chat],
      );
      tx.run("INSERT INTO conversation_turn_occurrences VALUES(?,1,?,'epoch')", [chat, chat]);
      tx.run(
        'INSERT INTO agents(agent_key,conversation_id) VALUES(?,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id',
        [supervisor_agent_key(owner), chat],
      );
      tx.run(
        "INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,state,not_before,created_at,updated_at) VALUES(?,'review_notice',?,?,'open',9,1,1)",
        [chat, owner.kind, owner.id],
      );
    }
  });

  const turns = db.read((sql) => read_unresolved_turns(sql));
  db.write((tx) =>
    import_captured_turns(
      tx,
      {
        version: 1,
        deployment_id: 'd',
        capture_id: 'c',
        captured_at: 3,
        state: 'captured',
        detail: null,
        turns,
      },
      { ended_by: 'An update' },
    ),
  );
  const found = search_messages(
    fixture_path(db),
    { kind: 'chief', id: 'chief' },
    search_query({ query: 'roses' }),
  )!;
  db.read((sql) => {
    const waiting = waiting_recipients(sql, 0);
    const events = load_evidence(sql, 0, 10).events;
    for (const { owner, chat, name } of chats) {
      expect(origin_conversation(sql, { principal: owner, conversationId: chat })).toBe(chat);
      expect(turns.find((turn) => turn.conversation_id === chat)).toMatchObject({
        owner_kind: owner.kind,
        owner_id: owner.id,
        display_name: name,
      });
      const { interruption_id } = sql.get<{ interruption_id: string }>(
        'SELECT interruption_id FROM deploy_interruptions WHERE source_conversation_id=?',
        [chat],
      )!;
      expect(recovery_blocker(sql, chat, { interruption_id } as never)).toBeNull();
      expect(waiting.find(({ kind }) => kind === owner.kind)!.depends_on).toContain(chat);
      expect(found.messages.find((message) => message.conversation_id === chat)).toMatchObject({
        source_kind: owner.kind,
        source_id: owner.id,
        title: name,
      });
      expect(events.find(({ identity }) => identity === `conversation:${chat}:1`)).toMatchObject({
        destination: { kind: owner.kind, id: owner.id },
      });
    }
    // The Boss counts as one agent, also when an earlier chat still names it only by its role.
    expect(
      sql.all(
        `WITH ${activity_roles('all')} SELECT agent FROM tracked WHERE worker IS NULL ORDER BY agent`,
        [20],
      ),
    ).toEqual([{ agent: 'chief' }, { agent: `manager:${manager.id}` }]);
    const [day] = read_work_activity(sql, { start: 0, end: 86400, now: 20 }).days;
    expect(day!.projects).toMatchObject([
      { agent_runs: 0 },
      { project_id: 'project', agent_runs: 2 },
      { agent_runs: 0 },
      { project_id: null, agent_runs: 2 },
    ]);
  });
});
