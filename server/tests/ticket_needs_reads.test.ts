// Distinct risk: the list reads join need words, scope and paging in the route. A page cut before
// need filtering, a done Ticket counted as waiting, or a lost not_shown count each mislead every
// agent that reads them. Hand-written navigation records pin each Ticket's facts; no conversation.
// The live list case runs on real reader threads. A list there could miss a write that was just
// answered, lose the words of a refusal, or never answer again after
// the pause for the database log. The other cases run the same read on the main line.
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { checkpointDatabase } from '../core/database/index.ts';
import { DatabaseReaders } from '../database_readers/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes as tickets } from '../tickets/routes.ts';
import { routes as managers } from '../managers/routes.ts';
import { create, fixture, fixture_path, manager } from './ticket_fixture.ts';
import { TicketListResources } from '../tickets/list_resources.ts';
import { routes as versions } from '../resource_versions/routes.ts';
import { month_edges } from '../wrapped/logic/months.ts';
import { first_message_at } from '../wrapped/pages.ts';
import { read_runs, read_sent_back } from '../wrapped/record.ts';
import type { FastifyRequest } from 'fastify';
import type { ReadSql, SqlValue } from '../core/database/contracts.ts';
import { list_ticket_summaries } from '../tickets/views.ts';
import type { TicketListRequest } from '../tickets/list_read.ts';

const owner = { kind: 'owner', id: 'owner' };
async function setup(on_readers = false) {
  const database = fixture();
  const readers = on_readers
    ? new DatabaseReaders(fixture_path(database), () => checkpointDatabase(database, 'PASSIVE'))
    : undefined;
  await readers?.start();
  const held = manager(database, 'Held work');
  manager(database, 'Settled work');
  database.write((tx) => tx.run("UPDATE managers SET settled=1 WHERE title='Settled work'"));
  const facts: Record<string, Record<string, unknown>> = {
    approve: { machine_id: 'other', ticket_status: 'awaiting_approval', updated_at: 90 },
    parked: { blocked: true, ticket_status: 'awaiting_approval', updated_at: 100 },
    working: { machine_id: 'other', ticket_status: 'agent_owned', updated_at: 300 },
    ready_old: { ticket_status: 'empty', updated_at: 200 },
    ready_new: { blocked: undefined, ticket_status: 'empty', updated_at: 400 },
    backlog: { ticket_status: 'awaiting_approval', is_backlogged: true, updated_at: 500 },
    done: {
      ticket_status: 'awaiting_approval',
      terminal: true,
      stage: 'done',
      created_at: 400,
      updated_at: 800,
    },
    both: {
      ticket_status: 'empty',
      stage: 'done',
      is_backlogged: true,
      terminal: true,
      created_at: 450,
      updated_at: 700,
    },
  };
  const ids: Record<string, string> = {};
  for (const [name, value] of Object.entries(facts)) {
    const ticket = create(database, { title: name, manager_id: held });
    ids[name] = ticket.id;
    database.write((tx) =>
      tx.run("INSERT OR REPLACE INTO navigation_records VALUES ('ticket',?,?)", [
        ticket.id,
        JSON.stringify({
          title: name,
          worker_type: 'coding',
          stage: 'needs_brief',
          manager_kind: 'manager',
          manager_id: held,
          ceiling_holder: owner,
          is_backlogged: false,
          terminal: false,
          machine_id: 'mac',
          blocked: false,
          stage_ownership: 'worker',
          created_at: value.updated_at,
          ...value,
        }),
      ]),
    );
    // The list picks its Tickets from these columns, as the real record copies them.
    database.write((tx) =>
      tx.run('UPDATE tickets SET stage=COALESCE(?,stage),is_backlogged=?,created_at=? WHERE id=?', [
        value.stage === undefined ? null : String(value.stage),
        Number(value.is_backlogged ?? false),
        Number(value.created_at ?? value.updated_at),
        ticket.id,
      ]),
    );
  }
  // The earlier completion got a later edit. Neither creation nor update order is correct.
  database.write((tx) => {
    tx.run('UPDATE tickets SET done_at=500 WHERE id=?', [ids.done!]);
    tx.run('UPDATE tickets SET done_at=550 WHERE id=?', [ids.both!]);
  });
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  const hiddenList = '/api/tickets?detail=summary&limit=1';
  for (const routes of [tickets, managers, versions])
    registerArea(
      app,
      { prefix: '/api', routes },
      {
        database,
        readers,
        config,
        clock: buildClock(config),
        allowsResourceKey: (key) => key !== hiddenList,
      },
    );
  if (readers) app.addHook('onClose', () => readers.close());
  await app.ready();
  const get = async (path: string) => (await app.inject(`/api${path}`)).json();
  const names = (body: { tickets: { id: string; needs: string }[] }) =>
    body.tickets.map((row) => `${Object.keys(ids).find((k) => ids[k] === row.id)}:${row.needs}`);
  return { app, database, readers, held, ids, get, names, hiddenList };
}

// Distinct risk: a list reads only the Tickets that its index filter picks. A filter that drops a
// broken, Chief-held or paused Ticket hides work without an error. So every list and count must
// equal the same choice made here, from one read of all Tickets.
type Listed = { id: string; stage: string; is_backlogged: boolean; integrity_error?: unknown };
type Placed = Listed & { manager?: { kind: string }; manager_kind?: string };
const is_done = (row: Listed) => row.stage === 'done';
const is_broken = (row: Listed) => 'integrity_error' in row;
/** Broken Tickets, Tickets that Chief holds, and equal completion dates. */
function add_awkward_tickets(f: Awaited<ReturnType<typeof setup>>) {
  const add = (name: string, held: boolean, stage: string, backlog: boolean, broken: boolean) => {
    const { id } = create(f.database, { title: name, ...(held ? { manager_id: f.held } : {}) });
    f.ids[name] = id;
    const placed = {
      stage,
      is_backlogged: backlog,
      created_at: 600,
      manager_kind: held ? 'manager' : 'chief',
      manager_id: held ? f.held : null,
    };
    const facts = broken
      ? { ticket_status: 'errored', integrity_error: { reason: 'broken' } }
      : { ticket_status: 'empty', terminal: stage === 'done', ceiling_holder: owner };
    f.database.write((tx) => {
      tx.run(
        'UPDATE tickets SET stage=?,is_backlogged=?,created_at=600,done_at=?,integrity_error_reason=? WHERE id=?',
        [stage, Number(backlog), stage === 'done' ? 550 : null, broken ? 'broken' : null, id],
      );
      tx.run("INSERT OR REPLACE INTO navigation_records VALUES ('ticket',?,?)", [
        id,
        JSON.stringify({
          title: name,
          worker_type: 'coding',
          updated_at: 650,
          ...placed,
          ...facts,
        }),
      ]);
    });
  };
  for (const held of [true, false])
    for (const stage of ['needs_what_changes', 'done'])
      for (const backlog of [true, false])
        for (const broken of [true, false])
          add([held, stage, backlog, broken].join(), held, stage, backlog, broken);
}
/** The steps that SQLite takes for each statement of one read. */
function plans(sql: ReadSql, read: (sql: ReadSql) => unknown): string[] {
  const steps: string[] = [];
  const explain = (text: string, params?: readonly SqlValue[]) =>
    steps.push(
      ...sql
        .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${text}`, params as SqlValue[])
        .map((row) => row.detail),
    );
  read({
    ...sql,
    all: (text: string, params?: SqlValue[]) => (explain(text, params), sql.all(text, params)),
    get: (text: string, params?: SqlValue[]) => (explain(text, params), sql.get(text, params)),
  } as ReadSql);
  return steps;
}
const holders = (held: string): [string, (row: Placed) => boolean][] => {
  const kind = (row: Placed) => row.manager?.kind ?? row.manager_kind;
  return [
    ['', () => true],
    ['&manager_kind=chief', (row) => kind(row) === 'chief'],
    [`&manager_kind=manager&manager_id=${held}`, (row) => kind(row) === 'manager'],
  ];
};

// Reader threads start here, and that takes seconds on a busy computer.
test('the live list orders by need, pages after need filtering, and counts what it hides', async () => {
  const f = await setup(true);
  try {
    const live = await f.get('/tickets?detail=summary&scope=live');
    expect(f.names(live)).toEqual([
      'approve:owner_approval',
      'working:working',
      'ready_new:ready',
      'ready_old:ready',
      'parked:blocked',
    ]);
    expect(live.tickets.at(-1)).toMatchObject({ ceiling_holder: owner, blocked: true });

    // The unblocked filter excludes both a parked proposal and missing blocker data.
    const mac = '/tickets?detail=summary&scope=live&machine_id=mac';
    expect(f.names(await f.get(mac))).toEqual([
      'ready_new:ready',
      'ready_old:ready',
      'parked:blocked',
    ]);
    const available = await f.get(`${mac}&unblocked=true&limit=1`);
    expect(f.names(available)).toEqual(['ready_old:ready']);
    expect(available.page.match_count).toBe(1);
    expect(live.page.not_shown).toEqual({ backlog: 1, done: 2 });

    // The workspace must keep completion order and see a claim made after its first read.
    const workspace = () => f.get(`/managers/${f.held}/workspace`);
    const first = await workspace();
    expect(first.tickets.slice(-2)).toMatchObject([
      { id: f.ids.both, activity_at: 550, is_backlogged: true },
      { id: f.ids.done, activity_at: 500, gating_field: null, stage_reviewers: {} },
    ]);

    // The CLI self-read uses a separate route. Summary-only coverage cannot prove that
    // this boundary includes live state when a claim remains out after its turn stops.
    f.database.write((tx) =>
      tx.run(
        "UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=? AND state!='closed'",
        [f.ids.working!],
      ),
    );
    const self = await f.get(`/tickets/${f.ids.working}/worker-self`);
    expect(self).toMatchObject({
      ticket_status: 'agent_owned',
      agent_state: 'idle',
      needs: 'working',
    });
    const changed = await workspace();
    expect(changed.tickets).toHaveLength(first.tickets.length);
    expect(changed.tickets).toContainEqual(
      expect.objectContaining({
        id: f.ids.working,
        ticket_status: self.ticket_status,
        gating_field: 'what_changes',
      }),
    );
    expect(live.tickets.find((row: { id: string }) => row.id === f.ids.working)).toMatchObject({
      ticket_status: 'agent_owned',
      agent_state: 'idle',
    });

    const ready = await f.get('/tickets?detail=summary&needs=ready&limit=1');
    expect(f.names(ready)).toEqual(['ready_new:ready']);
    expect(ready.page).toMatchObject({ match_count: 2, next_offset: 1 });

    // A hidden Ticket counts only when the needs filter would show it.
    const hidden = await f.get('/tickets?detail=summary&needs=backlog');
    expect(hidden.tickets).toEqual([]);
    expect(hidden.page.not_shown).toEqual({ backlog: 1, done: 0 });

    const done = await f.get('/tickets?detail=summary&scope=done');
    expect(f.names(done)).toEqual(['both:done', 'done:done']);
    expect(done.tickets).toMatchObject([{ is_backlogged: true }, { awaiting_approval: false }]);
    expect(done.page.not_shown).toBeUndefined();
    const backlog = await f.get('/tickets?detail=summary&scope=backlog');
    expect(f.names(backlog)).toEqual(['backlog:backlog']);

    // Search reads the stored field values, here the brief every fixture Ticket shares.
    const found = await f.get('/tickets?detail=summary&scope=all&needs=done&search=agreed%20brief');
    expect(f.names(found)).toEqual(['both:done', 'done:done']);

    const mixed = await f.app.inject('/api/tickets?detail=summary&scope=all&is_backlogged=true');
    expect(mixed.statusCode).toBe(400);

    const bad = await f.app.inject('/api/tickets?detail=summary&needs=waiting');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.detail).toMatchObject({
      needs: 'waiting',
      allowed: expect.arrayContaining(['owner_approval', 'done']),
    });

    // Each read sees the write before it, also while the log pauses the readers.
    const titles = async (query: string) =>
      (await f.get(`/tickets?detail=${query}`)).tickets.map((row: { title: string }) => row.title);
    const { stage } = f.database.read((sql) =>
      sql.get<{ stage: string }>('SELECT stage FROM tickets WHERE id=?', [f.ids.approve!]),
    )!;
    const list = '/api/tickets?detail=summary&is_backlogged=false&manager_id=' + f.held;
    const titleKey = '/api/tickets/' + f.ids.approve + '/title';
    const keys = [list, titleKey, '/api/tickets?detail=full', f.hiddenList, list];
    let previous: string | undefined;
    for (const title of ['first pear', 'second pear', 'third pear']) {
      f.database.write((tx) => {
        tx.run('UPDATE tickets SET title=? WHERE id=?', [title, f.ids.approve!]);
        tx.run(
          "UPDATE navigation_records SET value=json_set(value,'$.title',?) WHERE kind='ticket' AND id=?",
          [title, f.ids.approve!],
        );
      });
      const paused = f.readers!.leave_log_gap(0);
      expect(await titles(`full&stage=${stage}`)).toContain(title);
      expect(await titles('summary&scope=all&needs=errored')).toEqual([]);
      await paused;
      // The list and the main thread must share the body's epoch and see the last save.
      const check = await f.get(
        '/resource-versions?keys=' + encodeURIComponent(JSON.stringify(keys)),
      );
      const body = await f.get('/resource-body?key=' + encodeURIComponent(list));
      expect(check).toEqual({
        epoch: body.epoch,
        resources: [
          { key: list, revision: body.revision },
          { key: titleKey, revision: expect.any(String) },
          { key: keys[2], revision: null },
          { key: f.hiddenList, revision: null },
        ],
      });
      expect(body.revision).not.toBe(previous);
      previous = body.revision;
    }
    // Distinct risk: the answers stay right when SQLite reads every Ticket or every summary for
    // one list, and only the live server gets slow. The plan is the one place that shows it.
    for (const scope of ['live', 'all'] as const)
      for (const manager of [null, { kind: 'manager', id: f.held } as const]) {
        const filters = { manager, scope, machine_id: null, unblocked: false, needs: [] };
        const rest = { stages: [], excluded_stages: [], worker_types: [] };
        const planned = (search: string | null) =>
          f.database.read((sql) =>
            plans(sql, (seen) =>
              list_ticket_summaries(seen, { ...filters, ...rest, search }, null, null),
            ),
          );
        const steps = [...planned(null), ...planned('agreed')];
        // In the index, a long search with repeated words held the server for up to 27 seconds.
        expect(planned('the '.repeat(51)).join()).not.toContain('ticket_search');
        const reads = steps.filter(
          (step) =>
            !/^(USE TEMP B-TREE|LIST SUBQUERY|CORRELATED SCALAR SUBQUERY|CREATE BLOOM FILTER)/.test(
              step,
            ),
        );
        expect(reads.filter((step) => step.startsWith('SCAN ticket_search '))).toHaveLength(1);
        for (const step of reads)
          expect(step).toMatch(
            /^(SCAN|SEARCH) t USING COVERING INDEX idx_tickets_list|^SEARCH ([hpr]|a|managers) USING INDEX sqlite_autoindex_|^SCAN ticket_search VIRTUAL TABLE|^SEARCH ticket_search_documents USING INTEGER PRIMARY KEY/,
          );
      }

    // Risk: the reader of the months ends its thread after each read. The next month, or one that waits
    // for the pause of the database log, then never gets its count.
    const count = async (month: string) =>
      JSON.parse(`${await f.readers!.run('wrapped_month', { month, zone: 'UTC' }, 'month')}`);
    const counts = Promise.all(['2026-02', '2026-01'].map(count));
    await f.readers!.leave_log_gap(0);
    expect((await counts).map(({ facts }) => facts.month)).toEqual(['2026-02', '2026-01']);

    // The same risk: without the date index, a month of Wrapped reads the prompts of all time.
    const edges = month_edges('2026-01', 'UTC');
    for (const read of [read_runs, read_sent_back, first_message_at])
      expect(f.database.read((sql) => plans(sql, (seen) => read(seen, edges))).join()).toContain(
        'INDEX work_turn_dates',
      );

    add_awkward_tickets(f);
    const read = (scope: string) => f.get(`/tickets?detail=summary&limit=100&scope=${scope}`);
    const every: Placed[] = (await read('all')).tickets;
    expect(every.slice(0, 2)).toMatchObject([{ needs: 'owner_approval' }, { needs: 'errored' }]);
    expect(every).toHaveLength(24);
    for (const [holder, holds] of holders(f.held)) {
      const all = every.filter(holds);
      const shown = (scope: string) =>
        all.filter((row) =>
          is_broken(row)
            ? scope === 'live'
            : scope === (is_done(row) ? 'done' : row.is_backlogged ? 'backlog' : 'live'),
        );
      // The type filter matches every Ticket. It makes the server count from each summary.
      for (const plain of ['', '&worker_type=coding']) {
        for (const scope of ['live', 'backlog', 'done'])
          expect((await read(scope + holder + plain)).tickets, scope + holder).toEqual(
            shown(scope),
          );
        expect((await read(`live${holder}${plain}`)).page.not_shown, holder).toEqual({
          backlog: shown('backlog').length,
          done: shown('done').length,
        });
      }
    }

    // Distinct risk: a write leaves the text index unlike the Ticket, and a search then misses the
    // Ticket without an error. So each search must equal a plain read of the stored text.
    const long = 'the plot and '.repeat(20);
    f.database.write((tx) => {
      const set = (name: string, column: string, value: string) =>
        tx.run(`UPDATE tickets SET ${column}=? WHERE id=?`, [value, f.ids[name]!]);
      set('approve', 'recap', 'Fähre "nine" 40% \\ row');
      set(
        'working',
        'pending_proposal',
        JSON.stringify({
          field: 'what_changes',
          body: 'Zinnia\nplan',
          proposed_by: 'x',
          created_at: 1,
        }),
      );
      set('done', 'recap', long.toUpperCase());
      set('ready_old', 'field_values', JSON.stringify({ brief: 'Larch', what_changes: 'Ash' }));
      set('ready_new', 'title', 'Zinnia bed');
      tx.run(
        "UPDATE navigation_records SET value=json_set(value,'$.title','Zinnia bed') WHERE id=?",
        [f.ids.ready_new!],
      );
      set('true,done,true,true', 'field_values', '{"brief":');
      tx.run('DELETE FROM tickets WHERE id=?', [f.ids['false,done,false,false']!]);
    });
    // SQLite gives a new Ticket the index place of the deleted one.
    f.ids.after = create(f.database, { title: 'after' }).id;
    f.database.write((tx) =>
      tx.run("INSERT INTO navigation_records VALUES ('ticket',?,?)", [
        f.ids.after!,
        JSON.stringify({ title: 'after', worker_type: 'coding', stage: 'needs_what_changes' }),
      ]),
    );
    type Stored = Record<'id' | 'title' | 'recap' | 'field_values' | 'pending_proposal', string>;
    const stored = f.database.read((sql) =>
      sql.all<Stored>('SELECT * FROM tickets WHERE integrity_error_reason IS NULL'),
    );
    const texts = new Map(
      stored.map((row) => [
        row.id,
        [
          row.title,
          row.recap,
          ...Object.values(JSON.parse(row.field_values)),
          JSON.parse(row.pending_proposal ?? '{"body":""}').body,
        ].join('\n'),
      ]),
    );
    const all: Placed[] = (await read('all')).tickets;
    const stale = 'false,done,false,false';
    const searches = ['FÄHRE "Nine" 40% \\', 'zinnia', 'innia\nPlan', 'agreed brief', 'integrity'];
    // The index does not answer a search that is short, long, or holds a line break.
    for (const search of [...searches, '"brief"', stale, 'ag', 'Z', 'larch\nash', long]) {
      const found: Placed[] = (await read(`all&search=${encodeURIComponent(search)}`)).tickets;
      expect(found, search).toEqual(
        all.filter((row) =>
          (texts.get(row.id) ?? JSON.stringify(row)).toLowerCase().includes(search.toLowerCase()),
        ),
      );
      expect(found.length > 0, search).toBe(!['"brief"', stale].includes(search));
    }

    // The line drops a read whose caller left. A stop refuses each read that waits, so it takes as
    // long as the one that runs. A read of one Ticket without detail=full ends at once: it ran.
    const wait = (gone?: AbortSignal) =>
      f
        .readers!.run(
          'ticket_list',
          { level: 'summary', id: 'none' } as TicketListRequest,
          'long',
          gone,
        )
        .catch((error: { code: string }) => error.code);
    const line = [wait(), wait(AbortSignal.abort()), wait()];
    expect(await Promise.all(line)).toEqual(['validation', 'caller_left', 'validation']);
    const stopped = [wait(), wait(), wait()];
    f.readers!.seal();
    expect(await Promise.all(stopped)).toEqual([
      'validation',
      'server_stopping',
      'server_stopping',
    ]);
    const late = await f.app.inject('/api/tickets?detail=summary&scope=all&search=brief');
    expect(late.statusCode).toBe(503);
    expect(late.json().error.message).toContain('Try again when the server is back');
  } finally {
    await f.app.close();
  }
}, 30_000);

// Distinct risk: the installed iPhone app cannot change with the server. Its three exact list
// requests must keep their filters and use completion order only for Done. The phone reads the same lists as
// versioned resources, so a provider that filters or annotates differently shows other Tickets.
test('the iPhone and older CLI list requests without scope or needs keep the flag behaviour', async () => {
  const f = await setup();
  try {
    const base = `/tickets?detail=summary&limit=30&offset=0`;
    const holder = `manager_kind=manager&manager_id=${f.held}`;
    const active = await f.get(`${base}&is_backlogged=false&${holder}`);
    expect(f.names(active)).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'working:working',
      'ready_new:ready',
    ]);
    expect(active.page.not_shown).toBeUndefined();
    const backlog = await f.get(`${base}&is_backlogged=true&${holder}`);
    expect(f.names(backlog)).toEqual(['backlog:backlog']);
    expect(active.tickets.map((row: { activity_at: number }) => row.activity_at)).toEqual([
      90, 100, 200, 300, 400,
    ]);
    expect(backlog.tickets[0].activity_at).toBe(500);
    const done = await f.get(`${base}&include_terminal=true&stage=done&${holder}`);
    expect(f.names(done)).toEqual(['both:done', 'done:done']);
    expect(done.tickets.map((row: { activity_at: number }) => row.activity_at)).toEqual([550, 500]);
    // Older callers do not search the text of a stage that the workflow no longer declares.
    f.database.write((tx) =>
      tx.run('UPDATE tickets SET field_values=? WHERE id=?', [
        JSON.stringify({ brief: 'Larch', old_stage: 'Firethorn' }),
        f.ids.ready_old!,
      ]),
    );
    const searched = async (text: string) => f.names(await f.get(`${base}&search=${text}`));
    expect(await searched('larc')).toEqual(['ready_old:ready']);
    expect(await searched('firethorn')).toEqual([]);
    // An older panels CLI sends these.
    expect(f.names(await f.get(`${base}&active=true`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'working:working',
      'ready_new:ready',
    ]);
    expect(f.names(await f.get(`${base}&ticket_status=awaiting_approval`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'backlog:backlog',
    ]);
    expect(f.names(await f.get(`${base}&exclude_ticket_status=agent_owned`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'ready_new:ready',
      'backlog:backlog',
    ]);
    expect((await f.app.inject(`/api${base}&active=true&is_backlogged=true`)).statusCode).toBe(400);
    expect((await f.app.inject(`/api${base}&active=true&scope=live`)).statusCode).toBe(400);
    const resources = new TicketListResources();
    const capture = (key: string) =>
      f.database.read((sql) => resources.capture(sql, {} as FastifyRequest, key)?.read() ?? null);
    for (const filter of [
      'is_backlogged=false',
      'is_backlogged=true',
      'include_terminal=true&stage=done',
    ])
      for (const key of [
        `/api${base}&${filter}&${holder}`,
        `/api/tickets?detail=summary&limit=2&offset=1&${filter}&${holder}`,
        `/api${base}&${filter}&manager_kind=chief`,
      ]) {
        const body = capture(key);
        expect(body, key).not.toBeNull();
        expect(JSON.parse(JSON.stringify(body)), key).toEqual((await f.app.inject(key)).json());
      }
    for (const key of [
      '/api/tickets?detail=summary&scope=live',
      '/api/tickets?detail=summary&stage=done',
      '/api/tickets?detail=summary&manager_kind=manager',
      '/api/tickets?detail=summary&manager_kind=chief&manager_id=other',
      '/api/tickets?detail=full',
    ])
      expect(capture(key), key).toBeNull();

    add_awkward_tickets(f);
    const every: Placed[] = (await f.get('/tickets?detail=summary&limit=100&include_terminal=true'))
      .tickets;
    expect(every).toHaveLength(24);
    // Open Tickets come first, by creation. Done ones follow, newest first, then by creation.
    const place = (row: Placed) => {
      const { done_at, created_at } = f.database.read((sql) =>
        sql.get<{ done_at: number | null; created_at: number }>(
          'SELECT done_at,created_at FROM tickets WHERE id=?',
          [row.id],
        ),
      )!;
      return [done_at === null ? 0 : 1, -(done_at ?? 0), created_at] as const;
    };
    const ordered = [...every].sort((a, b) => {
      const [x, y] = [place(a), place(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.id < b.id ? -1 : 1);
    });
    expect(every.map((row) => row.id)).toEqual(ordered.map((row) => row.id));
    const flags: [string, (row: Placed) => boolean][] = [
      ['', (row) => is_broken(row) || !is_done(row)],
      ['&is_backlogged=false', (row) => is_broken(row) || (!is_done(row) && !row.is_backlogged)],
      ['&is_backlogged=true', (row) => is_broken(row) || (!is_done(row) && row.is_backlogged)],
      ['&include_terminal=true&stage=done', (row) => is_broken(row) || is_done(row)],
      ['&include_terminal=true&is_backlogged=true', (row) => is_broken(row) || row.is_backlogged],
      ['&active=true', (row) => !row.is_backlogged && (is_broken(row) || !is_done(row))],
    ];
    for (const [holder, holds] of holders(f.held))
      for (const [flag, shows] of flags) {
        const rows = every.filter((row) => holds(row) && shows(row)).map((row) => row.id);
        for (const offset of [0, 3]) {
          const got = await f.get(
            `/tickets?detail=summary&limit=4&offset=${offset}${flag}${holder}`,
          );
          expect(
            got.tickets.map((row: Placed) => row.id),
            flag + holder,
          ).toEqual(rows.slice(offset, offset + 4));
          expect(got.page.match_count, flag + holder).toBe(rows.length);
        }
      }
  } finally {
    await f.app.close();
  }
});

test('Manager reads count needs over every Ticket and leave done and backlog out of waiting words', async () => {
  const f = await setup();
  try {
    const list = await f.get('/managers?detail=summary&settled=false');
    expect(list.managers).toHaveLength(1);
    expect(list.managers[0].ticket_needs).toEqual({
      owner_approval: 1,
      blocked: 1,
      working: 1,
      ready: 2,
      backlog: 1,
      done: 2,
    });
    expect(list.managers[0].ticket_rollup).toBeUndefined();
    expect(list.page.not_shown).toEqual({ settled: 1 });
    const one = await f.get(`/managers?detail=full&id=${f.held}`);
    expect(one).toMatchObject({ ticket_needs: list.managers[0].ticket_needs });
  } finally {
    await f.app.close();
  }
});
