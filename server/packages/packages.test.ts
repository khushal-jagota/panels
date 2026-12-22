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
import {
  create_manager,
  delete_manager_rows,
  manager_agent_key,
  update_manager,
} from '../managers/data.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { routes as worker_settings } from '../worker_settings/routes.ts';
import { PACKAGE_MAX_BYTES } from './logic/limits.ts';
import { routes } from './routes.ts';

const LIST = 'https://packages.example';
const clock = new TestClock(new Date(now * 1000).toISOString());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The real service and its real schema. Only Cloudflare's binding is played here. */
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

// Distinct risks, none covered elsewhere: a person loses their own type to a package, a part or a
// private draft leaves without a word, another Panels replaces a package, and a flood. The real
// service answers the real routes, because the format has to hold on both sides.
test('a Manager becomes a package, and another person gets it beside their own types', async () => {
  const service = list_service();
  const database = fixture();
  const db_path = fixture_path(database);
  database.write((tx) => {
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults VALUES(1,'codex','sample-primary','medium')",
    );
    tx.run(
      'INSERT INTO machine_backend_snapshots (machine_id,backend_key,snapshot_json) VALUES (?,?,?)',
      [
        HOME_MACHINE_ID,
        'codex',
        JSON.stringify({ installed: true, available_models: [{ model_id: 'sample-primary' }] }),
      ],
    );
  });
  const look = {
    avatar: { character: 'orbit', eyes: 'joy' },
    colour: 'colour-9',
  } as const;
  const author = database.write((tx) => {
    const { id } = create_manager(tx, { title: 'Private name', project_id: 'project_vylo', clock });
    return update_manager(tx, id, { edits: {}, clock, ...look }).id;
  });
  const app = Fastify();
  installCompatibility(app);
  const config = {
    ...loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: db_path }),
    package_list_url: LIST,
  };
  for (const area of [routes, worker_settings])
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
    const coding = (await call('GET', '/worker-types/coding')).body;
    const research = (await call('GET', '/worker-types/research')).body;
    const question = 'Does each day have one main thing?';
    const trip = {
      ...coding,
      label: 'Trip',
      guidance: 'Use `coding` for a trip and `research` for a question.',
      stages: coding.stages.map((stage: object, index: number) =>
        index ? stage : { ...stage, review_questions: [question] },
      ),
      profile: { ...coding.profile, default_backend: 'claude', default_model: 'not-here' },
    };
    const text = {
      title: 'Trips',
      line: 'Plans a trip, day by day.',
      how_it_works: 'Finds the route and plans each day.',
      responsible_for: 'The dates and the route.',
      goal: 'Plan trips with `coding` Tickets.',
      instructions: [{ title: 'How I plan', path: 'rules/planning.md', text: 'Use `coding`.' }],
      questions: ['Where do you want to go?'],
      ticket_types: [
        { line: 'Takes a trip to a full plan.', definition: trip },
        { line: 'Answers a question.', definition: research },
      ],
    };

    // A part from a newer Panels stops with its name, and a path cannot reach the router files.
    const newer = {
      ...trip,
      stages: [{ ...trip.stages[0], design: 'x' }, ...trip.stages.slice(1)],
    };
    const refused = async (change: object) =>
      (await call('PUT', own, { ...text, ...change }, manager)).body.error.message;
    expect(await refused({ ticket_types: [{ line: 'A', definition: newer }] })).toContain(
      'cannot use the part "design" of a package, in the type of Ticket "Trip"',
    );
    // A command is never carried, also when this build itself knows command stages.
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
      'cannot use the part "command" of a package, in the type of Ticket "Trip"',
    );
    expect(await refused({ line: 'a\u0001b' })).toContain('without control characters');
    expect(await refused({ schedule: {} })).toContain('cannot use the part "schedule"');
    expect(await refused({ instructions: [{ title: 'A', path: 'AGENTS.md', text: 'B' }] })).toMatch(
      'must be rules/NAME.md',
    );

    // The save would refuse these too, but only after the first type is saved.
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
    expect(await refused({ goal: deep })).toContain('too many levels');
    expect(
      await refused({ ticket_types: Array.from({ length: 21 }, () => text.ticket_types[1]) }),
    ).toContain('The limit is 20');

    // Only a person publishes, and only the draft that they read.
    expect((await call('PUT', own, text, manager)).body).toMatchObject({
      draft: { ...text, ...look },
      draft_revision: 1,
      published: null,
    });
    await call('PUT', own, { ...text, line: 'Plans a whole trip.' }, manager);
    const publish = (draft_revision: number, as = {}) =>
      call('POST', `${own}/publish`, { draft_revision }, as);
    expect((await publish(2, agent('chief_of_staff', 'c_chief'))).body.error.code).toBe(
      'agent_forbidden',
    );
    expect((await publish(2, manager)).body.error.code).toBe('agent_forbidden');
    expect((await publish(1)).status).toBe(409);
    expect((await call('GET', '/packages')).body.packages).toEqual([]);
    const first = await publish(2);
    expect(first.body.published).toMatchObject({ revision: 2 });
    expect(JSON.stringify(first.body)).not.toContain('publish_key');
    const { id } = first.body.published;

    // A repeat replaces the same package. The key is in the database that a backup copies.
    await call('PUT', own, text, manager);
    expect((await publish(3)).body.published).toMatchObject({ id, revision: 3 });
    expect((await call('GET', '/packages')).body).toEqual({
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

    // Add: the taken name moves for the package alone, and the same Research is not copied.
    expect((await call('POST', `/packages/${id}/add`, {}, manager)).body.error.code).toBe(
      'agent_forbidden',
    );
    const added = (await call('POST', `/packages/${id}/add`, {})).body;
    expect(added.worker_types).toEqual(['coding-2', 'research']);
    expect((await call('GET', '/worker-types/coding')).body).toEqual(coding);
    expect((await call('GET', '/worker-types/coding-2')).body).toEqual({
      ...trip,
      worker_type: 'coding-2',
      label: 'Trip 2',
      guidance: 'Use `coding-2` for a trip and `research` for a question.',
      // Claude is not on this home, so the default model for Managers takes its place.
      profile: {
        ...trip.profile,
        specialist_skill: 'panels-worker-coding-2',
        default_backend: 'codex',
        default_model: 'sample-primary',
        default_reasoning_effort: 'medium',
      },
    });
    const home = ownerRoot(db_path, 'manager', added.manager.id, false)!;
    expect(readFileSync(join(home, 'rules/planning.md'), 'utf8')).toBe('Use `coding-2`.\n');
    expect(readFileSync(join(home, 'rules/setup.md'), 'utf8')).toContain(
      '- Where do you want to go?',
    );
    expect(existsSync(join(home, 'package'))).toBe(false);
    // The first message waits in the database, word for word and alone.
    const next = database.write((tx) =>
      claim_notice_submission(tx, { kind: 'manager', id: added.manager.id }, { now }),
    )!;
    expect(next.message).toMatch(/^The User added you from the package "Trips"\./);
    expect(next.message).toContain('Plan trips with `coding-2` Tickets.');
    expect((await call('GET', `/packages/${id}`)).body.added_manager_id).toBe(added.manager.id);
    expect((await call('POST', `/packages/${id}/add`, {})).status).toBe(400);

    // A file that cannot be written leaves no Manager. The next Add uses the types that are here.
    const remove = (manager_id: string) =>
      database.write((tx) => delete_manager_rows(tx, manager_id, now));
    remove(added.manager.id);
    const managers = () => database.read((sql) => sql.all('SELECT id FROM managers'));
    const before = managers();
    const homes = dirname(home);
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

    // The person edits a type that another one names. One new pair comes, and only once. If the
    // default model cannot take over, Add saves nothing.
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

    // Pages share one read of the list for a minute. After it, Panels says what is missing.
    const reads = service.online.reads;
    service.online.up = false;
    expect((await call('GET', '/packages')).body.list_error).toBe(null);
    expect(service.online.reads).toBe(reads);
    const later = performance.now() + 61_000;
    vi.spyOn(performance, 'now').mockReturnValue(later);
    expect((await call('GET', '/packages')).body.list_error).toContain('did not answer');
    service.online.up = true;
    // The service saved it and the answer was lost. The same key makes the repeat safe.
    service.online.answers = false;
    expect((await publish(3)).body.error.message).toContain('Publish it again. That is safe');
    service.online.answers = true;
    expect((await publish(3)).status).toBe(200);
    service.sqlite.prepare('UPDATE packages SET removed = 1 WHERE id = ?').run(id);
    expect((await publish(3)).body.error.message).toContain('was removed from the list');
    // A deleted Manager takes its draft and its key along.
    remove(author);
    expect(
      database.read((sql) => sql.all('SELECT added_package_id FROM manager_packages')),
    ).toEqual([{ added_package_id: id }]);

    // The door of the service: another key, a large body, a claimed mark and a flood.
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
    const body = JSON.stringify({ ...text, ...look, official: true });
    expect((await put(id, body, '192.0.2.1')).status).toBe(403);
    expect((await put(fake, ' '.repeat(PACKAGE_MAX_BYTES + 1), '192.0.2.1')).status).toBe(413);
    const nested = body.replace('{', `{"x":${'['.repeat(100_000)}${']'.repeat(100_000)},`);
    expect((await put(fake, nested, '192.0.2.1')).status).toBe(400);
    const control = JSON.stringify({ ...text, ...look, title: 'a\u0001b' });
    expect((await put(fake, control, '192.0.2.1')).status).toBe(400);
    for (let sent = 0; sent < 10; sent++)
      expect((await put(fake, body, `2001:db8:0:1::${sent}`)).status).toBe(200);
    expect((await put(fake, body, '2001:db8::1:5:0:0:9')).status).toBe(429);
    expect((await put(fake, body, '2001:db8:0:2::1')).status).toBe(200);
    const { packages } = (await call('GET', '/packages')).body;
    expect(packages.map((entry: { official: boolean }) => entry.official)).toEqual([false]);
    await forget_senders(service.database, service.online.now + 86_400_000);
    expect(service.sqlite.prepare('SELECT COUNT(*) AS n FROM senders').get()).toEqual({ n: 0 });
  } finally {
    await app.close();
    service.sqlite.close();
  }
});
