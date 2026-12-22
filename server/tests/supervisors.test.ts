/**
 * Risk: A read that starts from an agent's chat finds a Manager and not The Boss, or the reverse. Its
 * credential requests, lost turns, waiting notices, search results or counts then go missing. A
 * message label also has to say who wrote and where to reply.
 */
import { expect, test } from 'vitest';
import { create, fixture, fixture_path } from './ticket_fixture.ts';
import { load_evidence } from '../attention/data.ts';
import { read_unresolved_turns } from '../conversation/deploy_interruptions/capture.ts';
import {
  import_captured_turns,
  recovery_blocker,
} from '../conversation/deploy_interruptions/data.ts';
import { search_query } from '../conversation/search/contracts.ts';
import { search_messages } from '../conversation/search/read.ts';
import { origin_conversation } from '../credentials/requests/actions.ts';
import { create_manager } from '../managers/data.ts';
import { supervisor_agent_key } from '../managers/supervisors.ts';
import { read_work_activity } from '../measure_sources/work_activity.ts';
import { sender_label } from '../message_delivery/service.ts';
import { waiting_recipients } from '../needs/data.ts';
import { admitMessage } from '../core/authority/intake.ts';
import type { Principal } from '../core/contracts.ts';

test('The Boss and a Manager are found from their own chats, and each sender has a clear label', () => {
  const db = fixture();
  db.write((tx) => {
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('project','Project',0,0)");
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults VALUES(1,'codex','sample-primary',NULL)",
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
  const under_chief = create(db, { title: 'Plan roadmap', manager_kind: 'chief' });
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
    const [day] = read_work_activity(sql, { start: 0, end: 86400, now: 20 }).days;
    expect(day!.projects).toMatchObject([
      { agent_runs: 0 },
      { project_id: 'project', agent_runs: 2 },
      { agent_runs: 0 },
      { project_id: null, agent_runs: 2 },
    ]);
  });
});
