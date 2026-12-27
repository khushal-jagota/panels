import { expect, test } from 'vitest';
import { create, edit, fixture, manager, now } from './ticket_fixture.ts';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { update_manager } from '../managers/data.ts';
import { apply } from '../tickets/core/apply.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import type { Membership, WindowPosition } from '../navigation/views/contracts.ts';
import { orderedRows, type OrderedGroup } from '../navigation/views/ordered.ts';
import { comparePositions } from '../navigation/views/ordering.ts';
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
<<<<<<< HEAD
  // Each change must leave every saved list as a full sort of its members leaves it.
  const listed = Array.from({ length: 12 }, () => create(database, { manager_id: parent }));
  const orders = () =>
    database.read((sql) => {
      const groups = new Map<string, WindowPosition[]>();
      const read = (table: string, order: string) =>
        sql.all<Membership>(
          `SELECT section_key,profile,locale,kind,id,rank,title_key,id_key FROM ${table} ORDER BY ${order}`,
        );
      const text = (rows: readonly WindowPosition[]) =>
        rows.map((row) => row.map(String).join('|'));
      const position = (row: Membership): WindowPosition => [
        row.rank,
        row.title_key,
        row.id_key,
        row.kind,
        row.id,
      ];
      const group = (row: Membership) => [row.section_key, row.locale].join('|');
      for (const row of read('navigation_view_memberships', 'section_key,locale,kind,id'))
        groups.set(group(row), [...(groups.get(group(row)) ?? []), position(row)]);
      const saved = new Map<string, { group: OrderedGroup; total: number }>();
      for (const row of read('navigation_view_ordered', 'section_key,locale,position'))
        saved.set(group(row), {
          group: [row.section_key, row.profile, row.locale],
          total: (saved.get(group(row))?.total ?? 0) + 1,
        });
      return {
        sorted: [...groups].map(([key, rows]) => [
          key,
          text(rows.sort((a, b) => comparePositions(key.split('|').at(-1)!, a, b))),
        ]),
        // Read as the lists read it, one place at a time.
        saved: [...saved].map(([key, { group, total }]) => {
          const { row } = orderedRows(sql, group, total);
          return [key, text(Array.from({ length: total }, (_, index) => row(index)))];
        }),
      };
    });
  let state = 7;
  const random = (below: number) => (state = (state * 48271) % 2147483647) % below;
  for (let step = 0; step < 60; step++) {
    const target = listed[random(listed.length)]!;
    const change = random(5);
    if (change === 0) edit(database, target, { title: `River ${random(9)}` }, OWNER, now + step);
    else if (change === 1) edit(database, target, { recap: `Recap ${step}` }, OWNER, now + step);
    else if (change === 2) edit(database, target, { manager_id: null }, OWNER, now + step);
    else if (change === 3) edit(database, target, { manager_id: parent }, OWNER, now + step);
    else
      database.write((tx) => {
        for (const { id } of listed.slice(random(6), 6 + random(6)))
          apply(tx, 'edit', id, {
            edit: { title: `Stone ${random(9)}`, manager_id: random(3) ? parent : null },
            title_max_chars: 200,
            principal: OWNER,
            now: now + step,
          });
      });
    const { sorted, saved } = orders();
    expect(saved).toEqual(sorted);
  }
=======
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
>>>>>>> origin/staging
  navigation.close();
});
