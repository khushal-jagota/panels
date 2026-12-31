import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test, vi } from 'vitest';
import { with_both_setting_names } from '../../core/setting_names.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { SignInUnavailable } from '../core/sign_in.ts';
import { kilo_driver } from '../kilo/driver.ts';
import { muse_driver } from '../muse_code/driver.ts';
import { catalog } from '../opencode/catalog.ts';
import { configuration } from '../opencode/configuration.ts';
import { opencode_driver } from '../opencode/driver.ts';
import { executor } from '../opencode/runtime.ts';
import { SignInEngine } from './engine.ts';

test('Login and logout use only the selected machine storage and refuse redirected OpenCode storage', async () => {
  await check_opencode_storage();
  await check_kilo_and_muse_storage();
}, 30_000);

// The fake records only storage settings. Missing XDG data falls back to the shared account.
const command = `#!/usr/bin/env node
const fs = require('node:fs');
const {join} = require('node:path');
const env = process.env;
const action = process.argv[3];
const roots = ['OPENCODE_CONFIG_DIR','OPENCODE_CONFIG','OPENCODE_DB','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'];
const settings = Object.fromEntries(roots.map(key => [key, env[key]]));
fs.appendFileSync(join(env.HOME,'calls'), JSON.stringify([action,settings])+'\\n');
if (process.argv.includes('--standalone') && fs.existsSync(join(env.HOME,'legacy-flag'))) process.exit(1);
const dir = join(env.XDG_DATA_HOME || join(env.HOME,'.local/share'),'opencode');
fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(join(dir,'marker'),action);
const login = action === 'logout' && process.argv[5];
if (login) {
  // OpenCode 2.0 to 2.2 can miss a login just after their start.
  const missed = join(env.HOME,'missed');
  if (fs.existsSync(join(env.HOME,'never')) || !fs.existsSync(missed)) { fs.writeFileSync(missed,''); process.exit(1); }
  new (require('node:sqlite').DatabaseSync)(join(dir,'opencode.db')).prepare('DELETE FROM credential WHERE id = ?').run(login);
}
if (action === 'login') console.log('https://auth.openai.com/codex/device Enter code: ABCD-1234');
`;

const oauth = { type: 'oauth', access: 'invented', refresh: 'invented-refresh', expires: 1 };
/** The tables of OpenCode 2 that matter here, with two OpenAI logins and one of another provider. */
function save_logins(data: string) {
  const path = join(data, 'opencode/opencode.db');
  mkdirSync(join(data, 'opencode'), { recursive: true });
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE migration (id TEXT PRIMARY KEY);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY);
    CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, value TEXT);
    INSERT INTO migration VALUES ('first');
    INSERT INTO session_v2 VALUES ('of-the-person')`);
  const add = database.prepare('INSERT INTO credential VALUES (?, ?, ?)');
  add.run('cred_one', 'openai', JSON.stringify(oauth));
  add.run('cred_two', 'openai', JSON.stringify(oauth));
  add.run('cred_key', 'anthropic', '{"type":"key","key":"invented"}');
  database.close();
  return path;
}
function rows(path: string, query: string) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return database.prepare(query).all();
  } finally {
    database.close();
  }
}

// Risk: the model list misses the logins, writes to the data of the person, or renews a login that
// then works only in the copy.
async function check_model_list_copy(environment: NodeJS.ProcessEnv, database: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'opencode-copy-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const folder = join(database, '..');
  const before = [readFileSync(database), readdirSync(folder)];
  const { OPENCODE_DB: copy } = Object.fromEntries(await catalog.environment(environment, cwd));
  expect([readFileSync(database), readdirSync(folder)]).toEqual(before);
  expect(copy).toBe(join(cwd, 'opencode.db'));
  const logins = rows(copy!, 'SELECT id, value FROM credential ORDER BY id');
  expect(logins.map(({ id }) => id)).toEqual(['cred_key', 'cred_one', 'cred_two']);
  expect(JSON.parse(String(logins[1]!.value))).toMatchObject({ access: 'invented', refresh: '' });
  expect(rows(copy!, 'SELECT * FROM migration')).toHaveLength(1);
  expect(rows(copy!, 'SELECT * FROM session_v2')).toEqual([]);
  const env = { XDG_DATA_HOME: join(folder, '..') };
  expect(catalog.allow_default!('opencode/big-pickle', env)).toBe(false);
  expect(catalog.allow_default!('anthropic/model', env)).toBe(true);
  const db = new DatabaseSync(database);
  db.exec("UPDATE credential SET integration_id='opencode-go' WHERE id='cred_key'");
  db.close();
  expect(catalog.allow_default!('opencode-go/model', env)).toBe(true);
  expect(catalog.allow_default!('opencode/model', env)).toBe(false);
  // Each account setting can replace the earlier model without replacing other fields.
  const config = join(cwd, '.config/opencode');
  const extra = join(cwd, 'extra');
  const custom = join(cwd, 'custom.json');
  const local = join(cwd, '.opencode');
  for (const dir of [config, extra, local]) mkdirSync(dir, { recursive: true });
  const settings = { HOME: cwd, OPENCODE_CONFIG_DIR: extra, OPENCODE_CONFIG: custom };
  const allowed = (model: string) => catalog.allow_default!(model, settings);
  const picked = 'opencode/flint-v1.1-free';
  const other = 'opencode/big-pickle';
  writeFileSync(join(config, 'opencode.json'), JSON.stringify({ model: picked }));
  expect(allowed(picked)).toBe(true);
  expect(allowed(other)).toBe(false);
  const quoted = 'opencode/https://example.test/"/*text*/,}';
  writeFileSync(
    join(config, 'opencode.jsonc'),
    `{
    // "model": "opencode/ignored",
    "model": ${JSON.stringify(quoted)}, /* keep this choice */
    "items": [1,],
  }`,
  );
  expect(allowed(quoted)).toBe(true);
  expect(allowed(picked)).toBe(false);
  writeFileSync(join(extra, 'opencode.json'), `{/* note */ "model": "${other}",}`);
  expect(allowed(other)).toBe(true);
  writeFileSync(custom, JSON.stringify({ model: picked }));
  expect(allowed(other)).toBe(false);
  expect(allowed(picked)).toBe(true);
  writeFileSync(join(local, 'opencode.json'), 'broken');
  expect(allowed(picked)).toBe(true);
  writeFileSync(join(local, 'opencode.jsonc'), JSON.stringify({ model: other }));
  expect(allowed(picked)).toBe(false);
  expect(allowed(other)).toBe(true);
  const legacy = { XDG_DATA_HOME: cwd };
  mkdirSync(join(cwd, 'opencode'));
  const file = join(cwd, 'opencode/auth.json');
  writeFileSync(file, '{"opencode":{}}');
  expect(catalog.allow_default!('opencode/model', legacy)).toBe(true);
  writeFileSync(join(cwd, 'opencode/opencode.db'), 'broken');
  expect(catalog.allow_default!('opencode/model', legacy)).toBe(false);
  expect(catalog.allow_default!(other, { ...settings, ...legacy })).toBe(false);
}

async function check_opencode_storage() {
  const home = mkdtempSync(join(tmpdir(), 'opencode-sign-in-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const executable = join(home, 'fake');
  writeFileSync(executable, command, { mode: 0o700 });
  const shared = join(home, '.local/share/opencode');
  mkdirSync(shared, { recursive: true });
  const decoy = join(shared, 'marker');
  writeFileSync(decoy, 'untouched');
  const log = join(home, 'calls');
  const calls = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  for (const machine of ['current', 'legacy', 'custom', 'default']) {
    const root = join(home, machine);
    const isolated = machine === 'current' || machine === 'legacy';
    const provider = isolated ? join(root, 'providers/opencode') : join(root, 'config');
    mkdirSync(provider, { recursive: true });
    const environment = {
      PATH: process.env.PATH,
      HOME: home,
      REGULAR_STAFF_EXECUTOR_ROOT: join(root, 'executor'),
      OPENCODE_CONFIG_DIR: machine === 'default' ? undefined : provider,
      OPENCODE_CONFIG: join(root, 'settings'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_STATE_HOME: join(root, 'state'),
      XDG_CONFIG_HOME: join(root, 'conf'),
    };
    const read_login = vi.fn(async () => ({
      status: 'unauthenticated' as const,
      account_label: null,
    }));
    const engine = new SignInEngine({
      ...executor,
      label: 'Test',
      manifest: opencode_driver.manifest,
      environment,
      home: provider,
      executable: () => executable,
      child_processes: new ChildProcesses(),
      read_login,
      bounds: { saved_login_tries: 2 },
    });
    try {
      const expected = Object.fromEntries(configuration(environment));
      expect(Object.fromEntries(await catalog.environment(environment, home))).toMatchObject(
        expected,
      );
      delete expected.OPENCODE_CONFIG;
      const marker = join(expected.XDG_DATA_HOME, 'opencode/marker');
      writeFileSync(log, '');
      const legacy = join(home, 'legacy-flag');
      if (machine === 'legacy') writeFileSync(legacy, '');
      await engine.start();
      await expect.poll(() => engine.read()?.state).toBe('unconfirmed');
      expect(readFileSync(decoy, 'utf8')).toBe('untouched');
      expect(readFileSync(marker, 'utf8')).toBe('login');
      const older = machine === 'legacy';
      const database = older ? null : save_logins(expected.XDG_DATA_HOME);
      if (database && machine === 'current') {
        await check_model_list_copy(environment, database);
        // The card says that nobody is signed in, but the login is still there.
        const never = join(home, 'never');
        writeFileSync(never, '');
        await expect(engine.sign_out!()).rejects.toThrow('could not sign Test out');
        rmSync(never);
        rmSync(join(home, 'missed'));
        writeFileSync(log, `${JSON.stringify(['login', expected])}\n`);
        expect(await engine.sign_out_for_removal!()).toBe('confirmed');
      } else await engine.sign_out!();
      if (database)
        expect(rows(database, 'SELECT id FROM credential')).toEqual([{ id: 'cred_key' }]);
      expect(readFileSync(marker, 'utf8')).toBe('logout');
      expect(readFileSync(decoy, 'utf8')).toBe('untouched');
      const actions = older
        ? ['login', 'login', 'list', 'logout']
        : ['login', 'list', 'logout', 'logout'];
      // The first sign-out of `current` misses its login.
      if (machine === 'current') actions.push('logout');
      expect(calls()).toEqual(actions.map((action) => [action, expected]));
      rmSync(legacy, { force: true });
      if (!isolated) continue;
      const link =
        machine === 'legacy' ? join(expected.XDG_DATA_HOME, 'opencode') : expected.XDG_DATA_HOME;
      const credential = join(expected.XDG_DATA_HOME, 'opencode/auth.json');
      for (const target of [credential, link]) {
        rmSync(target, { recursive: true, force: true });
        symlinkSync(target === credential ? decoy : shared, target);
        read_login.mockClear();
        await expect(engine.start()).rejects.toBeInstanceOf(SignInUnavailable);
        await expect(engine.sign_out!()).rejects.toBeInstanceOf(SignInUnavailable);
        expect(read_login).not.toHaveBeenCalled();
        expect(calls()).toHaveLength(actions.length);
      }
    } finally {
      await engine.shutdown();
    }
  }
}

async function check_kilo_and_muse_storage() {
  const home = mkdtempSync(join(tmpdir(), 'account-paths-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const executable = join(home, 'fake');
  const log = join(home, 'paths');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const env = process.env;
const paths = Object.fromEntries(Object.entries(env).filter(([name]) => /^(XDG_|MUSE_|KILO_|PLAN_|REGULAR_STAFF_)/.test(name)));
require('node:fs').appendFileSync(env.HOME+'/paths', JSON.stringify(paths)+'\\n');
if (process.argv.includes('login')) console.log(process.argv.includes('account')
  ? 'https://uts.kiloapps.io/device Enter code: ABCD-1234'
  : 'https://auth.meta.com/oauth/device/test confirm this code matches: ABCD-1234');
`,
    { mode: 0o700 },
  );
  const xdg = {
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
  };
  const muse = { XDG_CACHE_HOME: join(home, 'cache'), MUSE_AUTH_PATH: join(home, 'auth') };
  const root = join(home, 'muse');
  const kilo = { KILO_CONFIG_DIR: join(home, 'kilo') };
  for (const [driver, overrides, expected] of [
    [kilo_driver, { ...xdg, ...muse, ...kilo }, { ...xdg, ...kilo }],
    [
      muse_driver,
      { ...xdg, ...muse, REGULAR_STAFF_MUSE_CONFIG_ROOT: root },
      { ...xdg, ...muse, REGULAR_STAFF_MUSE_CONFIG_ROOT: root, XDG_CONFIG_HOME: root },
    ],
    [muse_driver, xdg, xdg],
    [muse_driver, {}, {}],
    [kilo_driver, {}, {}],
  ] as const) {
    const executor = await driver.executor();
    const engine = new SignInEngine({
      label: 'Test',
      manifest: driver.manifest,
      sign_in_environment: executor!.sign_in_environment,
      environment: {
        HOME: home,
        PATH: process.env.PATH,
        ...overrides,
        KILO_CONFIG: 'excluded',
        KILO_DB: 'excluded',
        MUSE_TOKEN: 'excluded',
        REGULAR_STAFF_WORKER_PROCESS_ROOT: join(home, 'workers'),
      },
      home,
      executable: () => executable,
      child_processes: new ChildProcesses(),
      read_login: async () => ({ status: 'unknown', account_label: null }),
    });
    try {
      writeFileSync(log, '');
      await engine.start();
      await expect.poll(() => engine.read()?.state).not.toBe('pending');
      await engine.sign_out!();
      expect(
        readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      ).toEqual([expected, expected].map(with_both_setting_names));
    } finally {
      await engine.shutdown();
    }
  }
}
