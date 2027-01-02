import { createHash } from 'node:crypto';
import { answer_tools } from '../agents/tools.ts';
import { Readable } from 'node:stream';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { MemoryFolder } from '../folder.ts';
import { Brain } from './brain.ts';
import { read_media } from './media.ts';
import { PdfNeedsPassword } from '../pdf/pdf.ts';
import { renew_copy } from './copy.ts';
import { MemoryPostgres } from './postgres.ts';
import { FIRST_START_BYTES, LATER_START_BYTES } from './configuration.ts';
import {
  DiskIsFull,
  ProgramsAreDamaged,
  ProgramsDidNotCome,
  get_programs_of_update,
  shipped_programs,
} from './programs.ts';
import { POSTGRES_PROGRAMS, pack_programs } from '../release_programs.ts';

/** Stands in for GBrain and for each program of Postgres. It writes down each call. */
const PROGRAM = `#!/bin/sh
name=$(basename "$0")
echo "$name $*" >> "$MARKS/calls"
case "$name $1" in
  "initdb "*) mkdir -p "$2" ;;
  "postgres "*) exec sleep 600 ;;
  "pg_isready "*) while [ -e "$MARKS/starts-slowly" ]; do sleep 0.1; done ;;
  "pg_dump "*) while [ "$1" != --file ]; do shift; done; echo dump > "$2"; echo "pg_dump: reading user-defined tables" >&2 ;;
  "pg_restore --data-only") printf 'COPY t (intent, state, recovery) FROM stdin;\na\\342\\200\\250page\tcommitted\t\\\\N\n\\\\.\n' ;;
  "gbrain apply-migrations") [ ! -e "$MARKS/cut-off" ] || exit 1 ;;
  "gbrain init") mkdir -p "$GBRAIN_HOME/.gbrain"; echo "{}" > "$GBRAIN_HOME/.gbrain/config.json" ;;
  "gbrain setup") [ "$CODEX_HOME" = "$TMPDIR/personal-setup/codex" ] || exit 1
    if [ -e "$MARKS/setup-failed" ]; then echo "Missing template" >&2; exit 1; fi
    echo '{"brain_layout":{"pages":[{"slug":"me/facts","action":"keep"},{"slug":"me/voice","action":"write"},{"slug":"me/how-i-decide","action":"write"}]}}' ;;
  "gbrain auth") echo gbrain_token; echo "Client ID: gbrain_agents"; echo "Client Secret: gbrain_secret" ;;
  "gbrain access") [ "$2" = member ] && grep -q ^pg_restore "$MARKS/calls" && exit 1; exit 0 ;;
  "gbrain sources") echo '{"admin_state":"a","owner_epoch":"1","manifest":{"digest":"d"},"sources":[{"id":"default","local_path":"/old/pages"},{"id":"quo-1","local_path":"/old/outside-pages/quo-1"},{"id":"gmail-1","local_path":"/old/brain/.gbrain/clones/gmail-1"},{"id":"slack-1","local_path":null},{"id":"github-2","local_path":null,"archived":true}]}' ;;
  "gbrain delete") if [ -e "$MARKS/page-gone" ]; then echo "Error [page_not_found]" >&2; exit 1; fi ;;
  "gbrain import") [ "$GBRAIN_EMBEDDING_MULTIMODAL" = true ] || exit 1
    case "$2" in *.heic) echo '{"errors":1}' ;; *) echo '{"errors":0,"imported":1}' ;; esac ;;
  "gbrain sync") if [ "$3" = fireflies-full ] && [ -e "$MARKS/no-transcript" ]; then echo connector_access_denied >&2; exit 1; fi
    if [ "$3" = messages ]; then echo "Garden Shop: not found" >&2; echo "Sync PARTIAL [connector_item_failures]: 1 connector item(s) failed to import; 63 page(s) written."; exit 1; fi
    if [ -e "$MARKS/reads-for-hours" ]; then exec sleep 600; fi ;;
  "gbrain jobs") case "$2" in
    list) echo '[{"id":4,"error_text":"429 insufficient_quota: You have reached your usage limit."},{"id":5,"error_text":"No such page"}]' ;;
    retry) ;;
    *) exec sleep 600 ;;
  esac ;;
  "gbrain dream") [ "$2" != reset-key ] || echo '{"tripped":[]}' ;;
  "gbrain providers") [ "$6" != litellm:silent ] ;;
  "gbrain call") [ "$2" != episode_query ] || { echo "$3"; exit 0; }
    echo '[{"slug":"a","title":"Shop floor"}]' ;;
  "gbrain takes") case "$GBRAIN_SOURCE $3 $4" in
    "slack-1 --json --limit") echo '[{"id":7,"source_id":"slack-1","page_slug":"a","claim_text":"Rye sells","holder":"brain","weight":0.8,"proposed_at":"2026-12-25T00:00:10Z"}]' ;;
    *" --json --limit") echo '[]' ;;
    "slack-1 --accept 7") ;;
    *" 9") echo "Error [page_not_found]: The accepted page no longer exists." >&2; exit 1 ;;
    *" 8") echo "Proposal #8 is already 'accepted' (acted on)" >&2; exit 1 ;;
    *) echo "The page is still being written" >&2; exit 1 ;;
  esac ;;
  "gbrain migrate")
    [ -e "$MARKS/service-is-away" ] && exit 1
    echo '{"db_plane":{"model":null},"column_dims":1024,"plan":{"worst_case_authorization":{"usd":1,"prior_debited_usd":0}}}' ;;
  "gbrain serve") exec node -e '
    require("http").createServer(async (request, response) => {
      let body = "";
      for await (const part of request) body += part;
      if (request.url === "/token") return response.end(JSON.stringify({ access_token: body, expires_in: 60 }));
      const tools = ["search", "search_by_image", "new_in_gbrain", "get_skill", "list_skills", "correct"].map((name) => ({ name }));
      if (body && JSON.parse(body).method === "tools/list") {
        require("fs").appendFileSync(process.argv[2], "tools/list\\n");
        return response.end(JSON.stringify({ result: { tools } }));
      }
      const command = body && JSON.parse(body).params.name;
      if (command === "get_skill" && JSON.parse(body).params.arguments.name === "memory-care" && request.headers.authorization === "Bearer gbrain_token")
        return response.end(JSON.stringify({ result: { content: [{ type: "text", text: "How to correct." }] } }));
      if (command === "list_skills") {
        const text = JSON.stringify({ count: 1, skills: [{ name: "published" }] });
        return response.end(JSON.stringify({ result: { content: [{ type: "text", text }] } }));
      }
      if (command === "get_skill") {
        const published = JSON.parse(body).params.arguments.name === "published";
        const text = published ? "Published revision" : JSON.stringify({code:"skill_not_found"});
        return response.end(JSON.stringify({ result: { isError: !published, content: [{ type: "text", text }] } }));
      }
      const text = command==="get_page"? JSON.stringify({slug:"projects/weather",content:["a".repeat(64)+".png","0".repeat(64)+".heic","f".repeat(64)+".heic"].map(name=>"[Original](/files/memory/projects/weather/"+name+")").join(" ")}): command + " " + request.headers.authorization;
      response.end(JSON.stringify({ result: { content: [{ type: "text", text }] } }));
    }).listen(Number(process.argv[1]), "127.0.0.1");
  ' "$4" "$MARKS/calls" ;;
esac
`;
const SETTINGS = {
  time_zone: 'UTC',
  models: {
    small: { name: 'small' },
    middle: { name: 'middle' },
    small_model_takes_facts: true,
  },
  search: null,
  answers: { address: 'http://127.0.0.1:1/v1', key: 'key' },
  suggests_claims: false,
  publish_skills: true,
  publish_advisor: true,
  saves_during_chat: false,
};
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  vi.unstubAllGlobals();
});
function home() {
  const root = mkdtempSync(join(tmpdir(), 'memory-brain-'));
  const programs = join(root, 'marks');
  mkdirSync(programs);
  /** The files on GitHub, by version. */
  const public_files: Record<string, Buffer> = {};
  const answer = vi.fn(async (version: string, _headers: Headers): Promise<Response> => {
    return new Response(new Uint8Array(public_files[version]!));
  });
  const real_fetch = globalThis.fetch;
  vi.stubGlobal('fetch', (address: string | URL, init?: RequestInit) => {
    const { hostname, pathname } = new URL(address);
    return hostname === 'files.test'
      ? answer(pathname.slice(1), new Headers(init?.headers))
      : real_fetch(address, init);
  });
  /** The release of this version. It names its programs, which are packed as the real ones. */
  const app = async (version: string) => {
    const app = join(root, 'apps', version);
    if (existsSync(app)) return app;
    const unpacked = join(root, 'unpacked', version);
    for (const name of [
      'gbrain/gbrain',
      ...POSTGRES_PROGRAMS.map((name) => `postgres/bin/${name}`),
    ]) {
      mkdirSync(dirname(join(unpacked, name)), { recursive: true });
      const text = PROGRAM.replace('\n', `\nMARKS=${programs}\n# ${version}\n`);
      writeFileSync(join(unpacked, name), text, { mode: 0o700 });
    }
    for (const name of ['garden-plans', 'published']) {
      const path = join(unpacked, 'gbrain/skills', name);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'SKILL.md'), 'Bundled instructions');
      writeFileSync(join(path, 'hardening.md'), 'More instructions.\n');
    }
    mkdirSync(join(app, 'server/memory'), { recursive: true });
    const packed = join(unpacked, '../packed');
    const file = { name: version, ...(await pack_programs(unpacked, packed)) };
    public_files[version] = readFileSync(packed);
    const named = {
      address: 'https://files.test',
      files: { [`${process.platform}-${process.arch}`]: file },
    };
    writeFileSync(
      join(app, 'server/memory/release.json'),
      JSON.stringify({ programs: named, gbrain: { version } }),
    );
    writeFileSync(join(app, 'manifest.json'), '{}');
    return app;
  };
  const folder = new MemoryFolder(join(root, 'planner.db'));
  folder.make();
  writeFileSync(folder.choices_file, '{}');
  const free_ram = vi.fn(async (_needed_bytes: number, _signal: AbortSignal) => Infinity);
  stops.push(async () => rmSync(root, { recursive: true, force: true }));
  return {
    folder,
    free_ram,
    cut_off_mark: join(programs, 'cut-off'),
    setup_failed: join(programs, 'setup-failed'),
    service_is_away: join(programs, 'service-is-away'),
    page_gone: join(programs, 'page-gone'),
    starts_slowly: join(programs, 'starts-slowly'),
    reads_for_hours: join(programs, 'reads-for-hours'),
    calls: () => readFileSync(join(programs, 'calls'), 'utf8').split('\n'),
    app,
    public_files,
    answer,
    async brain(gbrain_version: string) {
      const brain = new Brain({
        folder,
        gbrain_version,
        programs: shipped_programs(folder, undefined, {
          REGULAR_STAFF_APP_ROOT: await app(gbrain_version),
        }),
        children: new ChildProcesses(),
        home_environment: { PATH: process.env.PATH },
        free_ram,
        activity_changed: () => {},
      });
      stops.unshift(() => brain.stop({ deadline: monotonic_seconds() + 20 }));
      return brain;
    },
  };
}

// Risk: one GBrain or Postgres that ends leaves the memory off, a missing model stops searches, or
// everybody saves with the pass of the memory itself, which GBrain lets write the lessons.
// Risk: a Postgres that starts again during a stop runs on, and holds the database.
test('a program that ends starts again, and the memory works without a model', async () => {
  const { brain: make, folder, starts_slowly, calls } = home();
  const brain = await make('1');
  const silent = { ...SETTINGS.models, middle: { name: 'silent' } };
  const logged = vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  await expect(brain.run({ ...SETTINGS, models: silent, asks_models: true })).rejects.toMatchObject(
    { size: 'middle' },
  );
  logged.mockRestore();
  expect(brain.activity).toBe('off');
  await brain.run({ ...SETTINGS, asks_models: true });
  const answers = async () => {
    expect((await brain.use('search', {})).text).toMatch(/^search .*client_id=gbrain_agents/);
    const { text } = await brain.use_for_learning('search', {});
    expect(text).toBe('search Bearer gbrain_token');
  };
  await answers();
  expect((await brain.commands()).map(({ name }) => name)).toEqual([
    'search',
    'search_by_image',
    'new_in_gbrain',
    'get_skill',
    'list_skills',
    'episode_query',
  ]);
  const asked = { source_id: 'default', project: 'personal', view: 'event', event: 'e1' };
  for (const read of [brain.use.bind(brain), brain.use_for_learning.bind(brain)]) {
    const episodes = await read('episode_query', { view: 'event', event: 'e1' });
    expect([episodes.is_error, JSON.parse(episodes.text)]).toEqual([false, asked]);
  }
  expect((await brain.use('search_by_image', { image_data: 'YWJj' })).text).toContain(
    'client_id=gbrain_agents',
  );
  await expect(brain.use('sources_add', {})).rejects.toThrow('no such command');
  const recorded = () =>
    JSON.parse(readFileSync(join(folder.root, 'processes.json'), 'utf8')) as {
      processes: [number, string][];
    };
  const { processes } = recorded();
  expect(processes).toHaveLength(3);
  for (const [pid] of processes) process.kill(pid, 'SIGKILL');
  await expect(brain.use('search', {})).rejects.toThrow();
  await vi.waitFor(answers, { timeout: 15_000, interval: 100 });
  await brain.run({ ...SETTINGS, models: null });
  expect(brain.activity).toBe('on');
  await answers();

  // A job of GBrain that died without an answer goes on. One that failed stays.
  await brain.try_again();
  expect(calls().filter((call) => call.startsWith('gbrain jobs retry'))).toEqual([
    'gbrain jobs retry 4',
  ]);

  const postgres = () => recorded().processes.find(([, name]) => name.endsWith('/postgres'))?.[0];
  const ended = postgres()!;
  writeFileSync(starts_slowly, '');
  process.kill(ended, 'SIGKILL');
  await vi.waitFor(() => expect([undefined, ended]).not.toContain(postgres()), {
    ...{ timeout: 15_000, interval: 20 },
  });
  const again = postgres()!;
  await brain.stop();
  rmSync(starts_slowly);
  expect(() => process.kill(again, 0)).toThrow('ESRCH');
}, 30_000);

// Risk: after a power loss, the memory stops another program that has the number of its Postgres.
// Risk: a restored home starts with an empty memory, saves with the token of the old home, or
// GBrain does not start because a source outside still has its folder in the old home.
test('a restored copy loads once, with its notes and a new token', async () => {
  const { brain: make, folder, calls } = home();
  folder.change_state({
    gbrain_version: '1',
    gbrain_token: 'gbrain_old',
    agents_login: { client_id: 'gbrain_old', client_secret: '' },
  });
  mkdirSync(join(folder.copy, 'pages'), { recursive: true });
  writeFileSync(join(folder.copy, 'pages/note.md'), 'restored');
  mkdirSync(join(folder.copy, 'files'));
  writeFileSync(join(folder.copy, 'files/picture.png'), 'a picture');
  writeFileSync(
    join(folder.copy, 'version.json'),
    '{"gbrain_version":"1","copied_at":"2026-03-01T12:00:00.000Z"}',
  );
  // An agent was at work when the copy was made, and another one before the restore.
  writeFileSync(join(folder.copy, 'pages-before-agent.json'), 'of the copy');
  writeFileSync(folder.pages_before_agent, 'of the old memory');
  writeFileSync(folder.load_copy_mark, '');
  writeFileSync(join(folder.pages, 'note.md'), 'before');
  // The first process has the folder in its command line, as a Postgres does.
  const programs = [folder.database, 'other'].map((name) =>
    spawn('sh', ['-c', 'sleep 60; exit', name]),
  );
  stops.unshift(async () => programs.forEach((program) => void program.kill()));
  mkdirSync(folder.database);
  const record = join(folder.database, 'postmaster.pid');
  const ports: (number | null)[] = [];
  for (const { pid } of programs) {
    writeFileSync(record, `${pid}\n${folder.database}\n1\n5555\n`);
    ports.push(await MemoryPostgres.running_port(folder));
  }
  expect(ports).toEqual([5555, null]);
  await (await make('1')).run(SETTINGS);
  expect(calls().join()).not.toContain('pg_ctl');
  expect(existsSync(record)).toBe(false);
  expect(readFileSync(join(folder.pages, 'note.md'), 'utf8')).toBe('restored');
  expect(existsSync(join(folder.files, 'picture.png'))).toBe(true);
  expect(calls().filter((call) => /^pg_restore .*--dbname/.test(call))).toEqual([
    expect.stringContaining(join(folder.copy, 'database.dump')),
  ]);
  expect(readFileSync(folder.pages_before_agent, 'utf8')).toBe('of the copy');
  expect(folder.read_state()).toMatchObject({
    went_back_to: Date.UTC(2026, 2, 1, 12) / 1000,
    gbrain_token: 'gbrain_token',
    agents_login: { client_id: 'gbrain_agents' },
  });
  expect(existsSync(folder.load_copy_mark)).toBe(false);
  expect(calls().filter((call) => call.includes('set-path'))).toEqual([
    `gbrain sources set-path default ${folder.pages}`,
    `gbrain sources set-path quo-1 ${join(folder.outside_pages, 'quo-1')}`,
    'gbrain sources set-path gmail-1 --clear',
  ]);
});

// Risk: agents do not find a page from outside, or a stop waits for the hours of a first reading.
// Risk: claims use tokens while they are off, never come from outside, or a lost answer looks saved.
test('a reading adds its source once, and a stop ends it', async () => {
  const { brain: make, folder, calls, reads_for_hours } = home();
  folder.change_state({
    gbrain_version: '1',
    applied_settings: { 'dream.patterns.enabled': 'false' },
  });
  const brain = await make('1');
  await brain.run(SETTINGS);
  expect(calls()).toContain('gbrain config set memory.auto_writeback off');
  const read_skill = (name: string) => brain.use('get_skill', { name });
  const list = async (input = {}) => JSON.parse((await brain.use('list_skills', input)).text);
  expect(await list()).toMatchObject({
    count: 2,
    skills: [{ name: 'published' }, { name: 'garden-plans' }],
  });
  expect((await list({ schema_version: 2 })).count).toBe(1);
  expect((await read_skill('skills/garden-plans/hardening.md')).text).toBe('More instructions.\n');
  expect(await read_skill('docs/absent-example.md')).toMatchObject({
    is_error: true,
    text: expect.stringContaining('not shipped'),
  });
  expect((await read_skill('published')).text).toBe('Published revision');
  expect((await read_skill('garden-plans')).text).toBe('Bundled instructions');
  for (const name of [
    'missing',
    '../skills/garden-plans',
    'skills/../outside.md',
    'skills/published/SKILL.md',
  ])
    expect((await read_skill(name)).is_error).toBe(true);
  expect((await brain.use('get_skill', { name: 'garden-plans', revision: 'old' })).is_error).toBe(
    true,
  );
  const hidden = vi.spyOn(brain, 'commands').mockResolvedValueOnce([]);
  await expect(read_skill('garden-plans')).rejects.toThrow('no such command');
  hidden.mockRestore();
  const applied = folder.read_state()!.applied_settings;
  folder.change_state({ applied_settings: { ...applied, 'mcp.publish_skills': 'false' } });
  expect((await read_skill('garden-plans')).is_error).toBe(true);
  expect((await list()).count).toBe(1);
  expect((await read_skill('skills/garden-plans/hardening.md')).is_error).toBe(true);
  folder.change_state({ applied_settings: applied });
  expect(calls().find((line) => line.includes('register-client'))).not.toContain(
    'bound-slug-prefixes',
  );
  const login = folder.read_state()!.agents_login!;
  folder.change_state({
    agents_login: { client_id: login.client_id, client_secret: login.client_secret },
  });
  const nights = () => calls().filter((call) => call.startsWith('gbrain dream'));
  await brain.night();
  expect(calls()).toContain('gbrain config set cycle.propose_takes.enabled false');
  expect(calls().filter((call) => call.startsWith('gbrain config set dream.'))).toEqual([
    'gbrain config set dream.patterns.enabled true',
    'gbrain config set dream.patterns.source_slug_prefix sources/notes',
  ]);
  const account_nights = (claims: boolean) =>
    ['quo-1', 'gmail-1', 'slack-1'].map((id) => {
      const phases =
        id === 'quo-1'
          ? 'lint backlinks sync extract extract_facts recompute_emotional_weight extract_atoms consolidate conversation_facts_backfill enrich_thin schema-suggest'
          : 'extract extract_facts recompute_emotional_weight';
      return `gbrain dream --source ${id} --phase ${phases.replaceAll(' ', ' --phase ')}${claims ? ' --phase propose_takes' : ''} --json`;
    });
  const shared = 'gbrain dream --source default --json';
  expect(nights()).toEqual([shared, ...account_nights(false)]);
  for (const name of ['publish_skills', 'publish_advisor'])
    expect(calls()).toContain('gbrain config set mcp.' + name + ' true');
  const skill = await brain.use_for_learning('get_skill', { name: 'memory-care' });
  expect(skill.text).toContain('How to correct.');
  await Promise.all([brain.commands(), brain.use('search', {})]);
  // No agent can make a rule, although GBrain offers the command.
  const memory_agent = {
    commands: () => brain.commands(),
    use: brain.use_for_learning.bind(brain),
  };
  expect((await brain.commands()).map(({ name }) => name)).not.toContain('correct');
  for (const refused of [
    await brain.use('correct', { rule: 'Always rye.' }),
    await brain.use_for_learning('correct', { rule: 'Always rye.' }),
  ])
    expect(refused).toMatchObject({ is_error: true, text: expect.stringContaining('no rules') });
  const asked_by_agent = await answer_tools(
    { ...memory_agent, skills_folder: null },
    {
      id: 1,
      method: 'tools/call',
      params: { name: 'use_command', arguments: { name: 'correct' } },
    },
  );
  expect(JSON.stringify(asked_by_agent)).toContain('Regular Staff has no rules');
  const lists = () => calls().filter((call) => call === 'tools/list');
  expect(lists()).toHaveLength(1);
  await brain.run({
    ...SETTINGS,
    suggests_claims: true,
    saves_during_chat: true,
    publish_skills: false,
    publish_advisor: false,
    models: { ...SETTINGS.models, deep: { name: 'deep' } },
  });
  for (const name of ['publish_skills', 'publish_advisor'])
    expect(calls()).toContain('gbrain config set mcp.' + name + ' false');
  await brain.use('search', {});
  expect(lists()).toHaveLength(2);
  expect(calls()).toContain('gbrain config set models.tier.deep litellm:deep');
  expect(calls()).toContain('gbrain config set memory.auto_writeback salient');
  expect(calls()).toContain('gbrain auth rescope-client gbrain_agents --bound-slug-prefixes none');
  expect(folder.read_state()?.agents_login?.folder_limits_removed).toBe(true);
  await brain.night();
  expect(nights().slice(4)).toEqual([shared, ...account_nights(true)]);
  expect(brain.is_archived('github-2')).toBe(true);
  await brain.archive('github-2', false);
  expect(brain.is_archived('github-2')).toBe(false);
  await brain.archive('gmail-1', true);
  expect(brain.is_archived('gmail-1')).toBe(true);
  expect(calls()).toContain('gbrain sources archive gmail-1');
  expect(calls()).toContain('gbrain sources restore github-2');
  await expect(brain.archive('default', true)).rejects.toThrow('No such');
  const claims = await brain.claims();
  expect(claims).toEqual([
    {
      ...{ id: 7, source_id: 'slack-1', page: 'Shop floor', text: 'Rye sells', holder: 'brain' },
      ...{ weight: 0.8, found_at: Date.UTC(2026, 11, 25, 0, 0, 10) / 1000 },
    },
  ]);
  const accepts = (id: number) => brain.judge({ ...claims[0]!, id }, true);
  expect([await accepts(7), await accepts(8), await accepts(9)]).toEqual([true, true, false]);
  await expect(brain.judge(claims[0]!, false)).rejects.toThrow('still being written');
  const page = { slug: 'x/7', type: 'tweet', title: 'A "post"', date: '2026-12-24' } as const;
  const read = (text: string, id = 'x-1') =>
    brain.read({ id, from: { pages: [{ ...page, text }] } });
  // Simultaneous reads register each source once.
  await Promise.all([read('one'), read('one', 'x-2'), read('one', 'x-3')]);
  for (const id of ['x-1', 'x-2', 'x-3']) await read('two', id);
  expect(readFileSync(join(folder.outside_pages, 'x-1/x/7.md'), 'utf8')).toBe(
    '---\ntype: "tweet"\ntitle: "A \\"post\\""\ndate: "2026-12-24"\n---\n\ntwo\n',
  );
  const syncs = () => calls().filter((call) => call.startsWith('gbrain sync'));
  const added = calls().filter((call) => call.startsWith('gbrain sources add'));
  expect(added.sort()).toEqual(
    ['x-1', 'x-2', 'x-3'].map((id) =>
      expect.stringMatching(new RegExp(`^gbrain sources add ${id} .*--federated$`)),
    ),
  );
  expect(syncs()).toHaveLength(6);
  const full = {
    id: 'fireflies-full',
    from: {
      summary_id: 'fireflies-old',
      options: ['--kind', 'meetings', '--transcript', 'full'],
      environment: {},
    },
  };
  const refusal = join(reads_for_hours, '..', 'no-transcript');
  writeFileSync(refusal, '');
  expect(await brain.read(full)).toBe('access_denied');
  expect(syncs().slice(-2)).toEqual([
    'gbrain sync --source fireflies-full',
    'gbrain sync --source fireflies-old',
  ]);
  expect(calls()).not.toContain('gbrain sources set-sync fireflies-old off');
  unlinkSync(refusal);
  await brain.read(full);
  await brain.read(full);
  expect(syncs().slice(-2)).toEqual([
    'gbrain sync --source fireflies-full',
    'gbrain sync --source fireflies-full',
  ]);
  expect(
    calls().filter((call) => call === 'gbrain sources set-sync fireflies-old off'),
  ).toHaveLength(1);
  expect(calls()).not.toContain('gbrain sources archive fireflies-old');
  // The log says why and how many, and never which chat.
  await expect(brain.read_mac('imessage', { port: 1, key: 'k' }, 'UTC')).rejects.toThrow(
    /^connector_item_failures, 1$/,
  );
  writeFileSync(reads_for_hours, '');
  const reading = expect(read('three')).rejects.toThrow();
  await vi.waitFor(() => expect(syncs()).toHaveLength(12));
  await brain.stop();
  await reading;
  expect(brain.activity).toBe('off');
  await a_pdf_gives_its_words_and_pictures();
  await a_photo_of_an_iphone_becomes_a_png();
});

/**
 * Risk: an ad with words loses its photo, or each page of a long text goes to the model as a picture.
 * Risk: Japanese words are lost because the PDF does not hold their font, and nobody is told.
 * Risk: a PDF from outside is read in a process that has the keys of the home.
 */
async function a_pdf_gives_its_words_and_pictures() {
  const words =
    'BT /F 14 Tf 72 700 Td (Warm tea for cold hills. Packed by hand in small tins, and ready in ' +
    'four minutes at any height that you climb.) Tj ET\n';
  const white_sheet_and_lines =
    '1 g 0 0 612 792 re f 0 g 72 690 m 500 690 l S 72 680 400 0.8 re f\n';
  const japanese = '温かいお茶を高い丘のために手で包みました。'.repeat(3);
  const hex = (text: string) => Buffer.from(text, 'utf16le').swap16().toString('hex');
  const contents = [
    words + 'q 300 0 0 200 72 300 cm /Photo Do Q',
    white_sheet_and_lines + words,
    words +
      '1 0.4 0 rg 100 200 m 300 500 l 500 200 l f BT /F 14 Tf 72 100 Td (A sip of moun-) Tj 0 -16 Td (tain air.) Tj ET',
    `BT /Japanese 9 Tf 20 700 Td <${hex(japanese)}> Tj ET`,
    `BT /Unknown 9 Tf 20 700 Td <${hex(japanese)}> Tj ET`,
    words + [660, 640, 620].map((y) => `72 ${y} m 400 ${y} l S\n`).join(''),
    words + '72 660 m 400 660 l S 72 660 m 72 600 l S\n',
    // Lines under three words, and one under a title.
    words +
      '72 695 m 110 695 l S 150 680 m 190 680 l S 90 665 m 150 665 l S 72 720 m 500 720 l S\n',
  ];
  const stream = (values: string, data: string) =>
    `<<${values}/Length ${data.length}>>stream\n${data}\nendstream`;
  const no_font = (first: number, encoding: string, ordering: string) => [
    `<</Type/Font/Subtype/Type0/BaseFont/No/Encoding/${encoding}/DescendantFonts[${first + 1} 0 R]>>`,
    `<</Type/Font/Subtype/CIDFontType0/BaseFont/No/CIDSystemInfo<</Registry(Adobe)/Ordering(${ordering})/Supplement 2>>/FontDescriptor ${first + 2} 0 R>>`,
    '<</Type/FontDescriptor/FontName/No/Flags 4/FontBBox[0 0 1000 900]/ItalicAngle 0/Ascent 800/Descent 0/CapHeight 700/StemV 80>>',
  ];
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${contents.length}/Kids[${contents.map((_, index) => `${11 + index * 2} 0 R`).join(' ')}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    stream(
      '/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode',
      'C85A14>',
    ),
    ...no_font(5, 'UniJIS-UCS2-H', 'Japan1'),
    ...no_font(8, 'Identity-H', 'Identity'),
    ...contents.flatMap((content, index) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${12 + index * 2} 0 R/Resources<</Font<</F 3 0 R/Japanese 5 0 R/Unknown 8 0 R>>/XObject<</Photo 4 0 R>>>>>>`,
      stream('', content),
    ]),
  ];
  const lock = `<</Filter/Standard/V 1/R 2/O<${'41'.repeat(32)}>/U<${'42'.repeat(32)}>/P -4>>`;
  const { folder } = home();
  mkdirSync(folder.temporary, { recursive: true });
  const read = (all: readonly string[], more = '') => {
    const path = join(folder.temporary, 'ad.pdf');
    const body = all.map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`).join('');
    writeFileSync(
      path,
      `%PDF-1.4\n${body}trailer<</Size ${all.length + 1}/Root 1 0 R${more}>>\n%%EOF`,
    );
    return read_media(
      { ...access, signal: new AbortController().signal, home_environment: {} },
      path,
      async ({ data }) => void pictures.push(Buffer.from(data, 'base64')),
    );
  };
  const pictures: Buffer[] = [];
  const children = new ChildProcesses();
  const spawn = vi.spyOn(children, 'spawn');
  const access = { children, folder, program: 'gbrain' };
  const { text, pictures: count } = await read(objects);
  const pages = text.split('\f');
  expect(text.match(/Warm tea for cold hills/g)).toHaveLength(6);
  expect(pages[2]).toContain('A sip of moun-\ntain air.');
  expect(pages[3]).toBe(japanese);
  expect(pages.findIndex((page) => page.includes('could not be read'))).toBe(4);
  expect(text.match(/could not be read/g)).toHaveLength(1);
  // The photo, the drawing, the unknown letters and two tables. Single lines stay text.
  expect(count).toBe(5);
  expect(pictures.map((picture) => picture.subarray(1, 4).toString())).toEqual(
    Array(5).fill('PNG'),
  );
  expect(spawn.mock.calls.map(([, , options]) => options!.env)).toEqual([{}]);

  await expect(
    read([...objects, lock], `/Encrypt ${objects.length + 1} 0 R/ID[<01><01>]`),
  ).rejects.toThrow(PdfNeedsPassword);
  await expect(read([])).rejects.toThrow('corrupted');
  expect(readdirSync(folder.temporary)).toEqual(['ad.pdf']);
}

/**
 * Risk: the agent cannot open a photo of an iPhone, or sees it with false colors.
 * Risk: GBrain reads a photo from outside in a process that has the keys of the home.
 */
async function a_photo_of_an_iphone_becomes_a_png() {
  const { folder } = home();
  mkdirSync(folder.temporary, { recursive: true });
  const part = (name: string, bytes: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, Buffer.from(name), bytes, Buffer.alloc(4)]);
  };
  // Five equal rows of two points, each packed in another one of the five ways of PNG.
  const rows = [
    [0, 10, 20, 30, 255, 40, 50, 60, 255],
    [1, 10, 20, 30, 255, 30, 30, 30, 0],
    [2, 0, 0, 0, 0, 0, 0, 0, 0],
    [3, 5, 10, 15, 128, 15, 15, 15, 0],
    [4, 0, 0, 0, 0, 0, 0, 0, 0],
  ];
  const made = Buffer.concat([
    Buffer.alloc(8),
    part('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 5, 8, 6, 0, 0, 0])),
    part('IDAT', deflateSync(Buffer.from(rows.flat()))),
  ]);
  const program = join(folder.temporary, 'gbrain.mjs');
  const read = async (answer: object) => {
    writeFileSync(
      program,
      `#!${process.execPath}
import { readFileSync, writeSync } from 'node:fs';
const asked = readFileSync(0);
const start = 4 + asked.readUInt32BE(0);
const { ext } = JSON.parse(asked.toString('utf8', 4, start));
const names = Object.keys(process.env).filter((name) => !name.startsWith('__CF'));
if (ext !== '.heic' || asked.toString('utf8', start) !== 'photo' || names.join() !== 'GBRAIN_INTERNAL_IMAGE_DECODE') process.exit(1);
const answer = Buffer.from(${JSON.stringify(JSON.stringify(answer))});
const length = Buffer.alloc(4);
length.writeUInt32BE(answer.length);
writeSync(1, Buffer.concat([length, answer, Buffer.from('${made.toString('base64')}', 'base64')]));
`,
      { mode: 0o700 },
    );
    const photo = join(folder.temporary, 'photo.heic');
    writeFileSync(photo, 'photo');
    const pictures: { mimeType: string; data: string }[] = [];
    await read_media(
      {
        ...{ children: new ChildProcesses(), folder, program, home_environment: {} },
        signal: new AbortController().signal,
      },
      photo,
      async (picture) => void pictures.push(picture),
    );
    return pictures;
  };
  const [picture, ...others] = await read({ ok: true });
  expect(others).toEqual([]);
  expect(picture!.mimeType).toBe('image/png');
  const png = Buffer.from(picture!.data, 'base64');
  const at = png.indexOf('IDAT');
  expect([...inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)))]).toEqual(
    rows.flatMap(() => [0, 10, 20, 30, 40, 50, 60]),
  );
  await expect(read({ ok: false, message: 'broken' })).rejects.toThrow('broken');
  expect(readdirSync(folder.temporary).sort()).toEqual(['gbrain.mjs', 'photo.heic']);
}

// Risk: a new GBrain changes the only database, so the older Regular Staff cannot open it any more.
// Risk: the notes from after the update are gone on the way back.
// Risk: a file that differs from the checksum of the release is unpacked, or stays and counts later.
// Risk: a lost line starts the download from the beginning, or puts its parts together wrongly.
// Risk: a way back needs the internet, or a prepared update loses its file to another one.
test('a new version copies the database first, and the older version gets that copy back', async () => {
  const {
    app,
    brain: make,
    folder,
    calls,
    cut_off_mark,
    free_ram,
    public_files,
    answer,
    setup_failed,
  } = home();
  const note = join(folder.pages, 'note.md');
  const mark_of_owner = join(folder.pages, '.gbrain-owner.json');
  const run = async (version: string) => {
    const brain = await make(version);
    await brain.run(SETTINGS);
    await brain.stop();
  };
  // A start without room freezes a small home, so then nothing starts, first and later.
  const refused = async (version: string, needed_bytes: number) => {
    free_ram.mockResolvedValueOnce(needed_bytes - 1);
    await expect(run(version)).rejects.toMatchObject({
      free_bytes: needed_bytes - 1,
      needed_bytes,
    });
  };
  await refused('1', FIRST_START_BYTES);
  expect(existsSync(folder.programs)).toBe(false);
  expect(existsSync(folder.database)).toBe(false);
  await run('1');
  const setups = () =>
    calls().filter((line) => line.startsWith('gbrain setup codex --shape personal'));
  expect(setups()).toHaveLength(1);
  folder.change_state({ personal_pages_created: false });
  writeFileSync(setup_failed, '');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const running = await make('1');
    await running.run(SETTINGS);
    expect(running.activity).toBe('on');
    expect(folder.read_state()?.personal_pages_created).toBe(false);
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('next start'),
      expect.stringContaining('Missing template'),
    );
    await running.stop();
  } finally {
    logged.mockRestore();
    rmSync(setup_failed);
  }
  await run('1');
  expect(folder.read_state()?.personal_pages_created).toBe(true);
  await run('1');
  expect(setups()).toHaveLength(3);
  await refused('1', LATER_START_BYTES);
  const unpacked = () => readdirSync(folder.programs);
  const [first] = unpacked();
  writeFileSync(note, 'old');
  const mail = join(folder.clones, 'gmail-1/mail.md');
  mkdirSync(dirname(mail), { recursive: true });
  writeFileSync(mail, 'old');
  await refused('2', FIRST_START_BYTES);
  expect(unpacked()).toEqual([first]);
  // A broken file or a full disk leaves only the old programs, and nothing of a sudden stop stays.
  await app('2');
  const packed = () => readdirSync(folder.packed_programs);
  const [first_packed] = packed();
  const whole = public_files['2']!;
  const one_byte_changed = Buffer.from(whole);
  one_byte_changed[one_byte_changed.length >> 1]! ^= 1;
  const calls_before = calls();
  mkdirSync(join(folder.programs, '.unfinished/gbrain'), { recursive: true });
  const refuses = async (reason: new () => Error, requests: number) => {
    answer.mockClear();
    await expect(run('2')).rejects.toThrow(reason);
    expect(answer).toHaveBeenCalledTimes(requests);
    expect(unpacked()).toEqual([first]);
    expect(packed()).toEqual([first_packed]);
    expect(calls()).toEqual(calls_before);
  };
  for (const broken of [one_byte_changed, whole.subarray(0, -9), Buffer.concat([whole, whole])]) {
    public_files['2'] = broken;
    await refuses(ProgramsAreDamaged, 1);
  }
  public_files['2'] = whole;
  const sha256 = createHash('sha256').update(whole).digest('hex');
  writeFileSync(join(folder.packed_programs, `${sha256}.tar.zst`), one_byte_changed);
  await refuses(ProgramsAreDamaged, 0);
  answer.mockRejectedValueOnce(new TypeError('fetch failed'));
  await refuses(ProgramsDidNotCome, 1);
  const disk = vi.spyOn(files, 'statfs').mockResolvedValue({ bavail: 1, bsize: 1 } as never);
  syncBuiltinESMExports();
  await expect(run('2')).rejects.toThrow(DiskIsFull);
  expect(unpacked()).toEqual([first]);
  disk.mockRestore();
  syncBuiltinESMExports();
  // A full disk, for example: without a whole copy nothing changes, and no half copy stays.
  renameSync(folder.choices_file, `${folder.choices_file}.away`);
  await expect((await make('2')).run(SETTINGS)).rejects.toThrow('ENOENT');
  expect(existsSync(`${folder.copy_before_update}.new`)).toBe(false);
  expect(folder.read_state()).toMatchObject({ gbrain_version: '1', database_is_changing: false });
  expect(calls().join()).not.toContain('apply-migrations');
  renameSync(`${folder.choices_file}.away`, folder.choices_file);
  const updated_at = Math.floor(Date.now() / 1000);
  // Two updates are prepared, and the person presses the older one.
  answer.mockClear();
  const app_3 = await app('3');
  const file_3 = public_files['3']!;
  const half = file_3.length >> 1;
  const lost_line = async function* () {
    yield new Uint8Array(file_3.subarray(0, half));
    // An error throws away what nobody has read yet.
    await new Promise((read) => setTimeout(read, 100));
    throw new TypeError('terminated');
  };
  answer.mockResolvedValueOnce(new Response(Readable.toWeb(Readable.from(lost_line())) as never));
  answer.mockResolvedValueOnce(
    new Response(new Uint8Array(file_3.subarray(half)), {
      status: 206,
      headers: { 'content-range': `bytes ${half}-${file_3.length - 1}/${file_3.length}` },
    }),
  );
  await get_programs_of_update(folder, app_3, new AbortController().signal);
  expect(answer.mock.calls.map(([, headers]) => headers.get('range'))).toEqual([
    null,
    `bytes=${half}-`,
  ]);
  await run('2');
  expect(packed()).toHaveLength(3);
  expect(unpacked()).toEqual([expect.not.stringContaining(first!)]);
  const steps = calls().filter((call) => /copy-before-update|apply-migrations/.test(call));
  expect(steps).toEqual([
    expect.stringMatching(/^pg_dump/),
    expect.stringMatching(/^pg_dump/),
    expect.stringContaining('apply-migrations'),
  ]);
  writeFileSync(note, 'changed by the new version');
  writeFileSync(mail, 'read by the new version');
  expect(folder.read_state()?.went_back_to).toBeUndefined();
  rmSync(join(await app('3'), '../3'), { recursive: true });
  await run('1');
  expect(answer).toHaveBeenCalledTimes(2);
  expect(packed()).toHaveLength(2);
  expect(unpacked()).toEqual([first]);
  expect(folder.read_state()?.went_back_to).toBeGreaterThanOrEqual(updated_at);
  expect(readFileSync(note, 'utf8')).toBe('old');
  expect(readFileSync(mail, 'utf8')).toBe('old');
  const loaded = () => calls().filter((call) => /^pg_restore .*--dbname/.test(call));
  const before_update = expect.stringContaining(join(folder.copy_before_update, 'database.dump'));
  expect(loaded()).toEqual([before_update]);
  const kept = () =>
    readdirSync(folder.root).filter((name) => name.startsWith('copy-before-going-back'));
  expect(kept()).toHaveLength(1);
  const newest = join(folder.root, kept()[0]!);
  expect(readFileSync(join(newest, 'pages/note.md'), 'utf8')).toBe('changed by the new version');
  expect(existsSync(join(newest, 'database.dump'))).toBe(true);

  // The next update fails in the middle of the change, and the version in the state is still old.
  writeFileSync(note, 'saved just before the update');
  writeFileSync(mark_of_owner, 'this home');
  writeFileSync(cut_off_mark, '');
  await expect((await make('2')).run(SETTINGS)).rejects.toThrow('apply-migrations');
  rmSync(cut_off_mark);
  writeFileSync(note, 'half changed');
  await run('1');
  expect(loaded()).toEqual([before_update, before_update]);
  expect(readFileSync(note, 'utf8')).toBe('saved just before the update');
  expect(readFileSync(mark_of_owner, 'utf8')).toBe('this home');
  await run('1');
  expect(loaded()).toHaveLength(2);
  expect(kept()).toHaveLength(1);
}, 30_000);

// Risk: GBrain refuses a copy that caught a save, two copies mix, or a failed one takes the good one.
test('a copy waits for unfinished work and for another copy, and a failed one leaves the old one', async () => {
  const { folder } = home();
  writeFileSync(join(folder.pages, 'note.md'), 'note');
  let dumps = 0;
  let at_once = 0;
  const postgres = {
    async dump(file: string, on_moment?: (stop: () => void) => void) {
      expect(++at_once).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(file, `dump ${++dumps}`);
      if (dumps === 2) writeFileSync(join(folder.pages, 'note.md'), 'saved before the moment');
      const stopped = new Promise<void>((resolve) => on_moment?.(resolve));
      await (dumps === 2 ? stopped : new Promise((resolve) => setTimeout(resolve, 100)));
      writeFileSync(join(folder.pages, `later-${dumps}.md`), 'saved after the moment');
      at_once--;
    },
    async read_rows(dump: string, _table: string, read: (row: Record<string, string>) => void) {
      const caught = readFileSync(dump, 'utf8') === 'dump 1';
      read({ state: caught ? 'running' : 'committed', recovery: '\\N' });
    },
  };
  const begins = postgres.dump.bind(postgres);
  let last_dump = 0;
  postgres.dump = (...input) => {
    last_dump = Date.now();
    return begins(...input);
  };
  await Promise.all([renew_copy(folder, postgres), renew_copy(folder, postgres)]);
  // Work that ends during the copy is not in it.
  expect(Date.parse(folder.read_copy_facts(folder.copy)!.copied_at)).toBeLessThanOrEqual(last_dump);
  const copied = () => readFileSync(join(folder.copy, 'database.dump'), 'utf8');
  expect(dumps).toBe(4);
  expect(copied()).toBe('dump 4');
  expect(readFileSync(join(folder.copy, 'pages/note.md'), 'utf8')).toBe('saved before the moment');
  expect(existsSync(join(folder.copy, 'pages/later-4.md'))).toBe(false);
  expect(existsSync(folder.copy_failed_mark)).toBe(false);
  const refused: typeof postgres = {
    ...postgres,
    read_rows: async (_dump, _table, read) => read({ new_name: 'running' }),
  };
  await expect(renew_copy(folder, refused)).rejects.toThrow('GBrain changed its table');
  expect(copied()).toBe('dump 4');
  expect(existsSync(folder.copy_failed_mark)).toBe(true);
  expect(existsSync(`${folder.copy}.new`)).toBe(false);
  await renew_copy(folder, postgres);
  expect(existsSync(folder.copy_failed_mark)).toBe(false);
});

// Risk: a search service that is away keeps the memory off, or its pages are never sent later.
// Risk: GBrain opens the database while it still holds the search data of another service.
test('another search service gets all pages once, and one that is away stops nothing', async () => {
  const { brain: make, folder, calls, service_is_away, page_gone } = home();
  const brain = await make('1');
  const moves = () => calls().filter((call) => /migrate.*--yes|^gbrain serve/.test(call));
  const search = (service: 'voyage' | 'openai', key: string) =>
    brain.run({ ...SETTINGS, search: { service, key, address: 'http://127.0.0.1:1/v1' } });
  const image = 'a'.repeat(64) + '.png';
  mkdirSync(join(folder.files, 'projects/weather'), { recursive: true });
  writeFileSync(join(folder.files, 'projects/weather', image), 'umbrella');
  writeFileSync(join(folder.files, 'projects/weather', 'draft.png'), 'unshared');
  writeFileSync(
    join(folder.files, 'projects/weather', 'b'.repeat(64) + '.png'),
    'no longer linked',
  );
  await search('voyage', 'pass');
  const sent = (key: string) =>
    vi.waitFor(() => expect(folder.read_state()?.applied_search_key).toBe(key));
  await sent('pass');
  await vi.waitFor(() => expect(folder.read_state()?.applied_picture_key).toBe('pass'));
  expect(calls().filter((call) => call.startsWith('gbrain import'))).toEqual([
    'gbrain import ' + join(folder.files, 'projects/weather', image) + ' --source default --json',
  ]);
  expect(calls()).toContain(
    'gbrain link projects/weather ' + image + ' --context Original picture',
  );
  await search('voyage', 'pass');
  expect(calls().filter((call) => call.startsWith('gbrain import'))).toHaveLength(1);
  // The import copied the picture. A second try finds the page gone and still takes the copy away.
  for (const is_gone of [false, true]) {
    writeFileSync(join(folder.pages, image), 'umbrella');
    if (is_gone) writeFileSync(page_gone, '');
    await brain.remove_picture(image);
    expect(existsSync(join(folder.pages, image))).toBe(false);
  }
  expect(calls()).toContain(`gbrain delete ${image} --purge --force --source-id default`);
  // Refused photos stop neither the other pictures nor the text index, and they are sent again.
  const refused = ['0', 'f'].map((letter) =>
    join(folder.files, 'projects/weather', letter.repeat(64) + '.heic'),
  );
  for (const photo of refused) writeFileSync(photo, 'too large');
  folder.change_state({ applied_picture_key: null });
  const imports = () => calls().filter((call) => call.startsWith('gbrain import'));
  // Imports log when they start, but the batch reports refused pictures only after it finishes.
  const logged = vi.spyOn(console, 'error');
  try {
    await search('voyage', 'pass');
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        'Better search does not have all pages yet',
        new Error('GBrain could not index the picture'),
      ),
    );
  } finally {
    logged.mockRestore();
  }
  expect(imports()).toHaveLength(4);
  for (const photo of refused) rmSync(photo);
  expect(folder.read_state()).toMatchObject({
    applied_search_key: 'pass',
    applied_picture_key: null,
  });
  await search('voyage', 'pass');
  await vi.waitFor(() => expect(folder.read_state()?.applied_picture_key).toBe('pass'));
  expect(imports()).toHaveLength(5);
  expect(moves()).toEqual([
    expect.stringMatching(/voyage:voyage-4.*--no-embed/),
    expect.stringContaining('serve'),
    expect.not.stringContaining('--no-embed'),
  ]);
  writeFileSync(service_is_away, '');
  await search('openai', 'other');
  expect(brain.activity).toBe('on');
  expect(folder.read_state()?.applied_search_service).toBe('voyage');
  rmSync(service_is_away);
  await search('openai', 'other');
  await sent('other');
  expect(folder.read_state()?.applied_search_service).toBe('openai');
});
