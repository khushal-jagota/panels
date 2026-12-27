import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { ShortCodeAttempt } from '../connections/contracts.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { GitHubShortCode } from './short_code.ts';

/** GitHub's `gh` with its own words. It signs in once `approve` exists. */
const FAKE_GH = `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { HOME, GH_CONFIG_DIR, GH_TOKEN } = process.env;
writeFileSync(join(HOME, 'seen.json'), JSON.stringify({ args: process.argv.slice(2), GH_CONFIG_DIR, GH_TOKEN, config: readFileSync(join(GH_CONFIG_DIR, 'config.yml'), 'utf8') }));
console.error('! First copy your one-time code: 7K2M-PXQ4');
console.error('Open this URL to continue in your web browser: https://github.com/login/device');
setInterval(() => {
  if (existsSync(join(HOME, 'fail'))) {
    process.stderr.write('failed to authenticate via web browser: ' + readFileSync(join(HOME, 'fail'), 'utf8') + '\\n');
    process.exit(1);
  }
  if (!existsSync(join(HOME, 'approve'))) return;
  // What 2.108.0 writes when GitHub gives a login with an end, although nobody asked for it.
  if (existsSync(join(HOME, 'insist')))
    writeFileSync(join(GH_CONFIG_DIR, 'hosts.yml'), 'github.com:\\n    users:\\n        mira:\\n            refreshable_oauth_token:\\n                access_token: gho_mira\\n                refresh_token: ghr_mira\\n                expires_in: "28800"\\n    user: mira\\n');
  else writeFileSync(join(GH_CONFIG_DIR, 'hosts.yml'), 'github.com:\\n    user: mira\\n    oauth_token: gho_mira\\n    users:\\n        mira:\\n            oauth_token: gho_mira\\n');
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
    config: string;
  };
  expect(seen.args).toContain('--insecure-storage');
  expect(seen.GH_TOKEN).toBeUndefined();
  // Without this line, `gh` 2.108.0 asks for a login that ends after 8 hours.
  expect(seen.config).toContain('expiring_credentials: disabled');
  writeFileSync(join(home, 'approve'), '');
  const end = async (open: ShortCodeAttempt) => {
    for (;;) {
      const answer = await open.poll();
      if (answer.state !== 'waiting') return answer;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  expect(await end(attempt)).toEqual({ state: 'approved', login: 'gho_mira' });
  expect(existsSync(seen.GH_CONFIG_DIR)).toBe(false);
  expect(await attempt.poll()).toEqual({ state: 'failed' });

  // GitHub can insist on a login that ends. It must not be saved as one that lasts.
  writeFileSync(join(home, 'insist'), '');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await end(await codes.start())).toMatchObject({
    state: 'failed',
    message: expect.stringContaining('ends after a few hours') as string,
  });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('refresh key'));
  expect(JSON.stringify(warn.mock.calls)).not.toContain('gho_mira');
  warn.mockRestore();

  // Risk: the person gets no way on, because an old code, a refusal and a fault read the same.
  rmSync(join(home, 'approve'));
  const ran_out = { state: 'timed_out', message: 'The code ran out. Get a new code.' };
  for (const [words, answer] of [
    ['context deadline exceeded', ran_out],
    ['The device code has expired. (expired_token)', ran_out],
    ['The user denied the request. (access_denied)', { state: 'not_approved' }],
    [
      'Post "https://github.com/login/oauth/access_token": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
      { state: 'failed' },
    ],
  ] as const) {
    rmSync(join(home, 'fail'), { force: true });
    const open = await codes.start();
    writeFileSync(join(home, 'fail'), words);
    expect(await end(open), words).toEqual(answer);
  }
});
