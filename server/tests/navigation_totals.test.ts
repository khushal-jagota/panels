import { expect, test } from 'vitest';
import { create, edit, fixture, manager, now } from './ticket_fixture.ts';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { update_manager } from '../managers/data.ts';
import { apply } from '../tickets/core/apply.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';

test('an event leaves the totals alone and an association change still recounts them', () => {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => navigation?.navigationCommitStep(tx),
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    for (const id of ['chief_conversation', 'ticket_conversation'])
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES(?,'codex','fixture','/synthetic','full',0)`,
        [id],
      );
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','chief_conversation')",
    );
  });
  const ticket = create(database);
  database.write((tx) => {
    tx.run("UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=? AND state!='closed'", [
      ticket.id,
    ]);
    tx.run("INSERT INTO navigation_records(kind,id,value) VALUES('ticket',?,?)", [
      ticket.id,
      JSON.stringify({ ticket_status: 'agent' }),
    ]);
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  expect(
    database.read(
      (sql) =>
        JSON.parse(
          sql.get<{ value: string }>(
            "SELECT value FROM navigation_records WHERE kind='ticket' AND id=?",
            [ticket.id],
          )!.value,
        ).ticket_status,
    ),
  ).toBe('agent_owned');
  database.write((tx) =>
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'ticket_conversation',
      backend: 'codex',
      model: 'fixture',
      reasoning_effort: null,
      now,
    }),
  );
  const conversations = (id: string) =>
    database.read(
      (sql) =>
        JSON.parse(
          sql.get<{ value: string }>(
            "SELECT value FROM navigation_records WHERE kind='totals' AND id=?",
            [id],
          )?.value ?? '{"distinct_conversation_count":0}',
        ).distinct_conversation_count as number,
    );
  expect(conversations('chief:chief')).toBe(2);

  database.write((tx) => {
    tx.run(
      "INSERT INTO conversation_events VALUES('ticket_conversation',1,'agent_message','{}',0)",
    );
    tx.run(
      "UPDATE conversations SET latest_sequence=1 WHERE conversation_id='ticket_conversation'",
    );
  });
  expect(conversations('chief:chief')).toBe(2);

  database.write((tx) => {
    tx.run(
      `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('later_conversation','codex','fixture','/synthetic','full',0)`,
    );
    apply(tx, 'conversation_link_cleared', ticket.id, {
      expected_conversation_id: 'ticket_conversation',
      now,
    });
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'later_conversation',
      backend: 'codex',
      model: 'fixture',
      reasoning_effort: null,
      now,
    });
  });
  expect(conversations('chief:chief')).toBe(3);
  database.write((tx) =>
    apply(tx, 'conversation_start_removed', ticket.id, {
      conversation_id: 'later_conversation',
      now,
    }),
  );
  expect(conversations('chief:chief')).toBe(2);
  const parent = manager(database, 'Planning');
  const unlinked = create(database);
  const counts = () =>
    database.read((sql) =>
      ['workspace', 'chief:chief', 'manager:' + parent].map(
        (id) =>
          sql.get<{ n: number }>(
            "SELECT json_extract(value,'$.child_count') AS n FROM navigation_records WHERE kind='totals' AND id=?",
            [id],
          )?.n,
      ),
    );
  expect(counts()).toEqual([2, 2, 0]);
  edit(database, unlinked, { manager_id: parent });
  expect(counts()).toEqual([2, 1, 1]);
  const child = () =>
    database.read((sql) =>
      sql.get<{ project_id: string; visible: number }>(
        `SELECT project_id, EXISTS (SELECT 1 FROM navigation_view_memberships m
      WHERE m.kind=v.kind AND m.id=v.id AND json_extract(m.section_key,'$[0]')='rail_tickets') AS visible
      FROM navigation_view_index v WHERE kind='ticket' AND id=?`,
        [unlinked.id],
      ),
    );
  expect(child()).toEqual({ project_id: 'project_vylo', visible: 1 });
  const clock = new TestClock(new Date(now * 1000).toISOString());
  for (const project_id of ['project_other', null]) {
    database.write((tx) => update_manager(tx, parent, { edits: { project_id }, clock }));
    expect(child()).toEqual({ project_id: 'project_other', visible: 1 });
    expect(
      database.read((sql) =>
        sql.get(
          "SELECT json_extract(value,'$.project_id') AS project_id FROM navigation_records WHERE kind='manager' AND id=?",
          [parent],
        ),
      ),
    ).toEqual({ project_id });
  }
  database.write((tx) => tx.run('UPDATE managers SET settled=1 WHERE id=?', [parent]));
  expect(child()).toEqual({ project_id: 'project_other', visible: 0 });
  database.write((tx) => apply(tx, 'delete', unlinked.id, { principal: OWNER, now }));
  expect(counts()).toEqual([1, 1, 0]);
  // A Ticket keeps its own workflow, so a saved Worker type must not read every Ticket again.
  const mark = '{"left":"alone"}';
  const stored = () =>
    database.read(
      (sql) =>
        sql.get<{ value: string }>(
          "SELECT value FROM navigation_records WHERE kind='ticket' AND id=?",
          [ticket.id],
        )!.value,
    );
  const before = stored();
  const store = (value: string) =>
    database.write((tx) =>
      tx.run("UPDATE navigation_records SET value=? WHERE kind='ticket' AND id=?", [
        value,
        ticket.id,
      ]),
    );
  store(mark);
  database.write((tx) =>
    tx.run(
      "UPDATE worker_types SET definition_json=json_set(definition_json,'$.label','New') WHERE worker_type='coding'",
    ),
  );
  expect(stored()).toBe(mark);
  store(before);
  navigation.close();
});
