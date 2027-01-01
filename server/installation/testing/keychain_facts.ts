/** Facts about the login of an added account in the keychain of a Mac. Only invented logins. */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { userInfo } from 'node:os';
import { claude_saved_paths } from '../../drivers/claude/saved_paths.ts';
import { move_folders, move_folders_back } from '../../executor/machine/runtime/installation_move.ts';
import {
  copy_keychain_logins, keychain_logins_to_copy, remove_copied_keychain_logins,
  return_keychain_logins,
} from '../../executor/machine/runtime/moved_paths.ts';

const W = process.env.FACTS_ROOT!;
const evidence = join(W, 'evidence');
const base = join(W, 'Library/Application Support');
const move = { from: join(base, 'PanelsHome'), to: join(base, 'RegularStaff') };
const roots = { from: join(move.from, 'machine/data'), to: join(move.to, 'machine/data') };
const account = 'agent-accounts/claude/acc_proof';
const state_file = join(W, 'state.json');
const entry = (root: string) => claude_saved_paths.keychain_entries!(join(root, account))[0]!;
const security = (...args: string[]) =>
  spawnSync('/usr/bin/security', args, { encoding: 'utf8', timeout: 20_000 });

if (process.argv[2] === 'work') {
  const [, , , what, stop] = process.argv;
  const end_here = (at: string) => {
    if (stop === at) process.kill(process.pid, 'SIGKILL');
  };
  // The same order as `go` and `go_back` in home_move.ts, with the same functions.
  if (what === 'go' || what === 'go-stay') {
    const moved = lstatSync(move.from).isSymbolicLink();
    if (!moved) {
      const entries = keychain_logins_to_copy(roots.from, move, what === 'go' ? 'copy' : 'stay');
      writeFileSync(state_file, JSON.stringify(entries));
      end_here('written down');
      copy_keychain_logins(entries);
      end_here('copied');
    }
    move_folders([move]);
    end_here('moved');
    end_here('before-delete');
    remove_copied_keychain_logins(JSON.parse(readFileSync(state_file, 'utf8')));
  } else {
    move_folders_back([move]);
    return_keychain_logins(JSON.parse(readFileSync(state_file, 'utf8')));
  }
  writeFileSync(join(W, 'done'), 'x');
  process.exit(0);
}

const facts: Record<string, unknown>[] = [];
const secrets: string[] = [];
const invented = (length: number) => {
  const secret = 'INVENTED' + String(secrets.length).padStart(3, '0') + 'z'.repeat(length - 11);
  secrets.push(secret);
  return secret;
};
const claude = join(W, 'claude/bin/claude');
const with_claude = (root: string, args: string[], secret?: string) =>
  spawnSync(claude, args, {
    encoding: 'utf8', cwd: W, timeout: 60_000,
    env: {
      HOME: userInfo().homedir, USER: userInfo().username, PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      CLAUDE_CONFIG_DIR: join(root, account), ...(secret ? { MCP_CLIENT_SECRET: secret } : {}),
    },
  });
/** Claude Code itself saves an invented secret in its entry. No account is needed for that. */
function sign_in(root: string, secret: string) {
  with_claude(root, ['mcp', 'remove', 'invented', '-s', 'local']);
  const added = with_claude(
    root,
    ['mcp', 'add', '--transport', 'http', '--client-id', 'x', '--client-secret', 'invented', 'http://127.0.0.1:9/mcp'],
    secret,
  );
  if (added.status !== 0) throw new Error(added.stderr);
}
const claude_finds = (root: string) => {
  const got = with_claude(root, ['mcp', 'get', 'invented']).stdout;
  return got.includes('client_secret configured');
};
const there = (root: string) => security('find-generic-password', '-s', entry(root)).status === 0;
const holds = (root: string, secret: string) =>
  security('find-generic-password', '-s', entry(root), '-w').stdout.includes(secret);
const place = () => (lstatSync(move.to, { throwIfNoEntry: false })?.isDirectory() ? 'to' : 'from');
function look(secret?: string) {
  const at = place();
  return {
    folder: at === 'to' ? 'new' : 'old', old_entry: there(roots.from), new_entry: there(roots.to),
    claude_finds_its_login: claude_finds(roots[at]),
    ...(secret ? { newest_login_is_there: holds(roots[at], secret) } : {}),
  };
}
function fresh(length = 700) {
  for (const root of Object.values(roots))
    for (const name of claude_saved_paths.keychain_entries!(join(root, account)))
      security('delete-generic-password', '-s', name);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(roots.from, account), { recursive: true });
  const secret = invented(length);
  sign_in(roots.from, secret);
  return secret;
}
/** What is on the screen, and what other programs can read of our arguments, while something runs. */
async function watched(name: string, run: () => Promise<unknown>) {
  const windows = spawn(join(W, 'windows'), [], { stdio: ['ignore', 'pipe', 'ignore'] });
  const seen = new Set<string>();
  windows.stdout.on('data', (data) => String(data).split('\n').forEach((line) => line && seen.add(line)));
  await delay(1500);
  const before = new Set(seen);
  let ended = false;
  let samples = 0;
  let leaked = false;
  const sampler = (async () => {
    while (!ended) {
      const args = spawnSync('/bin/ps', ['-axww', '-o', 'args='], { encoding: 'utf8' }).stdout;
      samples++;
      if (/INVENTED|494e56454e544544/i.test(args)) leaked = true;
      await delay(5);
    }
  })();
  const pictures = (async () => {
    for (let n = 1; !ended && n <= 6; n++) {
      await delay(n === 1 ? 300 : 3000);
      if (!ended) spawnSync('/usr/sbin/screencapture', ['-x', join(evidence, `${name}-${n}.png`)]);
    }
  })();
  const started = performance.now();
  const result = await run();
  const seconds = (performance.now() - started) / 1000;
  ended = true;
  await Promise.all([sampler, pictures]);
  await delay(600);
  windows.kill();
  return {
    result, seconds: Math.round(seconds * 10) / 10,
    new_windows: [...seen].filter((one) => !before.has(one)), login_in_arguments: leaked, looks_at_arguments: samples,
  };
}
const script = new URL(import.meta.url).pathname;
let number = 0;
async function work(from: 'terminal' | 'service', what: string, stop = '') {
  rmSync(join(W, 'done'), { force: true });
  const log = join(evidence, 'program.log');
  if (from === 'terminal') {
    const ran = spawn(process.execPath, [script, 'work', what, stop]);
    for (const out of [ran.stdout, ran.stderr]) out.on('data', (data) => appendFileSync(log, data));
    await new Promise((done) => ran.once('exit', done));
  } else {
    // As the service of the move: a job in the session of the person.
    const label = `com.regularstaff.facts-${++number}`;
    const path = join(W, label + '.plist');
    const strings = [process.execPath, script, 'work', what, stop].map((text) => `<string>${text}</string>`).join('');
    writeFileSync(path, `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${strings}</array><key>EnvironmentVariables</key><dict><key>FACTS_ROOT</key><string>${W}</string></dict>
<key>LimitLoadToSessionType</key><string>Aqua</string><key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${log}</string><key>StandardErrorPath</key><string>${log}</string></dict></plist>`);
    const domain = `gui/${userInfo().uid}`;
    const started = spawnSync('/bin/launchctl', ['bootstrap', domain, path], { encoding: 'utf8' });
    if (started.status !== 0) throw new Error(started.stderr);
    for (let n = 0; n < 600; n++) {
      await delay(200);
      const shown = spawnSync('/bin/launchctl', ['print', `${domain}/${label}`], { encoding: 'utf8' }).stdout;
      if (/state = not running/.test(shown) && /runs = [1-9]/.test(shown)) break;
    }
    spawnSync('/bin/launchctl', ['bootout', `${domain}/${label}`]);
  }
  return existsSync(join(W, 'done')) ? 'ended' : 'stopped';
}
async function fact(name: string, find: () => Promise<Record<string, unknown>>) {
  const value = await find().catch((error: unknown) => ({ error: String(error) }));
  facts.push({ name, ...value });
  writeFileSync(join(evidence, 'facts.json'), JSON.stringify(facts, null, 2));
  console.log(JSON.stringify({ name, ...value }));
}

mkdirSync(evidence, { recursive: true });
await fact('claude makes its entry', async () => {
  fresh();
  const name = entry(roots.from);
  const dump = security('dump-keychain', '-a').stdout.split(/^keychain: /m).find((one) => one.includes(name)) ?? '';
  return {
    claude: with_claude(roots.from, ['--version']).stdout.trim(), entry_has_the_name_that_we_expect: there(roots.from),
    ...look(), programs_that_can_read_it: [...new Set(dump.match(/\/[^\s"()]+(?= \(OK\))/g) ?? [])],
    partition: /apple-tool:|teamid:\w+|unsigned:/.exec(dump)?.[0] ?? null,
  };
});
for (const from of ['terminal', 'service'] as const) {
  await fact(`way 1, from a ${from}`, async () => {
    const secret = fresh();
    const seen = await watched(`way1-${from}`, () => work(from, 'go'));
    return { ...seen, after: look(secret) };
  });
  await fact(`way 2, from a ${from}`, async () => {
    const secret = fresh();
    const seen = await watched(`way2-${from}`, () => work(from, 'go-stay'));
    const after = look();
    await work(from, 'back');
    const back = look(secret);
    await work(from, 'go-stay');
    const again = invented(700);
    sign_in(roots.to, again);
    return { ...seen, after, after_the_way_back: back, after_a_new_sign_in: look(again) };
  });
}
for (const stop of ['written down', 'copied', 'moved', 'before-delete'])
  for (const then of ['go', 'back'])
    await fact(`way 1 stops at "${stop}", then ${then === 'go' ? 'it goes on' : 'it goes back'}`, async () => {
      const secret = fresh();
      const first = await work('service', 'go', stop);
      const at_the_stop = look(secret);
      const end = await work('service', then);
      return { first, at_the_stop, end, after: look(secret) };
    });
await fact('way 1, a newer login at the new place, then back', async () => {
  fresh();
  await work('service', 'go', 'before-delete');
  const newer = invented(700);
  sign_in(roots.to, newer);
  await work('service', 'back');
  return look(newer);
});
await fact('way 1, a login that is too long for the safe way', async () => {
  const secret = fresh(3000);
  await work('service', 'go');
  return look(secret);
});
const own = join(W, 'facts.keychain-db');
const usual = security('default-keychain').stdout.trim().replaceAll('"', '');
security('create-keychain', '-p', 'probe', own);
security('set-keychain-settings', own);
security('list-keychains', '-d', 'user', '-s', own, usual);
security('default-keychain', '-s', own);
for (const [way, what] of [['way 1', 'go'], ['way 2', 'go-stay']] as const)
  for (const from of ['service', 'terminal'] as const)
    await fact(`${way}, locked keychain, from a ${from}`, async () => {
      security('unlock-keychain', '-p', 'probe', own);
      const secret = fresh();
      security('lock-keychain', own);
      const seen = await watched(`${what === 'go' ? 'way1' : 'way2'}-locked-${from}`, () => work(from, what));
      security('unlock-keychain', '-p', 'probe', own);
      const after = look();
      await work(from, 'back');
      return { ...seen, after, after_the_way_back: look(secret) };
    });
security('default-keychain', '-s', usual);
security('list-keychains', '-d', 'user', '-s', usual);
security('delete-keychain', own);
await fact('where the login can be read after all this', async () => {
  const hex = secrets.map((one) => Buffer.from(one).toString('hex'));
  const has = (text: string) => [...secrets, ...hex].some((one) => text.includes(one.slice(0, 40)));
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const one of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, one.name);
      if (one.isDirectory() && one.name !== 'claude') walk(path);
      else if (one.isFile() && lstatSync(path).size < 50e6 && has(readFileSync(path, 'latin1'))) files.push(path);
    }
  };
  walk(W);
  const logged = spawnSync('/usr/bin/log', ['show', '--last', '20m', '--info', '--debug', '--style', 'compact', '--predicate', 'eventMessage CONTAINS[c] "INVENTED0" OR eventMessage CONTAINS[c] "494e56454e544544"'], { encoding: 'utf8', maxBuffer: 1e9, timeout: 120_000 });
  return { files, in_the_log_of_macos: has(logged.stdout), log_was_read: logged.status === 0 };
});
