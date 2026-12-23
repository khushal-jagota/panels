import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { kilo_driver } from '../kilo/driver.ts';
import { muse_driver } from '../muse_code/driver.ts';
import { SignInEngine } from './engine.ts';

test('Kilo and Muse login and logout receive only their own storage overrides', async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(tmpdir(), 'account-paths-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const executable = join(home, 'fake');
  const log = join(home, 'paths');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const env = process.env;
const paths = Object.fromEntries(Object.entries(env).filter(([name]) => /^(XDG_|MUSE_|KILO_|PLAN_)/.test(name)));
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
      { ...xdg, ...muse, PLAN_MUSE_CONFIG_ROOT: root },
      { ...xdg, ...muse, PLAN_MUSE_CONFIG_ROOT: root, XDG_CONFIG_HOME: root },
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
        PLAN_WORKER_PROCESS_ROOT: join(home, 'workers'),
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
      ).toEqual([expected, expected]);
    } finally {
      await engine.shutdown();
    }
  }
});
