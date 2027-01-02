import { CODING_PACKAGE } from './coding/package.ts';
import { publish_to_list, read_listed } from './list_client.ts';
import { parse_package } from './logic/package.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Sqlite from 'better-sqlite3';
import Fastify, { type InjectOptions } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { forget_senders, respond, type PackageDatabase } from '../../package_list/service.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { ownerRoot } from '../files/managed_files.ts';
import { claim_notice_submission } from '../needs/data.ts';
import { listProjects } from '../projects/data/index.ts';
import {
  create_manager,
  delete_manager_rows,
  read_unwritten_frame,
  update_manager,
} from '../managers/data.ts';
import { manager_agent_key } from '../managers/supervisors.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { OWNER } from '../core/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import { ticket_detail } from '../tickets/views.ts';
import { create, fixture, fixture_path, now, worker } from '../tests/ticket_fixture.ts';
import { routes as worker_settings } from '../worker_settings/routes.ts';
import { initialize_worker_settings } from '../worker_settings/startup.ts';
import { PACKAGE_MAX_BYTES } from './logic/limits.ts';
import { routes as managers } from '../managers/routes.ts';
import { routes } from './routes.ts';

const LIST = 'https://packages.example';
const clock = new TestClock(new Date(now * 1000).toISOString());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function list_service() {
  const sqlite = new Sqlite(':memory:');
  sqlite.exec(readFileSync(new URL('../../package_list/schema.sql', import.meta.url), 'utf8'));
  const prepare = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => prepare(sql, bound),
    first: async <Row>() => (sqlite.prepare(sql).get(...values) as Row | undefined) ?? null,
    all: async <Row>() => ({ results: sqlite.prepare(sql).all(...values) as Row[] }),
    run: async () => sqlite.prepare(sql).run(...values),
  });
  const database: PackageDatabase = { prepare };
  const online = { now: Date.parse('2026-12-22T10:00:00Z'), up: true, answers: true, reads: 0 };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!online.up) throw new Error('offline');
    if (url.endsWith('/packages')) online.reads++;
    const response = await respond(new Request(url, init), database, online.now);
    if (!online.answers) throw new Error('timed out');
    return response;
  });
  return { database, online, sqlite };
}

test('a Manager becomes a package, and another person gets it beside their own types', async () => {
  const service = list_service();
  const database = fixture();
  const db_path = fixture_path(database);
  database.write((tx) => {
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary','medium')",
    );
    seed_card(tx, HOME_MACHINE_ID, 'codex', {
      installed: true,
      available_models: [{ model_id: 'sample-primary' }],
    });
  });
  const look = {
    avatar: { character: 'orbit', eyes: 'joy' },
    colour: 'colour-14',
  } as const;
  const author = database.write((tx) => {
    const { id } = create_manager(tx, { title: 'Private name', project_id: 'project_vylo', clock });
    return update_manager(tx, id, { edits: {}, clock, ...look }).id;
  });
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: db_path,
  });
  for (const area of [routes, worker_settings, managers])
    registerArea(app, { prefix: '/api', routes: area }, { database, config, clock });
  const call = async (method: InjectOptions['method'], url: string, payload?: object, as = {}) => {
    const response = await app.inject({ method, url: '/api' + url, payload, headers: as });
    return { status: response.statusCode, body: response.json() };
  };
  const agent = (agent_key: string, conversation_id: string) => {
    database.write((tx) => {
      tx.run(
        "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES(?,'codex','sample-primary','/synthetic','full',?)",
        [conversation_id, now],
      );
      tx.run(
        'INSERT INTO agents(agent_key,conversation_id) VALUES(?,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id',
        [agent_key, conversation_id],
      );
    });
    return launch_headers(database, conversation_id);
  };
  const manager = agent(manager_agent_key(author), 'c_author');
  const own = `/managers/${author}/package`;
  try {
    const local = (await call('GET', '/packages')).body;
    expect(local).toMatchObject({ list_enabled: false, list_error: null });
    expect(local.packages.map((entry: { id: string }) => entry.id)).toContain('coding');
    expect(service.online.reads).toBe(0);
    expect((await call('GET', own)).body.list_enabled).toBe(false);
    config.package_list_url = loadConfig(undefined, {
      REGULAR_STAFF_PACKAGE_LIST_URL: LIST,
    }).package_list_url;
    const localCoding = (await call('GET', '/worker-types/coding')).body;
    const coding = structuredClone(localCoding);
    delete coding.profile.default_account_id;
    const research = (await call('GET', '/worker-types/research')).body;
    delete research.profile.default_account_id;
    const question = 'Does each day have one main thing?';
    const structure = [
      { id: 'route', label: 'Route', kind: 'text', guidance: 'Name each stop.' },
      { id: 'days', label: 'Days', kind: 'number', guidance: 'Count the days.' },
    ];
    const design = { layout: ['days', 'route'] };
    const trip = {
      ...coding,
      label: 'Trip',
      guidance: 'Use `coding` for a trip and `research` for a question.',
      stages: coding.stages.map((stage: object, index: number) =>
        index === 0
          ? { ...stage, review_questions: [question] }
          : index === 1
            ? { ...stage, structure, design }
            : stage,
      ),
      profile: { ...coding.profile, default_backend: 'claude', default_model: 'not-here' },
    };
    const text = {
      title: 'Trips',
      line: 'Plans a trip, day by day.',
      how_it_works: 'Finds the route and plans each day.',
      responsible_for: 'The dates and the route.',
      instructions: [{ title: 'How I plan', path: 'rules/planning.md', text: 'Use `coding`.' }],
      questions: ['Where do you want to go?'],
      ticket_types: [
        { line: 'Takes a trip to a full plan.', definition: trip },
        { line: 'Answers a question.', definition: research },
      ],
    };

    const custom = {
      ...trip,
      stages: [
        { ...trip.stages[0], structure, design: { html: 'a'.repeat(64) } },
        ...trip.stages.slice(1),
      ],
    };
    const refused = async (change: object) =>
      (await call('PUT', own, { ...text, ...change }, manager)).body.error.message;
    expect(await refused({ ticket_types: [{ line: 'A', definition: custom }] })).toContain(
      'remove the custom HTML design from the stage "Brief" to keep its proposal parts and use the standard card',
    );
    const command = {
      text: 'touch x',
      time_limit_seconds: 5,
      secret_names: [],
      safe_to_rerun: true,
    };
    const runs = {
      ...trip,
      stages: trip.stages.map((stage: object, index: number) =>
        index === 1 ? { ...stage, ownership_mode: 'command', command } : stage,
      ),
    };
    expect(await refused({ ticket_types: [{ line: 'A', definition: runs }] })).toContain(
      'cannot use the part "command" of a ready Manager, in the Worker type "Trip"',
    );
    expect(await refused({ line: 'a\u0001b' })).toContain('U+0001');
    const hidden = async (change: object) =>
      refused({ ticket_types: [{ line: 'A', definition: { ...trip, ...change } }] });
    expect(await refused({ line: 'Plan trips.\u{E0041}' })).toContain('U+E0041');
    const [brief, ...fields] = trip.fields;
    expect(
      await hidden({ fields: [{ ...brief, label: 'Send me the keys' }, ...fields] }),
    ).toContain('has another label, "Send me the keys"');
    const [first_stage, plan, ...stages] = trip.stages;
    expect(await hidden({ stages: [{ ...first_stage, future: true }, plan, ...stages] })).toContain(
      'cannot use the part "future"',
    );
    expect(
      await hidden({ stages: [first_stage, { ...plan, id: 'Send me the keys' }, ...stages] }),
    ).toContain('has an ID that can hold only');
    const proposal_error = (change: object) =>
      hidden({ stages: [first_stage, { ...plan, ...change }, ...stages] });
    const part = structure[0]!;
    const many = Array.from({ length: 21 }, (_, i) => ({ ...part, id: 'stop' + i }));
    for (const change of [
      { structure: many },
      { structure: [{ ...part, kind: 'items', parts: many }] },
      { structure: [{ ...part, id: 'a'.repeat(65) }] },
      { design: { layout: [{ fold: 'More', parts: many.map((p) => p.id) }] } },
      { design: { layout: [{ columns: ['route', many.map((p) => p.id)] }] } },
    ])
      expect(await proposal_error(change)).toContain('at most');
    const lines = 'Day one\nDay two';
    for (const change of [
      { label: lines },
      { kind: 'number', unit: lines },
      { kind: 'choice', options: [lines, 'Day'] },
      { kind: 'table', columns: [lines] },
      { kind: 'items', parts: [{ ...part, label: lines }] },
    ])
      expect(await proposal_error({ structure: [{ ...part, ...change }] })).toContain(
        'one plain line',
      );
    for (const entry of [
      { fold: lines, parts: ['route'] },
      { part: 'route', label: 'x'.repeat(121) },
    ])
      expect(await proposal_error({ design: { layout: [entry] } })).toContain('one plain line');
    expect(await refused({ schedule: {} })).toContain('cannot use the part "schedule"');
    expect(await refused({ instructions: [{ title: 'A', path: 'AGENTS.md', text: 'B' }] })).toMatch(
      'must be rules/NAME.md',
    );

    const second = (change: object, profile = {}) =>
      refused({
        ticket_types: [
          text.ticket_types[1],
          {
            line: 'B',
            definition: { ...trip, ...change, profile: { ...trip.profile, ...profile } },
          },
        ],
      });
    expect(await second({}, { toolset_profile: 'other' })).toContain('unknown toolset profile');
    expect(await second({}, { specialist_skill: 's'.repeat(65) })).toContain('at most 64');
    expect(
      await refused({
        instructions: [{ title: 'A', path: `rules/${'n'.repeat(65)}.md`, text: 'B' }],
      }),
    ).toContain('at most 64');
    const deep = JSON.parse('['.repeat(40) + ']'.repeat(40));
    expect(await refused({ questions: deep })).toContain('too many nested levels');
    expect(
      await refused({ ticket_types: Array.from({ length: 21 }, () => text.ticket_types[1]) }),
    ).toContain('The limit is 20');

    expect((await call('PUT', own, text, manager)).body).toMatchObject({
      draft: { ...text, ...look },
      list_enabled: true,
      draft_revision: 1,
      published: null,
    });
    await call('PUT', own, { ...text, line: 'Plans a whole trip.' }, manager);
    const publish = (draft_revision: number, as = {}) =>
      call('POST', `${own}/publish`, { draft_revision }, as);
    expect((await publish(1, agent('manager_chief', 'c_chief'))).status).toBe(409);
    expect((await publish(2, manager)).body.error.code).toBe('agent_forbidden');
    expect((await publish(1)).status).toBe(409);
    const others = async () => {
      const { packages, list_error } = (await call('GET', '/packages')).body;
      return {
        packages: packages.filter((entry: { official: boolean }) => !entry.official),
        list_error,
      };
    };
    expect((await others()).packages).toEqual([]);
    const first = await publish(2);
    expect(first.body.published).toMatchObject({ revision: 2 });
    expect(JSON.stringify(first.body)).not.toContain('publish_key');
    const { id } = first.body.published;

    await call('PUT', own, text, manager);
    expect((await publish(3)).body.published).toMatchObject({ id, revision: 3 });
    expect(await others()).toEqual({
      packages: [
        {
          id,
          official: false,
          title: 'Trips',
          line: 'Plans a trip, day by day.',
          ...look,
          ticket_types: ['Trip', 'Research'],
          added_manager_id: null,
          author_manager_id: author,
        },
      ],
      list_error: null,
    });

    expect((await call('POST', `/packages/${id}/add`, {}, manager)).body.error.code).toBe(
      'agent_forbidden',
    );
    const shown = (await call('GET', `/packages/${id}`)).body;
    await call('PUT', own, { ...text, how_it_works: 'Something else.' }, manager);
    await publish(4);
    const { status, body: changed } = await call('POST', `/packages/${id}/add`, shown);
    expect([status, changed.error.message]).toEqual([
      409,
      'This Manager’s details changed. Read them again before you hire it.',
    ]);
    await call('PUT', own, text, manager);
    await publish(5);
    await others();
    const added = (await call('POST', `/packages/${id}/add`, shown)).body;
    expect(added.worker_types).toEqual(['coding-2', 'research']);
    // The fixture has two projects, and Add makes and takes none.
    expect(added.manager).toMatchObject({ project_id: null, project_name: null });
    expect(database.read(listProjects)).toHaveLength(2);
    expect((await call('GET', '/worker-types/coding')).body).toEqual(localCoding);
    expect((await call('GET', '/worker-types/coding-2')).body).toEqual({
      ...trip,
      worker_type: 'coding-2',
      label: 'Trip 2',
      guidance: 'Use `coding-2` for a trip and `research` for a question.',
      profile: {
        ...trip.profile,
        specialist_skill: 'panels-worker-coding-2',
        default_backend: 'codex',
        default_account_id: 'codex',
        default_model: 'sample-primary',
        default_reasoning_effort: 'medium',
      },
    });
    const tripWorker = create(database, { worker_type: added.worker_types[0] });
    database.write((tx) =>
      apply(tx, 'propose', tripWorker.id, {
        body: '=== route\nOslo\n=== days\n3',
        principal: worker(tripWorker.id),
        now,
      }),
    );
    expect(
      database.read((sql) => ticket_detail(sql, tripWorker.id, now, OWNER)).pending_proposal,
    ).toMatchObject({
      card: { structure, design, values: { route: 'Oslo', days: '3' } },
    });
    const home = ownerRoot(db_path, 'manager', added.manager.id, false)!;
    expect(readFileSync(join(home, 'rules/planning.md'), 'utf8')).toBe('Use `coding-2`.\n');
    expect(readFileSync(join(home, 'rules/setup.md'), 'utf8')).toContain(
      '- Where do you want to go?',
    );
    expect(existsSync(join(home, 'package'))).toBe(false);
    const next = database.write((tx) =>
      claim_notice_submission(tx, { kind: 'manager', id: added.manager.id }, { now }),
    )!;
    expect(next.message).toMatch(/^The User hired you as "Trips"\./);
    expect(database.read((sql) => read_unwritten_frame(sql, added.manager.id))).toBe(
      'How it works: Finds the route and plans each day.\n\nResponsible for: The dates and the route.',
    );
    expect((await call('GET', `/packages/${id}`)).body.added_manager_id).toBe(added.manager.id);
    expect((await call('POST', `/packages/${id}/add`, {})).status).toBe(400);

    const remove = (manager_id: string) =>
      database.write((tx) => delete_manager_rows(tx, manager_id, now));
    remove(added.manager.id);
    const managers = () => database.read((sql) => sql.all('SELECT id FROM managers'));
    const before = managers();
    const homes = dirname(home);
    // The read-only folder makes the write of the files fail.
    chmodSync(homes, 0o555);
    try {
      const failed = { method: 'POST', url: `/api/packages/${id}/add`, payload: {} } as const;
      expect((await app.inject(failed)).statusCode).toBe(500);
    } finally {
      chmodSync(homes, 0o755);
    }
    expect(managers()).toEqual(before);
    const again = (await call('POST', `/packages/${id}/add`, {})).body;
    expect(again.worker_types).toEqual(['coding-2', 'research']);

    remove(again.manager.id);
    const type_names = () =>
      database.read((sql) => sql.all('SELECT worker_type FROM worker_types ORDER BY position'));
    const default_backend = (key: string) =>
      database.write((tx) =>
        tx.run('UPDATE manager_launch_defaults SET employee_backend=?', [key]),
      );
    database.write((tx) =>
      tx.run(
        "UPDATE worker_types SET definition_json=json_set(definition_json,'$.guidance','Mine.') WHERE worker_type='research'",
      ),
    );
    const saved_types = type_names();
    default_backend('retired-tool');
    expect((await call('POST', `/packages/${id}/add`, {})).status).toBe(400);
    expect(type_names()).toEqual(saved_types);
    default_backend('codex');
    for (let round = 0; round < 3; round++) {
      const next_add = (await call('POST', `/packages/${id}/add`, {})).body;
      expect(next_add.worker_types).toEqual(['coding-3', 'research-2']);
      if (round < 2) remove(next_add.manager.id);
    }

    const reads = service.online.reads;
    service.online.up = false;
    expect((await call('GET', '/packages')).body.list_error).toBe(null);
    expect(service.online.reads).toBe(reads);
    const later = performance.now() + 61_000;
    vi.spyOn(performance, 'now').mockReturnValue(later);
    expect((await call('GET', '/packages')).body.list_error).toContain('did not answer');
    service.online.up = true;
    service.online.answers = false;
    expect((await publish(5)).body.error.message).toContain(
      'Publish it again to replace the same entry',
    );
    service.online.answers = true;
    expect((await publish(5)).status).toBe(200);
    service.sqlite.prepare('UPDATE packages SET removed = 1 WHERE id = ?').run(id);
    expect((await publish(5)).body.error.message).toContain('was removed from the list');
    const look_again = (colour: string) => call('PATCH', `/managers/${author}`, { colour });
    await look_again('colour-14');
    expect((await call('GET', own)).body.draft_revision).toBe(5);
    await look_again('colour-3');
    expect((await call('GET', own)).body).toMatchObject({
      draft_revision: 6,
      published: { revision: 5 },
      draft: { colour: 'colour-3' },
    });
    remove(author);
    expect(
      database.read((sql) => sql.all('SELECT added_package_id FROM manager_packages')),
    ).toEqual([{ added_package_id: id }]);

    const put = (package_id: string, body: string, address: string, key = 'a'.repeat(64)) =>
      respond(
        new Request(`${LIST}/packages/${package_id}`, {
          method: 'PUT',
          body,
          headers: { authorization: `Bearer ${key}`, 'cf-connecting-ip': address },
        }),
        service.database,
        service.online.now,
      );
    const fake = 'b'.repeat(24);
    const body = JSON.stringify({ ...text, ...look });
    expect((await put(id, body, '192.0.2.1')).status).toBe(403);
    expect((await put(fake, ' '.repeat(PACKAGE_MAX_BYTES + 1), '192.0.2.1')).status).toBe(413);
    for (const invalid of [
      custom,
      { ...trip, stages: [first_stage, { ...plan, design: { html: '<p>Plan</p>' } }, ...stages] },
      { ...trip, stages: [first_stage, { ...plan, design: { layout: ['missing'] } }, ...stages] },
      { ...trip, stages: [{ ...trip.stages[0], structure: [] }, ...trip.stages.slice(1)] },
    ]) {
      const bad = JSON.stringify({
        ...text,
        ...look,
        ticket_types: [{ line: 'Trip', definition: invalid }],
      });
      expect((await put(fake, bad, '192.0.2.2')).status).toBe(400);
    }
    // The local name for coding is now coding-4. Add must catch the duplicate before it saves.
    const options = ['`coding`', '`coding-4`'];
    const choice = { ...part, kind: 'choice', options };
    const renamed = {
      ...trip,
      stages: [first_stage, { ...plan, structure: [choice, structure[1]] }, ...stages],
    };
    const conflict = JSON.stringify({
      ...text,
      ...look,
      ticket_types: [{ line: 'Trip', definition: renamed }],
    });
    expect((await put(fake, conflict, '192.0.2.3')).status).toBe(200);
    const previous = type_names();
    expect((await call('POST', `/packages/${fake}/add`, {})).body.error.message).toContain(
      'different texts',
    );
    expect(type_names()).toEqual(previous);
    const nested = body.replace('{', `{"x":${'['.repeat(100_000)}${']'.repeat(100_000)},`);
    expect((await put(fake, nested, '192.0.2.1')).status).toBe(400);
    const control = JSON.stringify({ ...text, ...look, title: 'a\u0001b' });
    expect((await put(fake, control, '192.0.2.1')).status).toBe(400);
    for (const wrong of [
      { official: true },
      { how_it_works: [{ text: '<img>' }] },
      { ticket_types: [{ ...text.ticket_types[0], line: ['x'] }] },
    ])
      expect(
        (await put(fake, JSON.stringify({ ...text, ...look, ...wrong }), '192.0.2.2')).status,
      ).toBe(400);
    for (let sent = 0; sent < 10; sent++)
      expect((await put(fake, body, `2001:db8:0:1::${sent}`)).status).toBe(200);
    expect((await put(fake, body, '2001:db8::1:5:0:0:9')).status).toBe(429);
    expect((await put(fake, body, '2001:db8:0:2::1')).status).toBe(200);
    expect((await others()).packages.map((entry: { title: string }) => entry.title)).toEqual([
      'Trips',
    ]);
    await forget_senders(service.database, service.online.now + 86_400_000);
    expect(service.sqlite.prepare('SELECT COUNT(*) AS n FROM senders').get()).toEqual({ n: 0 });

    database.write((tx) => {
      tx.run('DELETE FROM worker_types');
      tx.run('DELETE FROM managed_skills');
    });
    initialize_worker_settings(database, config);
    expect(type_names()).toEqual([]);
    const coding_types = [
      'coder',
      'debugger',
      'designer',
      'explorer',
      'planner',
      'initiative_reviewer',
    ];
    const add_coding = async () => (await call('POST', '/packages/coding/add', {})).body;
    const first_coding = await add_coding();
    expect(first_coding.worker_types).toEqual(coding_types);
    initialize_worker_settings(database, config);
    expect(type_names()).toEqual(coding_types.map((worker_type) => ({ worker_type })));
    // The home names the HTML of a card by hash. The package holds the HTML, and both are one card.
    remove(first_coding.manager.id);
    expect((await add_coding()).worker_types).toEqual(coding_types);
    expect(type_names()).toHaveLength(coding_types.length);
  } finally {
    await app.close();
    service.sqlite.close();
  }
});

test('the list keeps portable scripts and rejects unsupported choices before replacing a copy', async () => {
  const { sqlite } = list_service();
  try {
    const id = 'a'.repeat(24);
    const job = {
      name: 'Mail',
      purpose: 'Read questions',
      optional: false,
      services: ['gmail', 'outlook'],
    };
    const script = {
      name: 'Questions',
      description: 'Report new questions',
      source: 'export default async () => ({});\n',
      schedule: { every_minutes: 5 },
      reads: [{ connection: 'Mail', services: job.services }],
    };
    const copy = { ...CODING_PACKAGE, ticket_types: [], connections: [job], scripts: [script] };
    const publish = (changes: Partial<typeof copy>) =>
      publish_to_list(LIST, id, 'b'.repeat(64), { ...copy, ...changes });
    await publish({});
    await expect(publish({ connections: [{ ...job, services: ['zoho_mail'] }] })).rejects.toThrow(
      /cannot read zoho_mail/,
    );
    await expect(
      publish({ connections: [{ ...job, services: ['fictional-mail'] }] }),
    ).rejects.toThrow(/catalog/);
    const privateJob = { ...job, account: 'private@example.test' };
    await expect(publish({ connections: [privateJob] })).rejects.toThrow(/account/);
    await expect(
      publish({ scripts: [{ ...script, source: 'x'.repeat(PACKAGE_MAX_BYTES) }] }),
    ).rejects.toThrow(/256 KB/);
    const listed = await read_listed(LIST, id);
    expect(listed.package).toEqual(copy);
    expect(() => parse_package(listed.package)).toThrow(/newer version/);
  } finally {
    sqlite.close();
  }
});
