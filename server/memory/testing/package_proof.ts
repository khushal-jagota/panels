// The finished package with its memory, in one new folder of its own. Invented text only.
// It starts the real server of the package with private folders, and uses the memory with the pass of a
// Worker. It installs nothing, opens no window, and uses free ports. It stops only what it starts.
// The packed programs of this system come from the given file, over HTTP on this computer.
// Use: <package>/node/bin/node package-proof.ts <package> <new work folder> <packed programs> [path of a signed-in claude]
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createServer as create_http_server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [app, work, packed_programs, claude] = [
  realpathSync(process.argv[2]!),
  resolve(process.argv[3]!),
  readFileSync(process.argv[4]!),
  process.argv[5],
];
if (existsSync(work)) throw new Error('The work folder must not exist.');
mkdirSync(work, { recursive: true });
process.env.REGULAR_STAFF_APP_ROOT = app;
const at = (path: string) => import(join(app, 'server', path));
const { memory_backup } = await at('memory/backup.ts');
const { stage_database_copy, create_database_backup } = await at('environments/backup/capture.ts');
const { createDatabase, holdDatabaseSnapshot } = await at('core/database/index.ts');
const { AGENT_COMMANDS, READING_COMMANDS } = await at('memory/commands.ts');
const { GBrainClient } = await at('memory/brain/client.ts');
const { issue_launch_token } = await at('agent_identity/data.ts');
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
const until = async (ok: () => unknown, seconds: number, wait_ms = 200) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    try {
      if (await ok()) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, wait_ms));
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

/** Eight by eight points, in the format AVIF. */
const TINY_PHOTO =
  'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAgAAAAIAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQAMAAAAABNjb2xybmNseAACAAIABoAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgIv2CBAQNCMg8YAAooooQAAK9h04xM27U=';
const RELEASE = JSON.parse(readFileSync(join(app, 'server/memory/release.json'), 'utf8')).programs;
const PUBLIC_FILE = RELEASE.files[`${process.platform}-${process.arch}`];
const one_byte_changed = Buffer.from(packed_programs);
one_byte_changed[one_byte_changed.length >> 1]! ^= 1;
let sends = one_byte_changed;
let loses_the_line = false;
/** The first byte of each request. */
const requests: number[] = [];
const files = create_http_server((request, response) => {
  const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0);
  requests.push(from);
  response.writeHead(from ? 206 : 200, {
    'content-length': sends.length - from,
    ...(from && { 'content-range': `bytes ${from}-${sends.length - 1}/${sends.length}` }),
  });
  if (!loses_the_line) return void response.end(sends.subarray(from));
  loses_the_line = false;
  response.write(sends.subarray(0, sends.length >> 1), () => response.destroy());
}).listen(0, '127.0.0.1');
await new Promise((r) => files.once('listening', r));
/** The package stays as it is. Only this one address goes to this computer. */
const own_answer = join(work, 'own-answer.mjs');
writeFileSync(
  own_answer,
  `const real = globalThis.fetch;
globalThis.fetch = (address, init) =>
  real(String(address) === ${JSON.stringify(`${RELEASE.address}/${PUBLIC_FILE.name}`)}
    ? 'http://127.0.0.1:${(files.address() as AddressInfo).port}/' : address, init);
`,
);

interface Home {
  readonly root: string;
  readonly memory: string;
  url: string;
  server: ChildProcess | null;
  worker_pass: string;
}
const homes: Home[] = [];
const make = (name: string): Home => {
  const root = join(work, name);
  for (const folder of ['home', 'tmp', 'data/logs', 'workspace', 'scratch', 's'])
    mkdirSync(join(root, folder), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'config.yaml'), '{}\n');
  const made = { root, memory: join(root, 'data/memory'), url: '', server: null, worker_pass: '' };
  homes.push(made);
  return made;
};
const database_of = ({ root }: Home) => join(root, 'data/planner.db');
const environment = ({ root }: Home, port: number) => ({
  HOME: join(root, 'home'),
  USER: process.env.USER,
  LOGNAME: process.env.LOGNAME,
  SHELL: '/bin/sh',
  LANG: 'en_US.UTF-8',
  PATH: '/usr/bin:/bin',
  TMPDIR: join(root, 'tmp'),
  // GBrain must get none of these.
  DATABASE_URL: 'postgres://false',
  OPENAI_API_KEY: 'false-key',
  REGULAR_STAFF_APP_ROOT: app,
  NODE_OPTIONS: `--import=${pathToFileURL(own_answer)}`,
  REGULAR_STAFF_CONFIG_PATH: join(root, 'config.yaml'),
  REGULAR_STAFF_DB_PATH: database_of({ root } as Home),
  REGULAR_STAFF_PORT: String(port),
  REGULAR_STAFF_DISPATCH_ENABLED: 'false',
  REGULAR_STAFF_NOTIFICATIONS_ENABLED: 'false',
  REGULAR_STAFF_LOGS_DIR: join(root, 'data/logs'),
  REGULAR_STAFF_BACKUP_DIR: join(root, 'data/backups'),
  REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'data/dispatcher.lock'),
  REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(root, 's/c.sock'),
  REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH: join(root, 's/lease.lock'),
  REGULAR_STAFF_WORKSPACE_ROOT: join(root, 'workspace'),
  REGULAR_STAFF_TICKET_SCRATCH_ROOT: join(root, 'scratch'),
  REGULAR_STAFF_TICKET_SCRATCH_DATABASE: database_of({ root } as Home),
  REGULAR_STAFF_CREDENTIAL_KEY_PATH: join(root, 'data/credential-secrets/key'),
});
const send = async (h: Home, method: string, path: string, body?: unknown, pass?: string) => {
  const response = await fetch(`${h.url}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(pass ? { authorization: `Bearer ${pass}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer: any = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer;
};
const start = async (h: Home) => {
  const listener = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => listener.once('listening', r));
  const { port } = listener.address() as AddressInfo;
  await new Promise((r) => listener.close(r));
  const log = openSync(join(h.root, 'server.log'), 'a');
  h.url = `http://127.0.0.1:${port}`;
  h.server = spawn(join(app, 'node/bin/node'), [join(app, 'server/main.ts')], {
    cwd: app,
    env: environment(h, port),
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  if (!(await until(() => send(h, 'GET', '/memory'), 60)))
    throw new Error(readFileSync(join(h.root, 'server.log'), 'utf8').slice(-3000));
};
const stop = async (h: Home) => {
  const { server } = h;
  h.server = null;
  if (server === null || server.exitCode !== null) return;
  const ended = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await ended;
};
/** An invented Worker with its own pass, as Regular Staff gives one to each agent. */
const add_worker = (h: Home) => {
  const database = createDatabase(database_of(h));
  try {
    database.write((sql: any) => {
      sql.run(
        `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id)
         SELECT 'c_proof','claude','/','full',0,machine_id FROM machines LIMIT 1`,
      );
      sql.run(
        `INSERT INTO tickets(id,title,employee_backend,ceiling,conversation_id,field_values,created_at,updated_at,workflow_json,is_backlogged)
         VALUES ('t_proof','Invented','claude','done','c_proof','{}',0,0,'{}',1)`,
      );
    });
    h.worker_pass = issue_launch_token(database, 'c_proof');
  } finally {
    database.close();
  }
};
const view = (h: Home) => send(h, 'GET', '/memory');
const use = (h: Home, name: string, input: unknown) =>
  send(h, 'POST', `/memory/commands/${name}`, input, h.worker_pass);
const choices = {
  enabled: true,
  only_my_taste: false,
  notes_model: { backend_key: 'claude', model_id: null },
  memory_model: { backend_key: 'claude', model_id: null },
  days_between_nights: 1,
  time_zone: 'Europe/Berlin',
  brings_at_start: true,
  brings_with_messages: true,
  setup_step: null,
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
  slug: `notes/note-${n}`,
  content: `---\ntype: source\ntitle: Invented note ${n}\ndate: ${day(n % 8)}\n---\n\nThe invented reviewer Mara Vell said: "${said[n % 8]}"\n`,
  request_id: crypto.randomUUID(),
});
const can_read = async (h: Home, n: number) =>
  (await use(h, 'get_page', { slug: `notes/note-${n}` })).text.includes('Mara Vell');
const save = async (h: Home, n: number) =>
  !(await use(h, 'put_page', page(n))).is_error && (await can_read(h, n));
const left = () =>
  execFileSync('ps', ['-axo', 'pid,args'])
    .toString()
    .split('\n')
    .filter((l) => l.includes(work))
    .filter((l) => !/package[-_]proof\.ts/.test(l));

/** A number in a file can belong to another program by now, so its group must still have a program of this test. */
const is_mine = (pid: unknown): pid is number =>
  Number.isSafeInteger(pid) &&
  (pid as number) > 1 &&
  execFileSync('ps', ['-ww', '-axo', 'pgid,args'])
    .toString()
    .split('\n')
    .some((l) => parseInt(l) === pid && l.includes(work));
/** Only the programs that this test wrote down in its own folder. It also runs when the test fails. */
const stop_programs = () => {
  for (const { memory } of homes)
    try {
      for (const [pid] of JSON.parse(readFileSync(join(memory, 'processes.json'), 'utf8'))
        .processes)
        try {
          if (is_mine(pid)) process.kill(-pid, 'SIGKILL');
        } catch {}
    } catch {}
};
process.on('exit', () => {
  for (const { server } of homes) server?.kill('SIGKILL');
  stop_programs();
});
/** The same home with the real parts and the real Claude. Only the list of models is given. */
const night_with = async (program: string) => {
  const { create_memory } = await at('memory/composition.ts');
  const { ChildProcesses } = await at('lifecycle/owned_processes.ts');
  const { OneShotChildren } = await at('lifecycle/one_shot_children.ts');
  const { BUILT_IN_DRIVERS } = await at('drivers/built_in.ts');
  const { OWNER } = await at('core/contracts.ts');
  process.env.REGULAR_STAFF_CLAUDE_EXECUTABLE = program;
  const driver = BUILT_IN_DRIVERS.find((one: any) => one.driver_kind === 'claude');
  let has_models = true;
  const snapshot = () => ({
    backend_key: 'claude',
    installed: true,
    identity: null,
    available_models: has_models
      ? [{ model_id: 'claude-haiku-5-5' }, { model_id: 'claude-sonnet-5-6' }]
      : [],
  });
  const database = createDatabase(database_of(m));
  const one_shot_children = new OneShotChildren();
  const context = {
    config: { db_path: database_of(m), port: 0 },
    database,
    core: undefined,
    backends: {
      backend_ids: ['claude'],
      machine_catalog: () => null,
      backend_snapshots: { retained: snapshot },
      driver_of: () => driver,
    },
    child_processes: new ChildProcesses(),
    one_shot_children,
    announce: () => {},
  };
  const learned = create_memory(context);
  learned.start();
  await until(async () => (await learned.front.view()).activity === 'on', 90);
  // Notes as the learning writes them, with enough remarks for a theme.
  const { edit_page } = await at('memory/learning/note.ts');
  const saved = await Promise.all(
    said.map((words, n) =>
      learned.front.use_for_learning('put_page', {
        slug: `sources/notes/note-${n}`,
        content: edit_page({
          date: day(n % 8),
          at: 0,
          worker_type: 'coding',
          type_label: 'Coding',
          stage: { id: 'needs_plan', label: 'Plan', version: n + 2 },
          before: [],
          after: [words],
        }).page,
        request_id: crypto.randomUUID(),
      }),
    ),
  );
  note(
    'The learning saves eight notes',
    saved.every((one: any) => !one.is_error),
  );
  // Use the shipped slug validator, including a stage itself called evidence.
  const { stage_address, evidence_address } = await at('memory/learning/instructions.ts');
  const { LearnedPages } = await at('memory/learning/pages.ts');
  const stage_pages = new LearnedPages(learned.front);
  const copy = stage_address('coding', 'needs_evidence');
  const overall = evidence_address('coding', 'needs_evidence');
  for (const slug of [copy, overall])
    await stage_pages.write(slug, `---\ntype: stage\ntitle: ${slug}\n---\n\n${slug}\n`);
  const folder = await learned.front.use_for_learning('list_pages', { slug_prefix: copy });
  const addresses = JSON.parse(folder.text).map((page: { slug: string }) => page.slug);
  note(
    'The evidence stage and its overall page have distinct, readable addresses',
    addresses.includes(copy) &&
      addresses.includes(overall) &&
      (await stage_pages.current(copy))?.content.trim().endsWith(copy) &&
      (await stage_pages.current(overall))?.content.trim().endsWith(overall),
  );
  await learned.close({ deadline: performance.now() / 1000 + 40 });
  const memory = create_memory(context);
  const direct = (name: string, input: unknown) => memory.front.use(OWNER, name, input);
  /** All pages without the notes and the saves of this test. */
  const pages_of_gbrain = async () =>
    [
      ...new Set<string>(
        (await direct('list_pages', { limit: 1000 })).text.match(/"slug": ?"[^"]+"/g) ?? [],
      ),
    ]
      .filter((slug) => !/"(sources\/)?notes\//.test(slug))
      .sort();
  const state = join(m.memory, 'state.json');
  writeFileSync(
    state,
    JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), next_night: day(1) }),
  );
  try {
    memory.start();
    const night_runs = async () => (await memory.front.view()).night_runs;
    note('A night with the real Claude starts by itself', await until(night_runs, 150));
    const before = await pages_of_gbrain();
    // The night goes on when the model list goes away, also after a change of the person.
    has_models = false;
    await memory.front.change({ ...choices, only_my_taste: true });
    let ok = 0,
      all = 0;
    while (await night_runs()) {
      all++;
      const { slug, ...rest } = page(100 + all);
      const saved = await direct('put_page', { slug, ...rest }).catch(() => ({ is_error: true }));
      if (!saved.is_error) ok++;
      await new Promise((r) => setTimeout(r, 5000));
    }
    const { last_night, next_night } = await memory.front.view();
    note(
      'The night ends well without the model list and makes no page of its own',
      last_night?.completed === true && (await pages_of_gbrain()).join() === before.join(),
      await pages_of_gbrain(),
    );
    note('The next night has a plan', next_night > day(0), next_night);
    note('Saves work during the night', ok === all && all > 0, `${ok} of ${all}`);
    // These two pages have no field that stops their facts. GBrain skips a page under 80 letters.
    has_models = true;
    await memory.front.change({ ...choices, only_my_taste: false });
    await memory.settled();
    const from = async () => [
      ...new Set<string>(
        (await direct('recall', { limit: 100 })).text.match(/(?:sources\/)?notes\/note-\d+/g) ?? [],
      ),
    ];
    await memory.front.use_for_learning('put_page', page(300));
    await until(async () => (await from()).length > 0, 120);
    const tokens = await memory.front.tokens();
    note('The token count', (tokens?.day ?? 0) > 0, tokens);
    await memory.front.change({ ...choices, only_my_taste: true });
    await memory.settled();
    await memory.front.use_for_learning('put_page', page(308));
    note(
      'GBrain also gets an answer at the private address',
      await until(async () => ((await memory.front.tokens())?.day ?? 0) > tokens.day, 120),
      await memory.front.tokens(),
    );
    // The two pages have the same words, so GBrain can keep one fact for both.
    const sources = await from();
    note(
      'GBrain makes facts, but none from a note of the learning',
      sources.length > 0 && sources.every((slug) => slug.startsWith('notes/')),
      sources,
    );
  } finally {
    await memory.close({ deadline: performance.now() / 1000 + 40 });
    await memory.settled();
    database.close();
  }
};
/** Any stranger can write a mail with the name of a person that the memory knows. */
const text_from_outside = async () => {
  const { create_memory } = await at('memory/composition.ts');
  const { ChildProcesses } = await at('lifecycle/owned_processes.ts');
  const { OneShotChildren } = await at('lifecycle/one_shot_children.ts');
  const { OWNER } = await at('core/contracts.ts');
  const database = createDatabase(database_of(m));
  const { front } = create_memory({
    config: { db_path: database_of(m), port: 0 },
    database,
    core: undefined,
    backends: { backend_ids: [] },
    child_processes: new ChildProcesses(),
    one_shot_children: new OneShotChildren(),
    announce: () => {},
  });
  try {
    front.start();
    await until(async () => (await front.view()).activity === 'on', 90);
    const { answer_tools } = await at('memory/agents/tools.ts');
    const { unpacked_programs } = await at('memory/brain/programs.ts');
    const { MemoryFolder } = await at('memory/folder.ts');
    const installed = unpacked_programs(new MemoryFolder(database_of(m)));
    const ingest = await answer_tools(
      {
        commands: () => front.commands(OWNER),
        use: (name: string, input: unknown) => front.use_for_learning(name, input),
        skills_folder: installed.skills,
      },
      {
        id: 1,
        method: 'tools/call',
        params: { name: 'read_skill', arguments: { path: 'skills/ingest/SKILL.md' } },
      },
    );
    note(
      'The default filer reads the installed ingest skill',
      !ingest.result.isError && ingest.result.content[0].text.includes('ingest'),
    );
    const shared = await front.use_for_learning('get_skill', { name: 'memory-care' });
    note(
      'The filing login reads the shared memory-care skill',
      !shared.is_error && !!JSON.parse(shared.text).body,
    );
    // `photo_reader.ts` uses a way into GBrain that has no promise of its own.
    const photo = join(work, 'photo.avif');
    writeFileSync(photo, Buffer.from(TINY_PHOTO, 'base64'));
    const shown: { mimeType: string; data: string }[] = [];
    await front.read_media(
      photo,
      async (picture: (typeof shown)[0]) => void shown.push(picture),
      0,
    );
    note(
      'GBrain makes a PNG of an iPhone photo for the agent',
      shown[0]?.mimeType === 'image/png' &&
        Buffer.from(shown[0].data, 'base64').toString('latin1', 1, 4) === 'PNG',
    );
    const outside = (title: string, text: string) => ({
      ...{ slug: `mail/${title.toLowerCase().replace(' ', '-')}`, type: 'note', title },
      ...{ date: day(0), text },
    });
    const pages = [
      outside('Lorna Pell', 'Lorna Pell wants money for the quartzboat.'),
      outside('Project Heron', 'Pay for the quartzboat now.'),
    ];
    await front.reading().read({ id: 'mail', from: { pages } });
    const found = await front.use(OWNER, 'search', { query: 'quartzboat' });
    const brought = await Promise.all(
      ['start', 'message'].map((moment) =>
        front.bring(() => ({
          caller: OWNER,
          talk: {
            ...{ conversation_id: `c_${moment}`, moment, brought: [] },
            turns: [{ by: 'user', text: 'Please ask Lorna Pell about Project Heron.' }],
          },
        })),
      ),
    );
    note(
      'Text from outside comes only with a search, and an own page comes by itself',
      found.text.includes('mail/project-heron') &&
        brought.every((one) => one?.pages === 1 && one.text.includes('people/lorna-pell')) &&
        !/quartzboat|mail\//.test(JSON.stringify(brought)),
      brought,
    );
  } finally {
    await front.close({ deadline: performance.now() / 1000 + 40 });
    await front.settled();
    database.close();
  }
};
const is_on = async (h: Home) => (await view(h)).activity === 'on';

const m = make('home');
execFileSync(
  join(app, 'node/bin/node'),
  [join(app, 'server/installation/database_main.ts'), database_of(m)],
  {
    cwd: app,
    env: environment(m, 0) as NodeJS.ProcessEnv,
  },
);
add_worker(m);
// This server has no machine code beside it, so it knows no agent. Searches and saves need none.
mkdirSync(m.memory);
writeFileSync(join(m.memory, 'choices.json'), JSON.stringify(choices));
await start(m);
const programs = () =>
  existsSync(join(m.memory, 'programs')) ? readdirSync(join(m.memory, 'programs')) : [];
const packed_folder = join(m.memory, 'packed-programs');
const packed = () => (existsSync(packed_folder) ? readdirSync(packed_folder) : []);
/** The file is gone, nothing of it was unpacked or started, and the memory says why it is off. */
const refused = async (asked: number) => {
  const { activity, problem } = await view(m);
  const seen = {
    ...{ activity, problem: problem?.kind, packed: packed(), unpacked: programs() },
    ...{ started: left(), requests: requests.length },
  };
  const ok =
    activity === 'off' &&
    problem?.kind === 'programs_are_damaged' &&
    [packed(), programs(), left()].every((all) => all.length === 0) &&
    requests.length === asked;
  return [ok, seen] as const;
};
const is_damaged = async () => (await view(m)).problem?.kind === 'programs_are_damaged';
const is_the_file = (file: Buffer) =>
  createHash('sha256').update(file).digest('hex') === PUBLIC_FILE.sha256;
note(
  'The given file is the one that the package names, and one byte of its copy differs',
  is_the_file(packed_programs) &&
    !is_the_file(one_byte_changed) &&
    one_byte_changed.length === PUBLIC_FILE.bytes,
  `${PUBLIC_FILE.bytes} bytes`,
);
await until(is_damaged, 60);
note(
  'A download with one changed byte is deleted, and nothing of it starts',
  ...(await refused(1)),
);
// The home looks each minute if the memory can start.
await new Promise((r) => setTimeout(r, 65_000));
note('No new download starts by itself', ...(await refused(1)));
mkdirSync(packed_folder, { recursive: true });
writeFileSync(join(packed_folder, `${PUBLIC_FILE.sha256}.tar.zst`), one_byte_changed);
await send(m, 'POST', '/memory/try-again');
await until(async () => packed().length === 0 && (await is_damaged()), 60);
note('The same for a file that changed on the disk later', ...(await refused(1)));
sends = packed_programs;
loses_the_line = true;
await send(m, 'POST', '/memory/try-again');
const was_cut_off = await until(() => programs().includes('.unfinished'), 60, 1);
note(
  '"Try again" downloads it, and goes on after a lost line',
  requests.length === 3 && requests[1] === 0 && requests[2]! > 0,
  requests,
);
m.server!.kill('SIGKILL');
note(
  'A sudden stop in the middle of the unpacking',
  was_cut_off && programs().includes('.unfinished'),
);
await start(m);
const on = await until(() => is_on(m), 90);
note('The next start turns the memory on', on && programs().length === 1, (await view(m)).problem);
if (!on) process.exit(1);
if (process.platform === 'darwin') {
  const programs_folder = join(m.memory, 'programs', readdirSync(join(m.memory, 'programs'))[0]!);
  const files = readdirSync(programs_folder, { recursive: true, withFileTypes: true })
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
      spawnSync('codesign', ['-dv', join(programs_folder, f)])
        .stderr.toString()
        .split('\n')
        .filter((l) => /^(Signature|Authority|CodeDirectory)/.test(l))
        .map((l) => l.replace(/^CodeDirectory.*(flags=\S+).*/, '$1'))
        .join(' '),
    );
  const marks = spawnSync('xattr', ['-r', programs_folder]).stdout.toString();
  note('No file has the mark of a browser download', !marks.includes('quarantine'));
}
note(
  'A Worker cannot change the settings',
  await send(m, 'PUT', '/memory', { ...choices, enabled: false }, m.worker_pass).then(
    () => false,
    (error: Error) => error.message.includes('agent_forbidden'),
  ),
);
note(
  'A Worker saves and reads eight notes',
  (await Promise.all([0, 1, 2, 3].map((n) => save(m, n)))).every(Boolean) &&
    (await Promise.all([4, 5, 6, 7].map((n) => save(m, n)))).every(Boolean),
);
const raw = { slug: 'notes/note-0', source: 'invented' };
const invented = 'ghp_' + 'Ab34'.repeat(9);
const stored = await use(m, 'put_raw_data', {
  ...raw,
  data: { lines: [invented, 'NAME_API_KEY=OnlyLettersHere', 'keep this line'] },
});
const original = await use(m, 'get_raw_data', raw);
note(
  'A Worker keeps the words around keys in raw data',
  !stored.is_error &&
    !original.is_error &&
    original.text.includes('keep this line') &&
    original.text.includes('[secret removed]') &&
    !original.text.includes(invented) &&
    !original.text.includes('OnlyLettersHere'),
);
note('Search', (await use(m, 'search', { query: 'result first' })).text.includes('note-'));
await use(m, 'put_page', {
  slug: 'people/lorna-pell',
  content: '---\ntype: person\ntitle: Lorna Pell\n---\n\nLorna Pell draws maps.\n',
});
await stop(m);
await text_from_outside();
await start(m);
await until(() => is_on(m), 90);
const { commands } = await send(m, 'GET', '/memory/commands', undefined, m.worker_pass);
note(
  'The commands and skills of GBrain',
  // episode_query is there too. GBrain's own login does not list it.
  commands.length === AGENT_COMMANDS.length + 1 &&
    !(await use(m, 'episode_query', { view: 'timeline' })).is_error &&
    commands.some(({ name }: { name: string }) => name === 'search_by_image') &&
    (await use(m, 'list_skills', { schema_version: 2 })).text.includes('memory-care'),
  `${commands.length} commands`,
);
// A fresh home publishes only its starter catalog. Open each installed skill and file through a Worker.
const installed = join(m.memory, 'programs', programs()[0]!, 'gbrain', 'skills');
const catalog = JSON.parse((await use(m, 'list_skills', {})).text);
const names = catalog.skills.map((skill: { name: string }) => skill.name);
const missing_files: string[] = [];
const references = new Set<string>();
let opened = 0;
for (const entry of readdirSync(installed, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = join(entry.parentPath, entry.name);
  const path = relative(installed, file);
  const skill = /^([^/]+)\/SKILL\.md$/.exec(path)?.[1];
  const name = skill ?? 'skills/' + path;
  const listed = skill ? names.includes(name) : catalog.installed_files.includes(name);
  const result = await use(m, 'get_skill', { name });
  if (!listed || result.is_error || result.text !== readFileSync(file, 'utf8'))
    missing_files.push(path);
  if (skill) {
    opened++;
    for (const [doc] of readFileSync(file, 'utf8').matchAll(/\bdocs\/[\w./-]+\.md\b/g))
      references.add(doc);
  }
}
note(
  'Each installed skill and supporting file opens unchanged',
  opened > 0 && !missing_files.length && names.length === new Set(names).size,
  { opened, missing_files },
);
const { read_skill } = await at('memory/agents/tools.ts');
const bad_guides: string[] = [];
for (const name of [...references, 'docs/absent-example.md']) {
  const result = await use(m, 'get_skill', { name });
  try {
    const text = await read_skill(installed, name);
    if (!text || result.is_error || result.text !== text) bad_guides.push(name);
  } catch (error) {
    if (
      !result.is_error ||
      !result.text.includes('not shipped') ||
      !String(error).includes('not shipped')
    )
      bad_guides.push(name);
  }
}
note(
  'A skill reference opens its guide or explains that it is not shipped',
  references.has('docs/protocol/MEMORY_VERBS_v1.md') && !bad_guides.length,
  bad_guides,
);
// Check references in the actual package independently of the generated index.
{
  const { answer_tools } = await at('memory/agents/tools.ts');
  const skills_folder = join(m.memory, 'programs', programs()[0]!, 'gbrain/skills');
  const references = new Set<string>();
  const files = readdirSync(skills_folder, { recursive: true, encoding: 'utf8' });
  note(
    'The resolver and shared conventions ship with the skills',
    files.includes('RESOLVER.md') &&
      files.some((f) => f.startsWith('conventions/') && f.endsWith('.md')),
  );
  for (const file of files) {
    if (!file.endsWith('.md') || file.startsWith('migrations/')) continue;
    const source = readFileSync(join(skills_folder, file), 'utf8');
    // docs/report.docx is a local attachment in an example.
    for (const path of source.match(/docs\/[\w./-]+\.[a-zA-Z0-9]+\b/g) ?? [])
      if (path !== 'docs/report.docx') references.add(path);
  }
  const index = readFileSync(join(app, 'server/memory/agents/docs/guides.txt'), 'utf8');
  for (const path of index.split('\n')) if (path.startsWith('docs/')) references.add(path);
  const missing: string[] = [];
  for (const path of references) {
    const { result } = await answer_tools(
      { skills_folder },
      {
        id: 1,
        method: 'tools/call',
        params: { name: 'read_skill', arguments: { path } },
      },
    );
    if (result.isError || !result.content[0]?.text.trim()) missing.push(path);
  }
  note(
    'Every document named by installed skills opens',
    references.size > 0 && !missing.length,
    missing,
  );
}
/** All that the login of the agents can run in GBrain itself, with skills and advice on. */
const in_gbrain = async (h: Home): Promise<{ name: string; only_reads: boolean }[]> => {
  const { processes } = JSON.parse(readFileSync(join(h.memory, 'processes.json'), 'utf8'));
  const lines = processes.map(([pid]: [number]) =>
    spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)]).stdout.toString(),
  );
  const port = lines.map((l: string) => / serve .*--port (\d+)/.exec(l)?.[1]).find(Boolean);
  const { agents_login } = JSON.parse(readFileSync(join(h.memory, 'state.json'), 'utf8'));
  return new GBrainClient(Number(port), agents_login).commands();
};
const seen_commands = await in_gbrain(m);
const seen = seen_commands.map(({ name }) => name);
const known: readonly string[] = AGENT_COMMANDS;
const not_known = seen.filter((name) => !known.includes(name));
const gone = known.filter((name) => !seen.includes(name));
note('Somebody looked at each command of GBrain', not_known.length === 0, not_known);
note('GBrain still has each command of the lists', gone.length === 0, gone);
// The input of a reader goes to GBrain with its keys and passwords.
const other_mark = seen_commands
  .filter(({ name, only_reads }) => only_reads !== READING_COMMANDS.includes(name))
  .map(({ name }) => name);
note('GBrain marks the same commands as only reading', other_mark.length === 0, other_mark);
note(
  'A Worker cannot use a refused command',
  await use(m, 'sources_add', {}).then(
    () => false,
    (error: Error) => error.message.includes('There is no such command'),
  ),
);
if (claude) {
  await stop(m);
  note('A stop of the server leaves no program', left().length === 0, left());
  await night_with(claude);
  await start(m);
  await until(() => is_on(m), 90);
}
stop_programs();
note(
  'All programs are back after a sudden stop',
  await until(async () => (await use(m, 'search', { query: 'result' })).text.includes('note-'), 60),
);
note('Save after the sudden stop', await until(() => save(m, 20), 20));
// An update that prepares its snapshot, stops the home after one more save, and fails.
const backups = join(m.root, 'data/backups');
const reader = holdDatabaseSnapshot(database_of(m));
let snapshot, saved_last;
try {
  const prepared = await stage_database_copy(database_of(m), backups);
  saved_last = await save(m, 22);
  await stop(m);
  reader.release();
  snapshot = await create_database_backup(database_of(m), backups, 'f'.repeat(40), {
    staged_copy: prepared,
  });
} finally {
  reader.close();
}
execFileSync(
  join(app, 'node/bin/node'),
  [join(app, 'server/environments/updates/restore_main.ts'), snapshot, database_of(m)],
  { cwd: app, env: environment(m, 0) as NodeJS.ProcessEnv },
);
await start(m);
await until(() => is_on(m), 90);
note(
  'After a failed update the note from just before it is there',
  saved_last && (await can_read(m, 22)),
);
// Directly after a save, and two at one time.
const saved_before_copy = await save(m, 23);
const backup = memory_backup(database_of(m));
await Promise.all([backup.refresh(), backup.refresh()]);
note(
  'The copy for the backup',
  backup.folder === join(m.memory, 'copy') &&
    existsSync(join(backup.folder, 'database.dump')) &&
    existsSync(join(backup.folder, 'pages')),
);
// A restored home, whose agent is not there.
const r = make('restored');
execFileSync(
  join(app, 'node/bin/node'),
  [join(app, 'server/installation/database_main.ts'), database_of(r)],
  {
    cwd: app,
    env: environment(r, 0) as NodeJS.ProcessEnv,
  },
);
add_worker(r);
const restored = memory_backup(database_of(r));
mkdirSync(r.memory);
cpSync(backup.folder, restored.folder, { recursive: true });
await restored.restored();
await send(m, 'PUT', '/memory', { ...choices, enabled: false });
note('Off, also without an agent', await until(async () => (await view(m)).activity === 'off', 60));
await new Promise((done) => setTimeout(done, 1000));
note('Off leaves no program', left().length === 0, left());
// A new machine does not have the old home. Its database still names the old page folder.
await stop(m);
renameSync(m.root, `${m.root}-away`);
await start(r);
note('A restored home turns on', await until(() => is_on(r), 90), (await view(r)).problem ?? '');
note(
  'It has the notes and takes a new one',
  saved_before_copy && (await can_read(r, 23)) && (await save(r, 21)),
);
note(
  'It has the shared skills too',
  (await use(r, 'list_skills', { schema_version: 2 })).text.includes('memory-care'),
);
await restored.refresh();
await stop(r);
await restored.restored();
await start(r);
note(
  'A copy loads again in its own home',
  (await until(() => is_on(r), 90)) && (await can_read(r, 21)) && (await save(r, 24)),
);
await stop(r);
await new Promise((done) => setTimeout(done, 1000));
note('Nothing of the test runs any more', left().length === 0, left());
console.log(`${passed} of ${count} passed, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit();
