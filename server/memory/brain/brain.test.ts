import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { MemoryFolder } from '../folder.ts';
import { Brain } from './brain.ts';

/** Stands in for GBrain and for each program of Postgres. It writes down each call. */
const PROGRAM = `#!/bin/sh
name=$(basename "$0")
echo "$name $*" >> "$(dirname "$0")/calls"
case "$name $1" in
  "initdb "*) mkdir -p "$2" ;;
  "postgres "*) exec sleep 600 ;;
  "pg_dump "*) while [ "$1" != --file ]; do shift; done; echo dump > "$2" ;;
  "gbrain auth") echo gbrain_token ;;
  "gbrain sources") echo '{"admin_state":"a","owner_epoch":"1","manifest":{"digest":"d"},"sources":[{"id":"default","local_path":"/old/pages"},{"id":"quo-1","local_path":"/old/outside-pages/quo-1"},{"id":"gmail-1","local_path":"/old/brain/.gbrain/clones/gmail-1"},{"id":"slack-1","local_path":null}]}' ;;
  "gbrain sync") if [ -e "$(dirname "$0")/reads-for-hours" ]; then exec sleep 600; fi ;;
  "gbrain jobs") exec sleep 600 ;;
  "gbrain migrate")
    [ -e "$(dirname "$0")/service-is-away" ] && exit 1
    echo '{"db_plane":{"model":null},"column_dims":1024,"plan":{"worst_case_authorization":{"usd":1,"prior_debited_usd":0}}}' ;;
  "gbrain serve") exec node -e '
    require("http").createServer(async (request, response) => {
      let body = "";
      for await (const part of request) body += part;
      const text = body && JSON.parse(body).params.name;
      response.end(JSON.stringify({ result: { content: [{ type: "text", text }] } }));
    }).listen(Number(process.argv[1]), "127.0.0.1");
  ' "$4" ;;
esac
`;
const SETTINGS = {
  time_zone: 'UTC',
  models: {
    small: { name: 'small', program: null },
    middle: { name: 'middle', program: null },
    small_model_takes_facts: true,
  },
  search: null,
  answers: { address: 'http://127.0.0.1:1/v1', key: 'key' },
};
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
function home() {
  const root = mkdtempSync(join(tmpdir(), 'memory-brain-'));
  const programs = join(root, 'programs');
  mkdirSync(programs);
  writeFileSync(join(programs, 'program'), PROGRAM);
  chmodSync(join(programs, 'program'), 0o700);
  const program = (name: string) => {
    if (!existsSync(join(programs, name))) symlinkSync('program', join(programs, name));
    return join(programs, name);
  };
  const folder = new MemoryFolder(join(root, 'planner.db'));
  folder.make();
  writeFileSync(folder.choices_file, '{}');
  stops.push(async () => rmSync(root, { recursive: true, force: true }));
  return {
    folder,
    service_is_away: join(programs, 'service-is-away'),
    reads_for_hours: join(programs, 'reads-for-hours'),
    calls: () => readFileSync(join(programs, 'calls'), 'utf8').split('\n'),
    brain(gbrain_version: string) {
      const brain = new Brain({
        folder,
        gbrain_version,
        programs: { gbrain: program('gbrain'), postgres: program },
        children: new ChildProcesses(),
        home_environment: { PATH: process.env.PATH },
        activity_changed: () => {},
      });
      stops.unshift(() => brain.stop({ deadline: monotonic_seconds() + 20 }));
      return brain;
    },
  };
}

// Risk: one GBrain or Postgres that ends leaves the memory off, or a missing model stops searches.
test('a program that ends starts again, and the memory works without a model', async () => {
  const { brain: make, folder } = home();
  const brain = make('1');
  await brain.run(SETTINGS);
  const answers = async () => {
    expect((await brain.use('search', {})).text).toBe('search');
  };
  await answers();
  const { processes } = JSON.parse(readFileSync(join(folder.root, 'processes.json'), 'utf8')) as {
    processes: [number, string][];
  };
  expect(processes).toHaveLength(3);
  for (const [pid] of processes) process.kill(pid, 'SIGKILL');
  await expect(brain.use('search', {})).rejects.toThrow();
  await vi.waitFor(answers, { timeout: 15_000, interval: 100 });
  await brain.run({ ...SETTINGS, models: null });
  expect(brain.activity).toBe('on');
  await answers();
});

// Risk: a restored home starts with an empty memory, saves with the token of the old home, or
// GBrain does not start because a source outside still has its folder in the old home.
test('a restored copy loads once, with its notes and a new token', async () => {
  const { brain: make, folder, calls } = home();
  folder.change_state({ gbrain_version: '1', gbrain_token: 'gbrain_old' });
  mkdirSync(join(folder.copy, 'pages'), { recursive: true });
  writeFileSync(join(folder.copy, 'pages/note.md'), 'restored');
  writeFileSync(join(folder.copy, 'version.json'), '{"gbrain_version":"1"}');
  writeFileSync(folder.load_copy_mark, '');
  writeFileSync(join(folder.pages, 'note.md'), 'before');
  await make('1').run(SETTINGS);
  expect(readFileSync(join(folder.pages, 'note.md'), 'utf8')).toBe('restored');
  expect(calls().filter((call) => call.startsWith('pg_restore'))).toEqual([
    expect.stringContaining(join(folder.copy, 'database.dump')),
  ]);
  expect(folder.read_state()?.gbrain_token).toBe('gbrain_token');
  expect(existsSync(folder.load_copy_mark)).toBe(false);
  expect(calls().filter((call) => call.includes('set-path'))).toEqual([
    `gbrain sources set-path default ${folder.pages}`,
    `gbrain sources set-path quo-1 ${join(folder.outside_pages, 'quo-1')}`,
    'gbrain sources set-path gmail-1 --clear',
  ]);
});

// Risk: agents do not find a page from outside, or a stop waits for the hours of a first reading.
test('a reading adds its source once, and a stop ends it', async () => {
  const { brain: make, folder, calls, reads_for_hours } = home();
  const brain = make('1');
  await brain.run(SETTINGS);
  const page = { slug: 'x/7', type: 'tweet', title: 'A "post"', date: '2026-12-24' } as const;
  const read = (text: string) => brain.read({ id: 'x-1', from: { pages: [{ ...page, text }] } });
  await read('one');
  await read('two');
  expect(readFileSync(join(folder.outside_pages, 'x-1/x/7.md'), 'utf8')).toBe(
    '---\ntype: "tweet"\ntitle: "A \\"post\\""\ndate: "2026-12-24"\n---\n\ntwo\n',
  );
  expect(calls().filter((call) => /sources add|sync/.test(call))).toEqual([
    expect.stringMatching(/^gbrain sources add x-1 .*--federated$/),
    'gbrain sync --source x-1',
    'gbrain sync --source x-1',
  ]);
  writeFileSync(reads_for_hours, '');
  const reading = expect(read('three')).rejects.toThrow();
  await vi.waitFor(() => expect(calls().filter((call) => /sync/.test(call))).toHaveLength(3));
  await brain.stop();
  await reading;
  expect(brain.activity).toBe('off');
});

// Risk: a new GBrain changes the only database, so the older Panels cannot open it any more.
test('a new version copies the database first, and the older version gets that copy back', async () => {
  const { brain: make, folder, calls } = home();
  const note = join(folder.pages, 'note.md');
  const run = async (version: string) => {
    const brain = make(version);
    await brain.run(SETTINGS);
    await brain.stop();
  };
  await run('1');
  writeFileSync(note, 'old');
  await run('2');
  const steps = calls().filter((call) => /copy-before-update|apply-migrations/.test(call));
  expect(steps[0]).toMatch(/^pg_dump/);
  expect(steps[1]).toContain('apply-migrations');
  writeFileSync(note, 'changed by the new version');
  await run('1');
  expect(readFileSync(note, 'utf8')).toBe('old');
  expect(calls().filter((call) => call.startsWith('pg_restore'))).toEqual([
    expect.stringContaining(join(folder.copy_before_update, 'database.dump')),
  ]);
});

// Risk: a search service that is away keeps the memory off, or its pages are never sent later.
// Risk: GBrain opens the database while it still holds the search data of another service.
test('another search service gets all pages once, and one that is away stops nothing', async () => {
  const { brain: make, folder, calls, service_is_away } = home();
  const brain = make('1');
  const moves = () => calls().filter((call) => /migrate.*--yes|^gbrain serve/.test(call));
  const search = (service: 'voyage' | 'openai', key: string) =>
    brain.run({ ...SETTINGS, search: { service, key, address: 'http://127.0.0.1:1/v1' } });
  await search('voyage', 'pass');
  const sent = (key: string) =>
    vi.waitFor(() => expect(folder.read_state()?.applied_search_key).toBe(key));
  await sent('pass');
  await search('voyage', 'pass');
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
