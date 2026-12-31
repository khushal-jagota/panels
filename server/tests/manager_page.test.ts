import { Readable } from 'node:stream';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { routes as button_routes } from '../action_buttons/routes.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { create_manager } from '../managers/data.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { control } from '../schedules/control.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { routes as file_routes } from '../files/routes.ts';
import { FILE_PART_QUERY } from '../files/contracts.ts';
import { create_measure } from '../measures/actions.ts';
import { write_value } from '../measures/manual.ts';
import { configure_page_documents } from '../pages/manager_documents.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import {
  configure_manager_resources,
  ManagerDocumentResources,
} from '../managers/resource_versions.ts';
import { createRoutes as resource_routes } from '../resource_versions/routes.ts';
import { JsonNumber } from '../core/http/numeric_json.ts';
import { document_edit } from '../pages/logic/revisions.ts';
import { load_worker_runtime_definitions } from '../worker_types/configuration.ts';
import { delete_definition } from '../worker_types/store.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';

// A stale save is refused, whatever number names its revision.
function page_revisions_are_exact_integers() {
  for (const expected_revision of [null, true, '1', -1, new JsonNumber('1.0')])
    expect(() => document_edit({ expected_revision }, 1)).toThrow('nonnegative integer');
  const revision = new JsonNumber('900719925474099312345');
  expect(() => document_edit({ expected_revision: revision }, 1)).toThrowError(
    expect.objectContaining({
      statusCode: 409,
      detail: { expected_revision: revision, current_revision: 1 },
    }),
  );
}

// Risk: one tick in an older iPhone app replaces the HTML on a page for everybody, because the app
// sends the whole page back, and it does not know buttons. The page can also lose its copy, or keep
// one that nothing shows. The Boss has two pages with HTML, so a save of one can delete the copy of
// the other.
// Risk: a press on a button does its work twice, does more than its Manager can do, or reads as the
// words of the User. No other route starts work from words that an agent saved on a page.
// Risk: "Try again" after a restart of the home makes a second Worker, or an answer goes to an agent
// that the User did not see, because the button changed while its question was open.
// Risk: a tick fails because an old button names something that is gone. The iPhone app sends the
// fields of a button in any order, so a comparison as text takes each old button for a new one.
// Risk: the final page of Review shows old numbers, or a chart there writes a number for the User.
test('a page keeps its sealed HTML and buttons, also after a tick in the iPhone app, and a press works once, as its Manager, and only for the User', async () => {
  page_revisions_are_exact_integers();
  const database = fixture();
  let now = Date.parse('2026-12-25T10:00:00Z') / 1000;
  const clock = {
    nowUnix: () => now,
    now: () => new Date(now * 1000),
    isoformat: () => new Date(now * 1000).toISOString().replace('Z', '+00:00'),
  } as never;
  const manager = database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'buttons-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'buttons')");
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-manager','high')",
    );
    return create_manager(tx, { title: 'Garden', project_id: null, clock });
  });
  const system = new InMemoryConversationSystem();
  const sent = vi.spyOn(system, 'send');
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const uploads = new AttachmentUploadService(database, db_path);
  const upload = async (html: string) => {
    const bytes = Buffer.from(html);
    const { upload_id } = uploads.reserve(CHIEF, {
      destination: { kind: 'chief', id: 'chief', expected_conversation_id: null },
      filename: 'ideas.html',
      byte_count: bytes.length,
    });
    await uploads.transfer(upload_id, Readable.from([bytes]));
    return upload_id;
  };
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: db_path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const app = await createApp(config, {
    database,
    clock,
    conversationSystem: system,
    areas: [
      { prefix: '/api', routes: manager_routes },
      { prefix: '/api', routes: button_routes },
      // The same home after a restart: its memory of presses is empty.
      { prefix: '/restarted', routes: button_routes },
      { prefix: '/api', routes: resource_routes([new ManagerDocumentResources()]) },
      { prefix: '', routes: file_routes },
    ],
  });
  const url = '/api/managers/chief/page';
  const iphone = {
    'x-regular-staff-client': JSON.stringify({
      kind: 'ios',
      device_id: 'fern',
      version: '1',
      build: 99,
    }),
  };
  const save = (payload: object, headers = {}) =>
    app.inject({ method: 'PATCH', url, headers, payload });
  const page = (file: string, state = 'open') => ({
    kind: 'headroom.page',
    version: 1,
    title: 'Ferns',
    summary: '',
    blocks: [
      {
        type: 'section',
        id: 'top',
        title: 'Top',
        blocks: [{ type: 'html', id: 'ideas', title: 'My [ideas]', file }],
      },
      { type: 'html', id: 'bare', file },
      { type: 'checklist', id: 'calls', items: [{ id: 'a', label: 'Water them', state }] },
      {
        type: 'buttons',
        id: 'go',
        actions: [{ name: 'tell', label: 'Sum up', do: { kind: 'send_message', text: 'Sum up.' } }],
        file,
      },
    ],
  });
  const kept = () =>
    database.read((sql) => sql.all<{ html: string }>('SELECT html FROM manager_page_html'));
  const base = `/api/managers/${manager.id}`;
  const save_buttons = (actions: object[], block: object = {}) =>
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
      ticket: { ...ticket, title: 'Water', brief: 'All of them', project_id: 'project_other' },
      at: '09:00',
      zone: 'UTC',
    },
  };
  const tell = { name: 'tell', label: 'Sum up', do: { kind: 'send_message', text: 'Sum up.' } };
  try {
    const html = '<!doctype html><p>Fern ☘</p>';
    const local = 'artifacts/my ideas.html';
    expect((await save({ page: page(local) })).json()).toMatchObject({
      error: { code: 'validation' },
    });
    const first = await save({ page: page(local), files: { [local]: await upload(html) } });
    const address = first.json().page.blocks[1].file as string;
    expect(address).toMatch(/^\/files\/chief\/filed\/[0-9a-f]{64}\/my%20ideas\.html$/);
    expect(first.json().page).toEqual(page(address));

    const alone = await app.inject({ url: address });
    expect(alone.headers['content-security-policy']).toBe('sandbox allow-scripts allow-forms');
    const part = (await app.inject({ url: `${address}?${FILE_PART_QUERY}=0` })).json();
    expect(Buffer.from(part.base64, 'base64').toString()).toBe(html);

    // The app shows links, ticks one item and sends everything back.
    const seen = (await app.inject({ url, headers: iphone })).json();
    expect(seen.page.blocks[0].blocks[0]).toEqual({
      type: 'text',
      id: 'ideas',
      text: `[My \\[ideas\\]](${address}?shown=named)`,
    });
    expect(seen.page.blocks[1].text).toBe(`[HTML](${address}?shown=unnamed)`);
    // The app reads the page of The Boss through its revision.
    const body = { url: `/api/resource-body?key=${url}`, headers: iphone };
    expect((await app.inject(body)).json().body).toEqual(seen);
    seen.page.blocks[2].items[0].state = 'done';
    const ticked = await save({ page: seen.page, expected_revision: seen.page_revision }, iphone);
    expect(ticked.json().page).toEqual(seen.page);
    expect((await app.inject({ url })).json().page).toEqual(page(address, 'done'));
    expect(kept()).toEqual([{ html }]);

    await save({ page: page(local), files: { [local]: await upload('<p>New</p>') } });
    expect(kept()).toEqual([{ html: '<p>New</p>' }]);
    expect((await app.inject({ url: address })).statusCode).toBe(404);

    // The final page of Review keeps its HTML in the same place, for the same agent.
    const final = '<button data-panels="review-new">Review new</button>';
    const file = 'artifacts/final.html';
    const save_final = async (page: object | null) =>
      app.inject({
        method: 'PATCH',
        url: '/api/managers/chief/review-page',
        payload: { page, ...(page && { files: { [file]: await upload(final) } }) },
      });
    // The charts of this page have a second address, so it can show the numbers of another page.
    configure_page_documents();
    configure_manager_resources(clock);
    const visits = database.write((tx) => {
      const { id } = create_measure(
        tx,
        {
          project_id: 'project_other',
          name: 'Visits',
          unit: '',
          origin: 'manual',
          kind: 'period_count',
          timezone: 'UTC',
          period: 'day',
          formula: null,
          source_id: null,
        } as never,
        now,
      );
      return id;
    });
    const write = (delta: number) =>
      database.write((tx) =>
        write_value(
          tx,
          visits,
          {
            request_id: `visits-${delta}`,
            date: '2026-12-25',
            expected_definition_revision: 1,
            basis: 'date',
            operation: 'increment',
            delta,
          } as never,
          CHIEF,
          now,
        ),
      );
    write(12);
    const chart = { type: 'chart', id: 'visits', kind: 'number', measure_id: visits };
    const readings = '/api/managers/chief/review-page/readings';
    const read_charts = async () =>
      (await app.inject({ url: `/api/resource-body?key=${readings}` })).json();
    for (const wrong of [
      { charts: [{ ...chart, manual: { model: 'cumulative_target' } }] },
      { charts: [{ ...chart, id: undefined }] },
      { charts: [{ ...chart, measure_id: 'measure_none' }] },
      { message_to: ['si_nobody'] },
      { actions: [{ ...tell, name: 'review-new' }] },
      { actions: [{ ...tell, to: 'si_nobody' }] },
    ])
      expect((await save_final({ file, ...wrong })).statusCode).toBeGreaterThanOrEqual(400);
    const actions = [{ ...tell, to: manager.id }];
    const saved = (await save_final({ file, actions })).json().page;
    expect(saved).toEqual({
      file: expect.stringMatching(/^\/files\/chief\/filed\/[0-9a-f]{64}\/final\.html$/),
      message_to: ['chief'],
      actions,
      charts: [],
    });
    const none = await read_charts();
    expect(none.body.values).toEqual([]);
    // The preview shows what a save keeps, and saves nothing.
    const unsaved = (
      await app.inject({ method: 'POST', url: readings, payload: { charts: [chart] } })
    ).json();
    expect((await read_charts()).revision).toBe(none.revision);
    const with_chart = (await save_final({ file, actions, charts: [chart] })).json().page;
    expect(unsaved.charts).toEqual(with_chart.charts);
    const shown = await read_charts();
    expect(shown.body.values).toMatchObject([{ measure_id: visits, value: 12 }]);
    expect(unsaved.readings.values).toEqual(shown.body.values);
    write(3);
    const second = await read_charts();
    expect(second.revision).not.toBe(shown.revision);
    expect(second.body.values).toMatchObject([{ value: 15 }]);
    expect((await app.inject({ url: saved.file })).statusCode).toBe(200);
    const press_final = {
      method: 'POST',
      url: '/api/managers/chief/review-page/buttons/tell/press',
      payload: { press_id: 'final' },
    } as const;
    // The User saw this button while its message went to The Boss.
    const to_boss = { ...press_final, payload: { press_id: 'seen', action: tell } };
    expect((await app.inject(to_boss)).json().error.code).toBe('revision_conflict');
    expect((await app.inject(press_final)).json()).toMatchObject({ done: 'Sent' });
    expect(
      database.read((sql) =>
        sql.all('SELECT agent_key FROM agents WHERE conversation_id IS NOT NULL'),
      ),
    ).toEqual([{ agent_key: `manager_${manager.id}` }]);
    await save({ page: null });
    expect(kept()).toEqual([{ html: final }]);
    await save_final(null);
    expect(kept()).toEqual([]);

    // The buttons on a page.
    for (const [wrong, reason] of [
      [{ ...read, name: 'Read it' }, 'lowercase'],
      [{ ...read, label: ' ' }, 'label'],
      [{ ...read, ask: undefined }, '{answer}'],
      [{ ...tell, do: { kind: 'approve' } }, 'do.kind'],
      [{ ...tell, do: { ...tell.do, to: 'chief' } }, 'do.to'],
      [{ ...later, do: { ...later.do, at: '25:00' } }, 'button later'],
      [
        { ...read, do: { ...read.do, ticket: { ...ticket, worker_type: 'none' } } },
        'button read: The task type "none" does not exist.',
      ],
    ] as const) {
      const refused = await save_buttons([wrong]);
      expect(refused.statusCode, reason).toBeGreaterThanOrEqual(400);
      expect(refused.json().error.message).toContain(reason);
    }
    expect((await save_buttons([tell, tell])).json().error.message).toContain('same name');
    expect((await save_buttons([read, later, tell])).json().error).toBeUndefined();

    // Two open windows press at the same moment, each with its own press.
    const both = await Promise.all([
      press('read', 'a', 'fern.org'),
      press('read', 'b', 'fern.org'),
    ]);
    const created = { done: 'Created', what: 'Read fern.org' };
    for (const one of both) expect(one.json()).toEqual(created);
    expect(tickets()).toEqual([{ title: 'Read fern.org', manager_id: manager.id }]);
    // A window joins the press, loses the answer and tries again after the three seconds.
    now += 1;
    await press('read', 'joined', 'fern.org');
    expect(tickets()).toHaveLength(1);
    now += 4;
    expect((await press('read', 'joined', 'fern.org')).json()).toEqual(created);
    expect(tickets()).toHaveLength(1);
    // Another answer is another press, and later the same one is too.
    await press('read', 'c', 'moss.org');
    await press('read', 'd', 'fern.org');
    // The answer of this one was lost, so the page asked again.
    await press('read', 'd', 'fern.org');
    expect(tickets()).toHaveLength(3);
    const repeat = async (name: string, press_id: string, answer?: string) =>
      (
        await app.inject({
          method: 'POST',
          url: `${base.replace('/api', '/restarted')}/buttons/${name}/press`,
          payload: { press_id, answer },
        })
      ).json();
    for (const id of ['a', 'b', 'joined', 'd'])
      expect(await repeat('read', id, 'fern.org')).toEqual(created);
    now += 601;
    expect((await press('read', 'd', 'fern.org')).json()).toEqual(created);
    expect(tickets()).toHaveLength(3);
    expect((await press('read', 'e')).statusCode).toBeGreaterThanOrEqual(400);

    expect((await press('later', 'f')).json()).toEqual({ done: 'Tomorrow 9:00', what: 'Water' });
    await press('later', 'joined-later');
    now += 60;
    await press('later', 'g');
    const planned = () =>
      database.read((sql) => sql.all<{ next_at: number }>('SELECT next_at FROM manager_schedules'));
    expect(planned()).toEqual([{ next_at: Date.parse('2026-12-26T09:00:00Z') / 1000 }]);
    now += 86400;
    expect(await repeat('later', 'f')).toEqual({ done: 'Tomorrow 9:00', what: 'Water' });
    expect(await repeat('later', 'joined-later')).toEqual({ done: 'Tomorrow 9:00', what: 'Water' });
    now -= 86400;
    expect(planned()).toHaveLength(1);
    expect(tickets()).toHaveLength(3);

    // The same label, time and words can start different Workers.
    const requests = () =>
      database.read((sql) =>
        sql.all<{ ticket: string }>('SELECT ticket FROM manager_schedules').map(({ ticket }) => {
          const { project_id, worker_type } = JSON.parse(ticket).input;
          return { project_id, worker_type };
        }),
      );
    for (const change of [{ project_id: 'project_vylo' }, { worker_type: 'coding' }]) {
      const ticket = { ...later.do.ticket, ...change };
      const variant = { ...later, do: { ...later.do, ticket } };
      expect((await save_buttons([variant])).json().error).toBeUndefined();
      now += 4;
      const field = Object.keys(change)[0]!;
      expect((await press('later', field)).json().done).toBe('Tomorrow 9:00');
      expect.soft(requests(), field).toContainEqual({
        project_id: ticket.project_id,
        worker_type: ticket.worker_type,
      });
    }
    expect((await save_buttons([read, later, tell])).json().error).toBeUndefined();
    const schedule_name = 'Button Water the ferns';
    const schedules = () =>
      database.read((sql) =>
        sql.all<{ id: string; name: string; paused_by: string | null }>(
          'SELECT id,name,paused_by FROM manager_schedules ORDER BY name',
        ),
      );
    const original = schedules()[0]!;
    expect(original.name).toBe(schedule_name);
    const switch_run = (on: boolean) =>
      database.write((tx) => control(tx, OWNER, { kind: 'ticket', id: original.id, on }, now));
    switch_run(false);
    const paused = { done: 'Paused', what: 'Water' };
    const before = schedules();
    now += 4;
    expect.soft((await press('later', 'paused')).json(), 'paused press').toEqual(paused);
    expect(schedules()).toEqual(before);

    // A lower number became free after this schedule was created.
    database.write((tx) =>
      tx.run('UPDATE manager_schedules SET name=? WHERE id=?', [schedule_name + ' 4', original.id]),
    );
    const numbered = schedules();
    now += 4;
    expect.soft((await press('later', 'gap')).json(), 'paused after a gap').toEqual(paused);
    expect.soft(schedules(), 'no replacement').toEqual(numbered);
    switch_run(true);
    expect.soft(await repeat('later', 'paused'), 'saved reply after resume').toEqual(paused);
    const active = schedules();
    now += 4;
    expect((await press('later', 'active')).json().done).toBe('Tomorrow 9:00');
    expect(schedules()).toEqual(active);

    expect((await press('tell', 'h')).json()).toMatchObject({ done: 'Sent', opens_chat: true });
    const deliveries = sent.mock.calls.length;
    await press('tell', 'joined-tell');
    now += 5;
    expect(await repeat('tell', 'joined-tell')).toMatchObject({ done: 'Sent', opens_chat: true });
    expect(sent).toHaveBeenCalledTimes(deliveries);
    expect(JSON.stringify(sent.mock.calls.map((call) => call[1]))).toContain(
      'Sum up.\\n\\n(Button: Sum up)',
    );

    // The button changed after the User opened its question. An old app does not say what it showed.
    const press_seen = (press_id: string, action: object) =>
      app.inject({
        method: 'POST',
        url: `${base}/buttons/read/press`,
        payload: { press_id, answer: 'oak.org', action },
      });
    const { ask, ...rest } = read;
    expect((await press_seen('k', { ask, ...rest })).json()).toMatchObject({ done: 'Created' });
    expect((await press_seen('l', { ...read, label: 'Old' })).json().error).toMatchObject({
      code: 'revision_conflict',
      message: expect.stringContaining('This button changed'),
    });
    const renamed = await app.inject({
      method: 'POST',
      url: `${base}/buttons/gone/press`,
      payload: { press_id: 'gone', answer: 'oak.org', action: { ...read, name: 'gone' } },
    });
    expect(renamed.json().error).toMatchObject({
      code: 'revision_conflict',
      message: expect.stringContaining('Copy your answer'),
    });
    // The repeat of a press that worked still gets its answer.
    expect((await press_seen('k', { ...read, label: 'Old' })).json()).toMatchObject({
      done: 'Created',
    });
    expect(tickets()).toHaveLength(4);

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
    expect(tickets()).toHaveLength(4);

    // Things that buttons name go away. The page still saves, whatever the order of the fields.
    const other = database.write((tx) =>
      create_manager(tx, { title: 'Moss', project_id: 'project_other', clock }),
    );
    const machine_id = 'machine_shed';
    database.write((tx) =>
      tx.run(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) SELECT ?,'Shed',icon,color,0 FROM machines WHERE is_home=1",
        [machine_id],
      ),
    );
    const naming = (name: string, extra: object) => ({
      name,
      label: name,
      do: {
        kind: 'create_ticket',
        ticket: { title: 'Rake', brief: 'All', worker_type: 'coding', ...extra },
      },
    });
    const gone = [
      [naming('kind', { worker_type: 'exploration' }), 'The task type "exploration" does not'],
      [naming('place', { machine_id }), 'The machine "Shed" was removed.'],
      [naming('holder', { manager: { kind: 'manager', id: other.id } }), '"Moss" is archived.'],
      [naming('job', { project_id: 'project_none' }), 'The project "project_none" does not'],
      [naming('wait', { blocked_by_ticket_ids: ['t_none'] }), 'The blocking task "t_none" does'],
      [naming('login', { employee_account_id: 'none' }), 'The account "none" does not'],
      [
        naming('brain', { employee_backend: 'codex', employee_launch_model: 'fern-1' }),
        'The model "Fern 1" is disabled.',
      ],
    ] as const;
    const old = gone.map(([action]) => action);
    const final_actions = [{ ...tell, to: other.id }, gone[0][0]];
    expect((await save_final({ file, actions: final_actions })).json().error).toBeUndefined();
    database.write((tx) => {
      const { page } = tx.get<{ page: string }>('SELECT page FROM managers WHERE id=?', [
        manager.id,
      ])!;
      const saved = JSON.parse(page);
      saved.blocks[0].actions = old;
      tx.run('UPDATE managers SET page=? WHERE id=?', [JSON.stringify(saved), manager.id]);
      tx.run('UPDATE machines SET removed_at_ms=1 WHERE machine_id=?', [machine_id]);
      tx.run('UPDATE managers SET archived_at=1,settled=1 WHERE id=?', [other.id]);
      tx.run("INSERT INTO backend_model_enablement VALUES('codex','fern-1',0)");
      delete_definition(tx, 'exploration');
    });
    database.read(load_worker_runtime_definitions);
    const reversed = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reversed)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([key, one]) => [key, reversed(one)]),
            )
          : value;
    const again = (await save_buttons(reversed(old) as object[])).json();
    expect(again.error).toBeUndefined();
    expect(again.page.blocks[0].actions).toEqual(old);
    for (const [action, reason] of gone) {
      const changed = await save_buttons([{ ...action, label: 'New' }]);
      expect(changed.json().error.message).toContain(`button ${action.name}: `);
      expect(changed.json().error.message).toContain(reason);
      const pressed = (await press(action.name, action.name)).json().error.message;
      expect(pressed).toContain(reason);
      expect(pressed).toMatch(/\. Ask the Manager "Garden" to repair the button\.$/);
    }
    expect(tickets()).toHaveLength(4);
    const kept_final = await save_final({ file, actions: reversed(final_actions) });
    expect(kept_final.json().page.actions).toEqual(final_actions);
    const moved = await save_final({ file, actions: [{ ...gone[0][0], to: manager.id }] });
    expect(moved.json().error.message).toContain('button kind: The task type');
    const to_archived = await app.inject({ ...press_final, payload: { press_id: 'archived' } });
    expect(to_archived.json().error.message).toBe(
      'This button does not work now. The Manager "Moss" is archived. Ask The Boss to repair the button.',
    );
  } finally {
    await app.close();
  }
});
