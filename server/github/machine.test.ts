import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { git_install_command } from './logic/git_command.ts';
import { GitHubMachine } from './machine.ts';

/**
 * A stand-in for GitHub's `gh` with its own words. It keeps the sign-in in `gh.json`, signs in
 * once `approve` exists, and answers for the account as GitHub does. Git is the real one.
 */
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2), home = process.env.HOME, state = join(home, 'gh.json');
const saved = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : null;
const fail = (code, text) => { console.error(text); process.exit(code); };
appendFileSync(join(home, 'gh.log'), args.join(' ') + '\\n');
const command = args.slice(0, 2).join(' ');
if (command === 'auth login') {
  console.error('! First copy your one-time code: 7K2M-PXQ4');
  console.error('Open this URL to continue in your web browser: https://github.com/login/device');
  setInterval(() => {
    if (!existsSync(join(home, 'approve'))) return;
    writeFileSync(state, JSON.stringify({ account: 'mira', token: 'gho_mira' }));
    process.exit(0);
  }, 20);
} else if (command === 'auth logout') {
  if (args.includes('--help')) console.log('  -u, --user string   The account to log out of');
  else rmSync(state);
} else if (command === 'auth git-credential') {
  if (args[2] === 'get' && saved) console.log('username=' + saved.account + '\\npassword=' + saved.token);
} else if (!saved) fail(4, 'To get started with GitHub CLI, please run:  gh auth login');
else if (command === 'auth token') console.log(saved.token);
else if (args[0] === 'api') {
  if (args.includes('user')) console.log(saved.account);
  else if (args.some((arg) => arg.startsWith('repos/acorn-books/'))) process.exit(0);
  else if (args.some((arg) => arg.startsWith('user/repos')))
    console.log('{"full_name":"acorn-books/shop","default_branch":"main"}');
  else fail(1, 'gh: Not Found (HTTP 404)');
}
`;
const PRIVATE = 'https://github.com/acorn-books/shop.git';
const REFUSED = "remote: Repository not found.\nfatal: repository '" + PRIVATE + "/' not found";
const processes = new ChildProcesses();
let home: string;
let github: Server;
let machine: GitHubMachine;
let revoked: string[];
let gh_path: string | null;

function git_account(): string | undefined {
  try {
    const answer = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      env: { HOME: home, PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    return /^username=(.*)$/m.exec(String(answer))?.[1];
  } catch {
    return undefined;
  }
}
/** A sign-in that Git had before, in its own store. */
function git_signed_in(account: string, token: string): void {
  const saved = join(home, 'my sign-ins');
  writeFileSync(join(home, '.gitconfig'), `[include]\n\tpath = mine\n${own_helper(saved)}`);
  writeFileSync(saved, `https://${account}:${token}@github.com\n`);
}
/** Set for GitHub alone, where `gh auth setup-git` would replace it. */
const own_helper = (saved: string) =>
  `[credential "https://github.com"]\n\thelper = \n\thelper = "store --file '${saved}'"\n`;
const connected = () =>
  writeFileSync(join(home, 'gh.json'), '{"account":"mira","token":"gho_mira"}');

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'panels-github-'));
  revoked = [];
  const accounts: Record<string, string> = { 'token-of-sam': 'sam', gho_mira: 'mira' };
  github = createServer(async (request, response) => {
    if (request.url === '/credentials/revoke') {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      revoked.push(...(JSON.parse(body) as { credentials: string[] }).credentials);
      response.writeHead(202).end();
      return;
    }
    if (request.headers.authorization?.endsWith('with-no-answer')) {
      response.writeHead(502).end();
      return;
    }
    const login = accounts[request.headers.authorization?.replace('Bearer ', '') ?? ''];
    response.writeHead(login === undefined ? 401 : 200).end(JSON.stringify({ login }));
  });
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
  gh_path = join(home, 'gh');
  writeFileSync(gh_path, FAKE_GH);
  chmodSync(gh_path, 0o755);
  machine = new GitHubMachine({
    environment: { HOME: home, PATH: process.env.PATH, GH_TOKEN: 'a-token-no-worker-sees' },
    executable_path: () => gh_path,
    child_processes: processes,
    one_shot_children: new OneShotChildren(processes),
    api: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
  });
});
afterEach(async () => {
  await machine.shutdown();
  await new Promise((resolve) => github.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

test('a person connects with a code, Git takes the sign-in, and sign-out ends it at GitHub', async () => {
  expect(await machine.status()).toEqual({
    git_installed: true,
    gh_installed: true,
    state: 'not_connected',
    account: null,
  });
  await expect(machine.repositories()).rejects.toThrow('GitHub is not connected on this machine.');
  const started = await machine.sign_in.start();
  expect(started).toMatchObject({
    state: 'pending',
    verification_url: 'https://github.com/login/device',
    user_code: '7K2M-PXQ4',
  });
  writeFileSync(join(home, 'approve'), '');
  await expect.poll(() => machine.sign_in.read()?.state).toBe('confirmed');
  expect(machine.sign_in.read()?.account_label).toBe('mira');
  expect(git_account()).toBe('mira');
  expect(await machine.repositories()).toEqual([
    { full_name: 'acorn-books/shop', default_branch: 'main' },
  ]);
  expect(await machine.sign_in.start()).toMatchObject({
    state: 'confirmed',
    account_label: 'mira',
    user_code: null,
  });
  const logins = readFileSync(join(home, 'gh.log'), 'utf8').match(/^auth login.*$/gm);
  expect(logins).toEqual([
    'auth login --hostname github.com --git-protocol https --web --scopes workflow',
  ]);

  await machine.sign_in.sign_out!();
  expect(revoked).toEqual(['gho_mira']);
  expect(existsSync(join(home, 'gh.json'))).toBe(false);
  expect(machine.sign_in.read()).toBeNull();
  expect(git_account()).toBeUndefined();
});

test('Git keeps a sign-in of its own that works, until the person takes the connected account', async () => {
  git_signed_in('sam', 'token-of-sam');
  const settings = readFileSync(join(home, '.gitconfig'), 'utf8');
  connected();
  await machine.repositories();
  expect(readFileSync(join(home, '.gitconfig'), 'utf8')).toBe(settings);
  expect(git_account()).toBe('sam');
  expect(await machine.explain_refused_clone(PRIVATE, REFUSED)).toEqual({
    sentence:
      'Git on this machine cannot open acorn-books/shop. Git there uses the account sam, not mira.',
  });
  await machine.use_for_git();
  await machine.use_for_git();
  expect(git_account()).toBe('mira');
  // The account can open it, so another refusal is not about the account.
  expect(await machine.explain_refused_clone(PRIVATE, REFUSED)).toBe('retry');
  // Sign-out ends the connected sign-in only, and Git goes back to the one it had.
  await machine.sign_in.sign_out!();
  expect(revoked).toEqual(['gho_mira']);
  expect(git_account()).toBe('sam');
  expect(readFileSync(join(home, '.gitconfig'), 'utf8').trim()).toBe(settings.trim());
  await expect(machine.use_for_git()).rejects.toThrow('GitHub is not connected');
  expect(git_account()).toBe('sam');
});

test('a refused clone names its cause, or gives Git the sign-in that it lacks', async () => {
  const unsigned =
    "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
  const not_connected = {
    sentence: 'GitHub is not connected on this machine. The Worker could not get acorn-books/shop.',
  };
  expect(await machine.explain_refused_clone(PRIVATE, unsigned)).toEqual(not_connected);
  expect(await machine.explain_refused_clone(PRIVATE, 'fatal: unable to access')).toBeNull();
  expect(await machine.explain_refused_clone('https://git.example/a/b', unsigned)).toBeNull();
  const over_ssh = 'ERROR: Repository not found.\nfatal: Could not read from remote repository.';
  expect(await machine.explain_refused_clone(PRIVATE, over_ssh)).toBeNull();
  gh_path = null;
  expect(await machine.explain_refused_clone(PRIVATE, unsigned)).toEqual(not_connected);
  await expect(machine.sign_in.start()).rejects.toThrow("GitHub's tool gh is missing");

  gh_path = join(home, 'gh');
  // Without an answer from GitHub, nothing of the person's is replaced.
  git_signed_in('mira', 'a-token-with-no-answer');
  connected();
  expect(await machine.explain_refused_clone(PRIVATE, REFUSED)).toBeNull();
  expect(git_account()).toBe('mira');
  git_signed_in('sam', 'a-token-that-ended');
  connected();
  expect(await machine.explain_refused_clone(PRIVATE, REFUSED)).toBe('retry');
  expect(git_account()).toBe('mira');
  expect(await machine.explain_refused_clone('https://github.com/mira/lost', REFUSED)).toEqual({
    sentence: 'GitHub does not let mira open mira/lost from this machine.',
  });
});

// Risk: a system that only resembles Ubuntu gets a command that nobody tried there.
test('only Ubuntu and Debian get a command that installs Git', () => {
  const command = 'sudo apt update && sudo apt install git';
  expect(git_install_command('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\n')).toBe(command);
  expect(git_install_command('ID=debian\nID_LIKE=x\n')).toBe(command);
  expect(git_install_command('ID=linuxmint\nID_LIKE="ubuntu debian"\n')).toBeUndefined();
});
