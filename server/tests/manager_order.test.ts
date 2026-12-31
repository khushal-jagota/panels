import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { fixture, fixture_path, now, worker } from './ticket_fixture.ts';
import { createDatabase } from '../core/database/index.ts';
import { CHIEF, OWNER, type RequestContext } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes } from '../managers/routes.ts';
import {
  archive_manager_rows,
  create_manager,
  restore_manager,
  set_manager_settled,
  update_manager,
} from '../managers/data.ts';
import { order_manager, read_manager_order } from '../managers/order.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { parseView } from '../navigation/logic/view.ts';
import { readContent } from '../navigation/views/read.ts';
import type { ViewRequest } from '../shared/navigation.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());
const owner: RequestContext = { principal: OWNER, conversationId: null };

test('one committed Manager order survives reopen and owns the navigation window and lists', async () => {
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
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    );
  });
  const create = (title: string) =>
    database.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id;
  const old = 'One two three four five';
  expect(() => create(old)).toThrow('A Manager title must have at most 4 words.');
  const a = create('A'),
    b = create('B'),
    c = create('C');
  database.write((tx) => tx.run('UPDATE managers SET title=? WHERE id=?', [old, a]));
  const rename = (title: string) =>
    database.write((tx) => update_manager(tx, a, { edits: { title }, clock })).title;
  expect(rename(old)).toBe(old);
  expect(() => rename('One two three four six')).toThrow('at most 4 words');
  expect(rename('One two three four')).toBe('One two three four');
  rename('A');
  database.write((tx) => {
    tx.run('INSERT INTO manager_id_replacements VALUES (?,?), (?,?)', ['si_a', a, 'si_c', c]);
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  const request: ViewRequest = {
    projection_version: 8,
    scope_generation: 0,
    locale: 'en-US',
    selected: null,
    selected_conversation_id: null,
    windows: [
      {
        section: 'rail_parents',
        owner: null,
        group: 'all',
        child_filter: 'all',
        anchor: null,
        direction: 'after',
        limit: 60,
      },
    ],
  };
  const window = () =>
    database.read((sql) => readContent(sql, request)[1].windows[0]!.members.map((row) => row.id));
  const from = (start: unknown, more: object = {}) => {
    const windows = [{ ...request.windows[0], limit: 2, start, ...more }];
    const read = database.read(
      (sql) => readContent(sql, parseView({ ...request, windows }))[1].windows[0]!,
    );
    return [read.first_position, read.members.map((row) => row.id), read.total];
  };
  const [first, second, third] = window();
  expect(from(0)).toEqual([0, [first, second], 3]);
  expect(from(2)).toEqual([2, [third], 3]);
  // The list can get shorter while the person is at its end.
  expect(from(9)).toEqual([1, [second, third], 3]);
  for (const start of [-1, 1.5, '1', null]) expect(() => from(start)).toThrow('window start');
  expect(() => from(1, { direction: 'before' })).toThrow('window start');
  const all = () => database.read((sql) => read_manager_order(sql).map((row) => row.id));
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  registerArea(app, { prefix: '/api', routes }, { database, config, clock });
  try {
    expect(all()).toEqual([a, b, c]);
    expect(window()).toEqual([a, b, c]);
    const revision = database.read(
      (sql) => sql.get<{ revision: number }>('SELECT revision FROM navigation_meta')!.revision,
    );
    const moved = await app.inject({
      method: 'PATCH',
      url: '/api/managers/si_c/order',
      payload: { before: 'si_a' },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().managers.map((row: { id: string }) => row.id)).toEqual([c, a, b]);
    expect(window()).toEqual([c, a, b]);
    expect(
      database.read(
        (sql) => sql.get<{ revision: number }>('SELECT revision FROM navigation_meta')!.revision,
      ),
    ).toBeGreaterThan(revision);
    const summary = await app.inject('/api/managers?detail=summary');
    const full = await app.inject('/api/managers?detail=full');
    for (const response of [summary, full])
      expect(response.json().managers.map((row: { id: string }) => row.id)).toEqual([c, a, b]);
    database.write((tx) =>
      order_manager(tx, c, { after: a }, { principal: CHIEF, conversationId: null }),
    );
    expect(window()).toEqual([a, c, b]);
    const d = create('D');
    expect(window()).toEqual([a, c, b, d]);
    database.write((tx) => set_manager_settled(tx, c, { settled: true, principal: OWNER, clock }));
    expect(window()).toEqual([a, b, d]);
    const reopen = (id: string) =>
      database.write((tx) =>
        set_manager_settled(tx, id, { settled: false, principal: OWNER, clock }),
      );
    reopen(c);
    expect(window()).toEqual([a, b, d, c]);
    // A Manager that is already in the sidebar keeps its place.
    reopen(a);
    rename('A again');
    expect(window()).toEqual([a, b, d, c]);
    database.write((tx) => archive_manager_rows(tx, a, { principal: OWNER, now }));
    expect(window()).toEqual([b, d, c]);
    database.write((tx) => restore_manager(tx, a, { principal: OWNER, now }));
    expect(window()).toEqual([b, d, c, a]);
    database.write((tx) => tx.run('DELETE FROM managers WHERE id=?', [b]));
    expect(window()).toEqual([d, c, a]);
    const next = create('E');
    expect(window()).toEqual([d, c, a, next]);
    const reopened = createDatabase(fixture_path(database));
    try {
      expect(reopened.read((sql) => read_manager_order(sql).map((row) => row.id))).toEqual([
        d,
        c,
        a,
        next,
      ]);
    } finally {
      reopened.close();
    }
    for (const payload of [
      {},
      { before: a, after: d },
      { before: c },
      { before: 'missing' },
      { before: 42 },
      { before: a, extra: true },
    ]) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${c}/order`,
        payload,
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(all()).toEqual([d, c, a, next]);
    }
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/managers/missing/order',
      payload: { before: a },
    });
    expect(missing.statusCode).toBe(404);
    for (const principal of [{ kind: 'manager' as const, id: a }, worker('t_any')])
      expect(() =>
        database.write((tx) =>
          order_manager(tx, c, { before: a }, { principal, conversationId: null }),
        ),
      ).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
    expect(all()).toEqual([d, c, a, next]);
  } finally {
    await app.close();
    navigation.close();
  }
});
