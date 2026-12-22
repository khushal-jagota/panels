import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import Fastify, { type InjectOptions } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { forget_senders, respond, type PackageDatabase } from '../../package_list/service.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { ownerRoot } from '../files/managed_files.ts';
import {
  create_manager,
  delete_manager_rows,
  manager_agent_key,
  update_manager,
} from '../managers/data.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { routes as worker_settings } from '../worker_settings/routes.ts';
import { PACKAGE_MAX_BYTES } from './logic/summary.ts';
import { routes } from './routes.ts';

const LIST = 'https://packages.example';
const clock = new TestClock(new Date(now * 1000).toISOString());
afterEach(() => vi.unstubAllGlobals());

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
  const online = { now: Date.parse('2026-12-22T10:00:00Z'), up: true };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!online.up) throw new Error('offline');
    return respond(new Request(url, init), database, online.now);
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
  configure_conversation_start(database, { db_path, workspace_root: '/synthetic' });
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
  const conversationSystem = new InMemoryConversationSystem();
  const app = Fastify();
  installCompatibility(app);
  const config = {
    ...loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: db_path }),
    package_list_url: LIST,
  };
  for (const area of [routes, worker_settings])
    registerArea(
      app,
      { prefix: '/api', routes: area },
      { database, config, clock, conversationSystem },
    );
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
      'does not know the part "design" in the type of Ticket "Trip"',
    );
    expect(await refused({ schedule: {} })).toContain('does not know the part "schedule"');
    expect(await refused({ instructions: [{ title: 'A', path: 'AGENTS.md', text: 'B' }] })).toMatch(
      'must be rules/NAME.md',
    );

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
    expect(added.startup.fate).not.toBe('failed');
    const prompts = JSON.stringify(
      conversationSystem.backend_prompt_writes(added.startup.conversation_id),
    );
    expect(prompts).toContain('Plan trips with `coding-2` Tickets.');
    expect(prompts).toContain('you speak first');
    expect((await call('GET', `/packages/${id}`)).body.added_manager_id).toBe(added.manager.id);
    expect((await call('POST', `/packages/${id}/add`, {})).status).toBe(400);

    // Without the service, Panels says so. A deleted Manager takes its draft and its key along.
    service.online.up = false;
    expect((await call('GET', '/packages')).body.list_error).toContain('did not answer');
    service.online.up = true;
    database.write((tx) => delete_manager_rows(tx, author));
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
    for (let sent = 0; sent < 10; sent++)
      expect((await put(fake, body, `2001:db8:0:1::${sent}`)).status).toBe(200);
    expect((await put(fake, body, '2001:db8::1:5:0:0:9')).status).toBe(429);
    expect((await put(fake, body, '2001:db8:0:2::1')).status).toBe(200);
    const { packages } = (await call('GET', '/packages')).body;
    expect(packages.map((entry: { official: boolean }) => entry.official)).toEqual([false, false]);
    await forget_senders(service.database, service.online.now + 86_400_000);
    expect(service.sqlite.prepare('SELECT COUNT(*) AS n FROM senders').get()).toEqual({ n: 0 });
  } finally {
    await app.close();
    service.sqlite.close();
  }
});
