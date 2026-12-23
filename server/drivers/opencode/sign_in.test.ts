import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { SignInUnavailable } from '../core/sign_in.ts';
import { SignInEngine } from '../sign_in/engine.ts';
import { catalog } from './catalog.ts';
import { configuration } from './configuration.ts';
import { opencode_driver } from './driver.ts';
import { executor } from './runtime.ts';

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
if (action === 'login') console.log('https://auth.openai.com/codex/device Enter code: ABCD-1234');
`;

test('OpenCode login, legacy retry and logout use the machine storage and refuse redirection before launch', async ({
  onTestFinished,
}) => {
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
      PLAN_EXECUTOR_ROOT: join(root, 'executor'),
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
      await expect.poll(() => engine.read()?.state).not.toBe('pending');
      expect(readFileSync(decoy, 'utf8')).toBe('untouched');
      expect(readFileSync(marker, 'utf8')).toBe('login');
      await engine.sign_out!();
      expect(readFileSync(marker, 'utf8')).toBe('logout');
      expect(readFileSync(decoy, 'utf8')).toBe('untouched');
      const actions = machine === 'legacy' ? ['login', 'login', 'logout'] : ['login', 'logout'];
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
});
