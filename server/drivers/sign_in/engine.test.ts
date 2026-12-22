import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { antigravity_manifest } from '../antigravity/manifest.ts';
import type { DriverManifest } from '../core/manifest.ts';
import {
  SignInReturnUrlRefused,
  SignInUnavailable,
  UnknownSignInSession,
} from '../core/sign_in.ts';
import { OutputReader, SignInEngine } from './engine.ts';

/**
 * A stand-in for `agy` 1.5.10. `acp --login` prints its Google link as the real one does, reads
 * the return address from stdin, and saves the login for the right code. `acp` answers ACP
 * `initialize` with logout support, and removes the login on `logout`.
 */
const FAKE_AGY = `#!/usr/bin/env node
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const home = process.argv[process.argv.indexOf('--gemini-dir') + 1];
const state = join(home, 'antigravity-cli');
const lines = createInterface({ input: process.stdin });
if (process.argv.includes('--login')) {
  writeFileSync(join(home, 'login.pid'), String(process.pid));
  const link = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fake' +
    '&redirect_uri=' + encodeURIComponent('https://antigravity.google/oauth-callback') +
    '&response_type=code&scope=openid&state=fake-state';
  process.stdout.write('Open this link in a browser to log in with Google:\\n\\n  ' + link +
    '\\n\\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\\n');
  lines.once('line', (line) => {
    const url = new URL(line);
    if (url.searchParams.get('code') !== 'good-code') {
      console.log("couldn't log in: token exchange failed");
      process.exit(1);
    }
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'antigravity-oauth-token'), '{}');
    process.exit(0);
  });
} else {
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
  lines.on('line', (line) => {
    const { id, method } = JSON.parse(line);
    if (method === 'initialize')
      send({ id, result: { protocolVersion: 1, agentCapabilities: { auth: { logout: {} } } } });
    else if (method === 'logout') {
      rmSync(join(state, 'antigravity-oauth-token'), { force: true });
      send({ id, result: {} });
    }
  });
}
`;
/**
 * A device-code agent that, like Maki or Pi, refuses to sign in without a terminal, and asks
 * for a menu number whose place moves between versions. It saves its login and exits by itself.
 */
const FAKE_TERMINAL_AGENT = `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
if (process.argv[2] === 'newer-login') process.exit(4);
if (!process.stdin.isTTY) { console.error('An interactive terminal is required.'); process.exit(2); }
process.stdout.write('Login method:\\r\\n  1. Browser login\\r\\n  2. Something else\\r\\n  3. Device code login (headless)\\r\\nSelect [1-3]: ');
createInterface({ input: process.stdin }).once('line', (line) => {
  if (line.trim() !== '3') { console.log('wrong choice ' + line); process.exit(3); }
  process.stdout.write('\\x1b[1mOpen \\x1b[4mhttps://auth.example.test/device\\x1b[0m and enter code: AB12-CD34Z\\r\\n');
  setTimeout(() => { writeFileSync(join(process.env.FAKE_HOME, 'login'), 'ana@example.test'); process.exit(0); }, 300);
});
`;
const RETURN = 'https://antigravity.google/oauth-callback';
const children = new ChildProcesses();
let home: string;
let engine: SignInEngine;
const login = () => join(home, 'antigravity-cli', 'antigravity-oauth-token');
const login_is_running = () => {
  try {
    process.kill(Number(readFileSync(join(home, 'login.pid'), 'utf8')), 0);
    return true;
  } catch {
    return false;
  }
};
function engine_for(
  manifest: Pick<DriverManifest, 'home' | 'sign_in' | 'sign_out'>,
  script: string,
  signed_in: () => string | null,
): SignInEngine {
  const executable = join(home, 'agent');
  writeFileSync(executable, script);
  chmodSync(executable, 0o755);
  return new SignInEngine({
    label: 'Test agent',
    manifest,
    environment: process.env,
    home,
    executable: () => executable,
    child_processes: children,
    read_login: async () => {
      const account = signed_in();
      return account === null
        ? { status: 'unauthenticated', account_label: null }
        : { status: 'authenticated', account_label: account || null };
    },
  });
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sign-in-engine-'));
  engine = engine_for(antigravity_manifest, FAKE_AGY, () => (existsSync(login()) ? '' : null));
});
afterEach(async () => {
  await engine.shutdown();
  rmSync(home, { recursive: true, force: true });
});

// Risk: the paste path — the agent's printed link, the paste check and the stdin handoff —
// breaks, or a paste from another sign-in reaches the agent and ends the sign-in in force.
test('a pasted return address is checked, handed to the agent, and confirmed by the status probe', async () => {
  const started = await engine.start();
  expect(started).toMatchObject({
    state: 'awaiting_return_url',
    user_code: null,
    paste: 'address',
  });
  const link = new URL(started.verification_url!);
  expect(link.origin + link.pathname).toBe('https://accounts.google.com/o/oauth2/auth');

  const refused = engine.submit_return_url(
    started.session_id,
    `${RETURN}?code=good-code&state=another-sign-in`,
  );
  await expect(refused).rejects.toBeInstanceOf(SignInReturnUrlRefused);
  expect(engine.read()?.state).toBe('awaiting_return_url');
  expect(login_is_running()).toBe(true);

  const confirmed = await engine.submit_return_url(
    started.session_id,
    `${RETURN}?state=fake-state&code=good-code&scope=openid`,
  );
  expect(confirmed).toMatchObject({ state: 'confirmed', verification_url: null, paste: null });
  expect(existsSync(login())).toBe(true);
  expect(login_is_running()).toBe(false);
});

// Risk: a cancelled sign-in leaves the agent waiting on stdin, or another session id cancels it.
test('cancel stops the agent and ends the sign-in', async () => {
  const started = await engine.start();
  await expect(engine.cancel('another-session')).rejects.toBeInstanceOf(UnknownSignInSession);
  expect(login_is_running()).toBe(true);
  expect(await engine.cancel(started.session_id)).toMatchObject({ state: 'ended' });
  expect(login_is_running()).toBe(false);
});

// Risk: sign-out never reaches the agent, so its login stays saved; or the card keeps showing
// the confirmed sign-in it removed; or a failed logout escapes as an unmapped error; or an
// agent that is already signed out fails the sign-out step of another-account.
test('sign-out removes the login through ACP logout to a short-lived agent', async () => {
  const started = await engine.start();
  await engine.submit_return_url(started.session_id, `${RETURN}?state=fake-state&code=good-code`);
  expect(engine.read()?.state).toBe('confirmed');
  await engine.sign_out!();
  expect(existsSync(login())).toBe(false);
  expect(engine.read()).toBeNull();

  mkdirSync(join(home, 'antigravity-cli'), { recursive: true });
  writeFileSync(login(), '{}');
  await engine.shutdown();
  engine = engine_for(
    antigravity_manifest,
    FAKE_AGY.replace('agentCapabilities: { auth: { logout: {} } }', 'agentCapabilities: {}'),
    () => '',
  );
  await expect(engine.sign_out!()).rejects.toBeInstanceOf(SignInUnavailable);
  expect(existsSync(login())).toBe(true);

  // An agent that refuses to sign out because nothing is signed in (Vibe) has done what was asked.
  await engine.shutdown();
  engine = engine_for(
    antigravity_manifest,
    FAKE_AGY.replace('agentCapabilities: { auth: { logout: {} } }', 'agentCapabilities: {}'),
    () => null,
  );
  await expect(engine.sign_out!()).resolves.toBeUndefined();
});

// Risk: the hidden terminal (`script`) path fails, so the agents that refuse a pipe (Maki,
// Factory Droid, Pi) cannot sign in; or a menu answer reads the wrong number; or the
// code is read with the terminal's escapes in it; or the agent's own finish is not confirmed.
test('a device-code agent in a hidden terminal gets its menu answer and finishes by itself', async () => {
  await engine.shutdown();
  const saved = join(home, 'login');
  engine = engine_for(
    {
      home: undefined,
      sign_in: {
        kind: 'command',
        // This agent is older than the first login, and ends before it offers a link.
        arguments: ['newer-login'],
        older_arguments: [],
        terminal: true,
        environment: { FAKE_HOME: home },
        answers: [{ prompt: /(\d+)\. Device code login[\s\S]*?Select \[/, send: '$1' }],
        link: /https:\/\/auth\.example\.test\/device\b/,
        code: /enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
      },
    },
    FAKE_TERMINAL_AGENT,
    () => (existsSync(saved) ? readFileSync(saved, 'utf8') : null),
  );
  const started = await engine.start();
  expect(started).toMatchObject({
    state: 'pending',
    verification_url: 'https://auth.example.test/device',
    user_code: 'AB12-CD34Z',
    paste: null,
  });
  await expect.poll(() => engine.read()?.state, { timeout: 10_000 }).toBe('confirmed');
  expect(engine.read()).toMatchObject({ account_label: 'ana@example.test', user_code: null });
}, 15_000);

// Risk: a pipe or terminal read cuts a link, a code or an escape sequence in two, and the
// person is shown a broken link or a short code.
test('a link and code cut across output chunks are read whole', () => {
  const reader = new OutputReader({
    link: /https:\/\/example\.test\/device\S*/,
    code: /code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
  });
  for (const chunk of [
    'Open https://example.test/dev',
    'ice?x=1\x1b[3',
    '9m and enter code: ABCDE-FGH',
  ])
    reader.add(chunk);
  expect(reader.offer()).toBeNull();
  reader.add('IJ\n');
  expect(reader.offer()).toEqual({ link: 'https://example.test/device?x=1', code: 'ABCDE-FGHIJ' });
  // A link at the very end counts once the agent goes quiet.
  const quiet = new OutputReader({ link: /https:\/\/example\.test\/device\S*/ });
  quiet.add('Open https://example.test/device');
  expect([quiet.offer(), quiet.offer(true)]).toEqual([
    null,
    { link: 'https://example.test/device', code: null },
  ]);
});
