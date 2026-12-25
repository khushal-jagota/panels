import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { GitHubShortCode } from './short_code.ts';

/** GitHub's `gh` with its own words. It signs in once `approve` exists. */
const FAKE_GH = `#!/usr/bin/env node
const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { HOME, GH_CONFIG_DIR, GH_TOKEN } = process.env;
writeFileSync(join(HOME, 'seen.json'), JSON.stringify({ args: process.argv.slice(2), GH_CONFIG_DIR, GH_TOKEN }));
console.error('! First copy your one-time code: 7K2M-PXQ4');
console.error('Open this URL to continue in your web browser: https://github.com/login/device');
setInterval(() => {
  if (!existsSync(join(HOME, 'approve'))) return;
  writeFileSync(join(GH_CONFIG_DIR, 'hosts.yml'), 'github.com:\\n    user: mira\\n    oauth_token: gho_mira\\n    users:\\n        mira:\\n            oauth_token: gho_mira\\n');
  process.exit(0);
}, 20);
`;
const home = mkdtempSync(join(tmpdir(), 'panels-github-'));
const codes = new GitHubShortCode({
  environment: { HOME: home, PATH: process.env.PATH, GH_TOKEN: 'of-the-person' },
  gh: async () => join(home, 'gh'),
  child_processes: new ChildProcesses(),
});
afterEach(async () => {
  await codes.shutdown();
  rmSync(home, { recursive: true, force: true });
});

// Gap: the sign-in engine has its own tests, but not that this login leaves no copy behind and
// never reads the sign-in of the person on the home.
test('a short code gives its login one time and leaves no copy on the home', async () => {
  writeFileSync(join(home, 'gh'), FAKE_GH);
  chmodSync(join(home, 'gh'), 0o755);
  const attempt = await codes.start();
  expect(attempt).toMatchObject({
    user_code: '7K2M-PXQ4',
    sign_in_url: 'https://github.com/login/device',
  });
  expect(await attempt.poll()).toEqual({ state: 'waiting' });
  const seen = JSON.parse(readFileSync(join(home, 'seen.json'), 'utf8')) as {
    args: string[];
    GH_CONFIG_DIR: string;
    GH_TOKEN?: string;
  };
  expect(seen.args).toContain('--insecure-storage');
  expect(seen.GH_TOKEN).toBeUndefined();
  writeFileSync(join(home, 'approve'), '');
  let answer = await attempt.poll();
  while (answer.state === 'waiting') {
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer = await attempt.poll();
  }
  expect(answer).toEqual({ state: 'approved', login: 'gho_mira' });
  expect(existsSync(seen.GH_CONFIG_DIR)).toBe(false);
  expect(await attempt.poll()).toEqual({ state: 'failed' });
});
