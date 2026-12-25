// The finished package with its memory, in one new folder of its own. Invented text only.
// It installs nothing, opens no window, and uses free ports. It stops only the programs that it starts.
// Use: <package>/node/bin/node package-proof.ts <package> <new work folder> [path of a signed-in claude]
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
const [app, work, claude] = [
  realpathSync(process.argv[2]!),
  resolve(process.argv[3]!),
  process.argv[4],
];
if (existsSync(work)) throw new Error('The work folder must not exist.');
mkdirSync(work, { recursive: true });
process.env.PLAN_APP_ROOT = app;
const at = (path: string) => import(join(app, 'server', path));
const { MemoryService } = await at('memory/service.ts');
const { memory_programs } = await at('memory/programs.ts');
const { refresh_memory_copy } = await at('memory/copy.ts');
const { ChildProcesses } = await at('lifecycle/owned_processes.ts');
const version = JSON.parse(readFileSync(join(app, 'server/memory/release.json'), 'utf8')).gbrain
  .version;
const t0 = Date.now();
let passed = 0,
  count = 0;
const note = (name: string, ok: boolean, detail: unknown = '') => {
  count++;
  if (ok) passed++;
  else process.exitCode = 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${name}  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`,
  );
};
const until = async (ok: () => unknown, seconds: number) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    try {
      if (await ok()) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};
console.log(
  process.platform,
  process.arch,
  process.version,
  process.platform === 'darwin'
    ? execFileSync('sw_vers', ['-productVersion']).toString().trim()
    : '',
);

if (process.platform === 'darwin') {
  const files = readdirSync(join(app, 'memory_programs'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name));
  const programs = files.filter((f) =>
    ['cffaedfe', 'cafebabe'].includes(readFileSync(f).subarray(0, 4).toString('hex')),
  );
  const bad = programs.filter(
    (f) => spawnSync('codesign', ['--verify', '--strict', f]).status !== 0,
  );
  note(
    'Each Mac program has a good signature',
    programs.length > 10 && bad.length === 0,
    `${programs.length} files ${bad.join(' ')}`,
  );
  for (const f of ['gbrain/gbrain', 'postgres/bin/postgres', 'postgres/lib/vector.dylib'])
    console.log(
      '    ',
      f,
      spawnSync('codesign', ['-dv', join(app, 'memory_programs', f)])
        .stderr.toString()
        .split('\n')
        .filter((l) => /^(Signature|Authority|CodeDirectory)/.test(l))
        .map((l) => l.replace(/^CodeDirectory.*(flags=\S+).*/, '$1'))
        .join(' '),
    );
  const marks = spawnSync('xattr', ['-r', join(app, 'memory_programs')]).stdout.toString();
  note('No file has the mark of a browser download', !marks.includes('quarantine'));
}

let night_time: Date | null = null;
let has_models = true;
const agent = claude && {
  small_model: 'claude-haiku-5-5',
  middle_model: 'claude-sonnet-5-6',
  gbrain_small_model: 'claude-cli:claude-haiku-5-5',
  gbrain_middle_model: 'claude-cli:claude-sonnet-5-6',
  small_model_takes_facts: true,
  own_agent: {
    environment_name: 'GBRAIN_CLAUDE_CLI_BIN',
    argv: [claude, '--no-session-persistence'],
    home: null,
  },
};
const make = (home: string) => {
  mkdirSync(home, { recursive: true });
  homes.push(home);
  return new MemoryService({
    database_path: join(home, 'planner.db'),
    gbrain_version: version,
    programs: memory_programs(),
    children: new ChildProcesses(),
    home_environment: {
      ...process.env,
      DATABASE_URL: 'postgres://false',
      OPENAI_API_KEY: 'false-key',
    },
    chosen_agent: async () => {
      if (!has_models) return null;
      return (
        agent || {
          small_model: 's',
          middle_model: 'm',
          gbrain_small_model: 'litellm:s',
          gbrain_middle_model: 'litellm:m',
          small_model_takes_facts: false,
          own_agent: null,
        }
      );
    },
    ask: async () => ({ text: 'none', input_tokens: 1, output_tokens: 1 }),
    agents_work: () => false,
    now: () => night_time ?? new Date(),
    announce: () => {},
  });
};
const choices = {
  enabled: true,
  only_my_taste: false,
  backend_key: 'claude',
  small_model: null,
  middle_model: null,
  days_between_nights: 1,
  time_zone: 'Europe/Berlin',
};
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const said = [
  'Say the result first, in one line.',
  'Put the result at the top.',
  'The main point is at the end. Start with it.',
  'Tell me first if it works.',
  'The green button is too loud. Use a calm color.',
  'Make the colors quieter.',
  'Too many colors. Keep it calm.',
  'The result is first. I like it.',
];
const page = (n: number) => ({
  slug: `sources/notes/note-${n}`,
  content: `---\ntype: source\ntitle: Invented note ${n}\ndate: ${day(n % 8)}\n---\n\nThe invented reviewer Mara Vell said: "${said[n % 8]}"\n`,
  request_id: crypto.randomUUID(),
});
const can_read = async (m: any, n: number) =>
  (await m.use('get_page', { slug: `sources/notes/note-${n}` })).text.includes('Mara Vell');
const save = async (m: any, n: number) =>
  !(await m.use('put_page', page(n))).is_error && (await can_read(m, n));
const left = () =>
  execFileSync('ps', ['-axo', 'pid,args'])
    .toString()
    .split('\n')
    .filter(
      (l) =>
        l.includes(work) ||
        (l.includes(join(app, 'memory_programs')) && !l.includes('package-proof')),
    )
    .filter((l) => !l.includes('package-proof'));

const homes: string[] = [];
/** Only the programs that this test wrote down in its own folder. It also runs when the test fails. */
const stop_all = () => {
  for (const folder of homes)
    try {
      for (const [pid] of JSON.parse(readFileSync(join(folder, 'memory/processes.json'), 'utf8'))
        .processes)
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
    } catch {}
};
process.on('exit', stop_all);
const home = join(work, 'home');
const m = make(home);
m.start();
m.change(choices);
const on = await until(() => m.activity === 'on' || m.problem, 90);
note('The memory turns on in a new home', on && m.activity === 'on', m.problem ?? '');
if (m.activity !== 'on') process.exit(1);
note(
  'Save and read eight notes',
  (await Promise.all([0, 1, 2, 3].map((n) => save(m, n)))).every(Boolean) &&
    (await Promise.all([4, 5, 6, 7].map((n) => save(m, n)))).every(Boolean),
);
note('Search', (await m.use('search', { query: 'result first' })).text.includes('note-'));
note(
  'The commands and skills of GBrain',
  (await m.commands()).length > 100 &&
    (await m.use('list_skills', { schema_version: 2 })).text.includes('memory-care'),
  `${(await m.commands()).length} commands`,
);
if (claude) {
  const folder = m.folder;
  folder.write_state({ ...m.state, next_night: day(0) });
  night_time = new Date(`${day(0)}T06:00:00Z`);
  note('A night with the real Claude starts by itself', await until(() => m.night_runs, 70));
  // The night goes on when the model list goes away, also after a change of the person.
  has_models = false;
  m.change(choices);
  let ok = 0,
    all = 0;
  while (m.night_runs) {
    all++;
    if (await save(m, 100 + all).catch(() => false)) ok++;
    await new Promise((r) => setTimeout(r, 5000));
  }
  has_models = true;
  const patterns =
    (await m.use('list_pages', {})).text.match(/wiki\/personal\/patterns\/[\w-]+/g) ?? [];
  note(
    'The night ends well without the model list and writes theme pages',
    m.state.last_night?.completed === true && patterns.length > 0,
    [...new Set(patterns)],
  );
  note('Saves work during the night', ok === all && all > 0, `${ok} of ${all}`);
  note('The token count', ((await m.tokens())?.day ?? 0) > 0, await m.tokens());
  // A machine that stops in a night: all programs die at once, and a new Panels takes over.
}
stop_all();
note(
  'All programs are back after a sudden stop',
  await until(async () => (await m.use('search', { query: 'result' })).text.includes('note-'), 60),
);
note('Save after the sudden stop', await until(() => save(m, 20), 20));
await refresh_memory_copy(m.folder);
note(
  'The copy for the backup',
  existsSync(join(home, 'memory/copy/database.dump')) &&
    existsSync(join(home, 'memory/copy/pages')),
);
m.change({ ...choices, enabled: false });
note('Off', await until(() => m.activity === 'off', 60));
await new Promise((r) => setTimeout(r, 1000));
note('Off leaves no program', left().length === 0, left());
const two = join(work, 'restored');
mkdirSync(join(two, 'memory'), { recursive: true });
cpSync(join(home, 'memory/copy'), join(two, 'memory/copy'), { recursive: true });
writeFileSync(join(two, 'memory/copy/choices.json'), JSON.stringify(choices));
night_time = null;
const r = make(two);
has_models = false;
r.start();
note(
  'A restored home turns on without a model',
  await until(() => r.activity === 'on', 90),
  r.problem ?? '',
);
note('It has the notes and takes a new one', (await can_read(r, 20)) && (await save(r, 21)));
has_models = true;
note(
  'It has the shared skills too',
  (await r.use('list_skills', { schema_version: 2 })).text.includes('memory-care'),
);
for (const s of [r, m]) {
  await s.close({ deadline: performance.now() / 1000 + 40 });
  await s.settled();
}
await new Promise((r) => setTimeout(r, 1000));
note('Nothing of the test runs any more', left().length === 0, left());
console.log(`${passed} of ${count} passed, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit();
