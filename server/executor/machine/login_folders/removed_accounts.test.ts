import {
  before_model_read,
  finish_model_read,
  PreviousReading,
} from '../../../drivers/hermes_agent/background_process.ts';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, onTestFinished, test, vi } from 'vitest';
import { uncontained_worker_supervision } from '../../../drivers/testing/uncontained_supervision.ts';
import { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import type { AgentAccountFolder } from '../../wire.generated.ts';
import { load_executor_drivers } from '../adapters.ts';
import { ExecutorPaths } from '../configuration.ts';
import { production_bindings } from '../host/entry.ts';
import { sign_out_added_accounts } from '../removal/sign_out.ts';
import { RemovedAccounts, TRIES } from './removed_accounts.ts';

const drivers = await load_executor_drivers();
/** Where each program with a sign-out keeps its login, and a folder on the way there. */
const LOGIN_FILES: Record<string, readonly string[]> = {
  claude: ['.credentials.json', '.claude.json'],
  codex: ['auth.json', 'secrets/codex_auth.age', 'secrets'],
  opencode: ['xdg-data/opencode/auth.json', 'xdg-data/opencode/opencode.db', 'xdg-data/opencode'],
  pi_coding_agent: ['auth.json'],
  maki: ['.local/state/maki/auth/openai.json', '.local/state'],
  kimi_code: ['credentials/kimi-code.json', 'credentials'],
  grok_build: ['auth.json'],
  hermes_agent: ['auth.json', 'shared/nous_auth.json', 'shared'],
};
const claude_login = (token: string) =>
  JSON.stringify({ claudeAiOauth: { refreshToken: `invented-${token}` } });
const OF_THE_PERSON = '{"of":"the person"}';
const real_now = performance.now.bind(performance);

/** A machine with fake programs, and a home that answers from `removed`. */
function machine() {
  const root = mkdtempSync(join(tmpdir(), 'removed-accounts-'));
  const bin = join(root, 'bin');
  const calls = join(root, 'calls');
  mkdirSync(bin);
  symlinkSync('/bin/rm', join(bin, 'rm'));
  symlinkSync('/usr/bin/git', join(bin, 'git'));
  // Without a login, the status ends with code 1, as in the real program, and a sign-out fails. `no-network` makes each one fail.
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
login="$CLAUDE_CONFIG_DIR/.credentials.json"
[ "$1" = --version ] && echo "99.0.0 (Claude Code)" && exit 0
if [ "$2" = status ]; then
  [ -f "$login" ] && echo '{"loggedIn": true, "email": "fern@example.test"}' && exit 0
  echo '{"loggedIn": false}'; exit 1
fi
if [ "$2" = logout ]; then
  echo "$CLAUDE_CONFIG_DIR" >> "${calls}"
  [ -f "${root}/no-network" ] && exit 1
  [ -f "$login" ] || exit 1
  rm "$login"
  [ -f "${root}/unconfirmed" ] || exit 0
  echo "Logged out on this computer, but Anthropic didn't confirm the login was revoked."
  read code < "${root}/unconfirmed"; exit "$code"
fi
exit 1
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/sh
[ "$1" = --version ] && echo "codex-cli 99.0.0" && exit 0
[ "$1" = logout ] && echo "$CODEX_HOME" >> "${calls}"
echo 'Not logged in' >&2; exit 1
`,
    { mode: 0o700 },
  );
  // These say only that they ran, and with which folder. The version command reads no login.
  for (const [name, folder] of [
    ['opencode', 'OPENCODE_CONFIG_DIR'],
    ['pi', 'PI_CODING_AGENT_DIR'],
    ['maki', 'HOME'],
    ['kimi', 'KIMI_CODE_HOME'],
    ['grok', 'GROK_HOME'],
    ['hermes', 'HERMES_HOME'],
  ] as const)
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\n[ "$1" = --version ] && exit 1\necho "$${folder}" >> "${calls}"\nexit 1\n`,
      {
        mode: 0o700,
      },
    );
  const environment = {
    // Only fakes, so that no case can sign out the login of the person who runs it.
    PATH: bin,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
  };
  const paths = new ExecutorPaths(join(root, 'executor'));
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const owners = { child_processes, one_shot_children };
  const bindings = production_bindings(
    {
      paths,
      revision: 'synthetic',
      executor_id: 'synthetic',
      panels_server_url: 'http://127.0.0.1:9',
      runtime: { child: true, ready_path: null, handoff_path: null },
    },
    environment,
    drivers.filter(({ driver_kind }) => driver_kind in LOGIN_FILES),
  );
  const adapters = bindings.adapters({
    ...owners,
    worker_supervision: uncontained_worker_supervision(one_shot_children),
  } as never);
  const catalog = bindings.catalog(adapters, owners as never, () => {}, {} as never);
  onTestFinished(async () => {
    await catalog.stop({ deadline: performance.now() / 1000 + 10 });
    rmSync(root, { recursive: true, force: true });
  });
  const removed = new Set<string>();
  const running = new Set<string>();
  const asked: AgentAccountFolder[][] = [];
  const home = { answers: true };
  const key = ({ program, account_id }: AgentAccountFolder) => `${program}/${account_id}`;
  const removed_accounts = async (folders: readonly AgentAccountFolder[]) => {
    asked.push([...folders]);
    if (!home.answers) throw new Error('Home is away.');
    // Home answers with more than the machine asked. The machine takes only its own folders.
    return [
      ...folders.filter((folder) => removed.has(key(folder))),
      { program: 'claude', account_id: 'claude' },
      { program: '..', account_id: '..' },
    ];
  };
  const warnings: string[] = [];
  const start = () =>
    new RemovedAccounts({
      executor_root: paths.root,
      adapters,
      catalog,
      client: { removed_accounts },
      runner: { can_still_use_account: async (program, id) => running.has(`${program}/${id}`) },
      git: { children: one_shot_children, environment },
      warn: (message) => void warnings.push(message),
    });
  let cleanup = start();
  // Only the wait between two questions reads a clock that the test moves.
  let minutes = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => real_now() + minutes * 61_000);
  onTestFinished(() => void vi.restoreAllMocks());
  const folder = (program: string, account_id: string) =>
    join(paths.root, 'agent-accounts', program, account_id);
  return {
    root,
    paths,
    environment,
    adapters,
    catalog,
    removed,
    running,
    asked,
    home,
    warnings,
    folder,
    kept: join(paths.root, 'removed-agent-accounts'),
    signed_out: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []),
    restart: () => void (cleanup = start()),
    /** One question to home, a minute later. */
    minute: () => {
      minutes += 1;
      return cleanup.cleanup(new AbortController().signal);
    },
    login(program: string, account_id: string, login = true) {
      const path = folder(program, account_id);
      mkdirSync(path, { recursive: true });
      if (login) writeFileSync(join(path, '.credentials.json'), claude_login(account_id));
      return path;
    },
  };
}
function real_programs() {
  // The programs here are fakes in a temporary folder, so the real process code can run them.
  vi.stubEnv('VITEST', undefined);
  onTestFinished(() => void vi.unstubAllEnvs());
}

// Risk: a login stays after its removal, goes under an agent that still runs or takes the recorded
// usage or unsaved work with it. Or home hears of a delete or a sign-out that did not happen.
test('a removed account signs out and its login goes, or home hears why not', async () => {
  real_programs();
  const m = machine();
  const usage = async () => {
    // The usage worker keeps the test switch, so it asks nobody for prices.
    vi.stubEnv('VITEST', 'true');
    const result = await m.catalog.backend_result('usage', {
      backend_key: '',
      operation: 'read_usage_summary',
      usage_summary_input: { sinceDay: '2026-08-01', untilDay: '2026-08-02', timeZone: 'UTC' },
    });
    try {
      return JSON.parse(await text(await result.open())).backend_result.buckets;
    } finally {
      await result.close();
      vi.stubEnv('VITEST', undefined);
    }
  };
  const person = join(m.root, 'claude');
  mkdirSync(person);
  writeFileSync(join(person, '.credentials.json'), claude_login('person'));
  const work = m.login('claude', 'acc_work');
  const team = m.login('claude', 'acc_team');
  const stopped_sign_in = m.login('claude', 'acc_empty', false);
  const stopped_in_codex = m.login('codex', 'acc_empty_too', false);
  const unknown_program = m.login('later_program', 'acc_new');
  mkdirSync(join(work, 'projects/p'), { recursive: true });
  writeFileSync(
    join(work, 'projects/p/session.jsonl'),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-08-01T10:00:00Z',
      sessionId: 'session',
      requestId: 'request',
      message: { id: 'message', model: 'test', usage: { input_tokens: 10, output_tokens: 5 } },
    }) + '\n',
  );
  const counted = await usage();
  expect(counted).toHaveLength(1);

  // Nobody is removed, or home does not answer: nothing goes.
  await m.minute();
  m.home.answers = false;
  m.removed.add('claude/acc_work');
  await expect(m.minute()).rejects.toThrow('Home is away.');
  m.home.answers = true;
  expect(existsSync(join(work, '.credentials.json'))).toBe(true);
  expect(m.signed_out()).toEqual([]);

  // An agent still runs. The login waits for it, but nothing new starts with it.
  m.running.add('claude/acc_work');
  await m.minute();
  expect(existsSync(join(work, '.credentials.json'))).toBe(true);
  expect(() => m.adapters.account('claude', 'acc_work')).toThrow('not signed in');
  expect(() => m.adapters.account('claude', 'acc_work', { create: true })).toThrow('not signed in');
  m.adapters.account('claude', 'acc_team');

  // A copy of home from before the removal calls the account present again.
  m.removed.delete('claude/acc_work');
  await m.minute();
  m.adapters.account('claude', 'acc_work');

  m.running.clear();
  for (const one of [
    'claude/acc_work',
    'claude/acc_empty',
    'codex/acc_empty_too',
    'later_program/acc_new',
  ])
    m.removed.add(one);
  await m.minute();
  for (const folder of [work, stopped_sign_in, stopped_in_codex, unknown_program])
    expect(existsSync(folder), folder).toBe(false);
  expect(m.signed_out().sort()).toEqual([stopped_sign_in, stopped_in_codex, work].sort());
  expect(existsSync(join(team, '.credentials.json'))).toBe(true);
  expect(existsSync(join(person, '.credentials.json'))).toBe(true);
  expect(m.warnings).toEqual([expect.stringContaining('An agent can still run with it.')]);
  expect(await usage()).toEqual(counted);

  // Home hears of it one time, and only now that the folders are gone.
  expect(m.asked.flat().filter(({ outcome }) => outcome !== undefined)).toEqual([]);
  await m.minute();
  const told = m.asked.at(-1)!;
  expect(
    told
      .filter(({ outcome }) => outcome === 'deleted')
      .map((one) => one.account_id)
      .sort(),
  ).toEqual(['acc_empty', 'acc_empty_too', 'acc_work']);
  // This machine code cannot sign the unknown program out, and home may have promised it.
  expect(told).toContainEqual({
    program: 'later_program',
    account_id: 'acc_new',
    outcome: 'sign_out_failed',
  });
  await m.minute();
  expect(m.asked.at(-1)).toEqual([{ program: 'claude', account_id: 'acc_team' }]);
  expect(await usage()).toEqual(counted);

  await a_sign_out_that_fails();
  await a_folder_that_cannot_go();
  await unsaved_work();
  await links_to_a_login();
  await copies_of_a_login();
  await a_home_that_leaves();
  await a_process_that_holds_the_login();
}, 180_000);

async function a_process_that_holds_the_login() {
  // Only Linux shows the login folder of a process.
  if (process.platform !== 'linux') return;
  // Hermes leaves a process with the login after its last chat, also when no sign-out can run.
  const m = machine();
  const ids = ['acc_own', 'acc_linked', 'acc_old_number'];
  const at = ids.map((id) => m.login('hermes_agent', id, false));
  writeFileSync(join(m.root, 'of-the-person'), OF_THE_PERSON);
  symlinkSync(join(m.root, 'of-the-person'), join(at[1]!, 'auth.json'));
  const processes: ChildProcess[] = [];
  const process_in = async (folder: string, HERMES_HOME = folder, first_command = '') => {
    mkdirSync(folder, { recursive: true });
    const child = spawn('/bin/sh', ['-c', `${first_command}echo ready; exec /bin/sleep 600`], {
      env: { HERMES_HOME },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    onTestFinished(() => void child.kill('SIGKILL'));
    await once(child.stdout, 'data');
    writeFileSync(join(folder, 'gateway.pid'), JSON.stringify({ pid: child.pid }));
    return child;
  };
  const home_of_the_person = join(m.root, '.hermes');
  for (const [index, folder] of at.entries())
    // The last number belongs to the Hermes of the person now.
    processes.push(
      await process_in(
        folder,
        index === 2 ? home_of_the_person : folder,
        index === 0 ? 'trap "" TERM; ' : '',
      ),
    );
  // A refused stop after a successful list must not start another helper on each refresh.
  const account = join(m.root, 'reading');
  const start = vi.fn(async () => process_in(account));
  async function read() {
    await before_model_read(account);
    const helper = await start();
    await expect(
      finish_model_read(account, account, async () => {
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    return helper;
  }
  const helper = await read();
  await expect(read()).rejects.toBeInstanceOf(PreviousReading);
  await expect(read()).rejects.toBeInstanceOf(PreviousReading);
  expect(start).toHaveBeenCalledOnce();
  helper.kill('SIGTERM');
  await once(helper, 'exit');
  await before_model_read(account);
  const ended = () => processes.map(({ signalCode }) => signalCode);
  // A conversation has a home and a process of its own. The person has the one of the first account.
  const chat = join(at[0]!, 'regular-staff-chats/t_one/chat');
  const chat_process = await process_in(chat);
  symlinkSync(join(m.root, 'of-the-person'), join(chat, 'auth.json'));
  const first = join(m.paths.root, 'agent-chats/hermes_agent/t_one/chat');
  const first_process = await process_in(first);
  const person = await process_in(home_of_the_person);
  // An update of Hermes in a conversation, and one in an added account.
  const start_file = (name: string) => join(home_of_the_person, 'hermes-agent/.hermes/bin', name);
  const python = (home: string) => `#!/bin/sh\nexec ${home}/tools/python/bin/python3 "$@"\n`;
  for (const folder of ['tools', 'hermes-agent/.hermes/bin'])
    mkdirSync(join(home_of_the_person, folder), { recursive: true });
  for (const [name, home] of [
    ['hermes', first],
    ['hermes-acp', at[1]!],
  ] as const) {
    symlinkSync(join(home_of_the_person, 'tools'), join(home, 'tools'));
    writeFileSync(start_file(name), python(home), { mode: 0o755 });
  }
  const operation = 'sign_out';
  const first_account = { backend_key: 'hermes_agent', account_id: 'hermes_agent', operation };
  await (await m.catalog.backend_result(operation, first_account as never)).close();
  expect([first_process, chat_process, person].map(({ signalCode }) => signalCode)).toEqual([
    'SIGTERM',
    null,
    null,
  ]);
  expect(readFileSync(start_file('hermes'), 'utf8')).toBe(python(home_of_the_person));
  expect(statSync(start_file('hermes')).mode & 0o777).toBe(0o755);
  rmSync(join(m.root, 'calls'), { force: true });
  for (const id of ids) m.removed.add(`hermes_agent/${id}`);
  await m.minute();
  expect(ended()).toEqual([null, 'SIGTERM', null]);
  expect(at.map((folder) => existsSync(folder))).toEqual([true, false, false]);
  processes[0]!.kill('SIGKILL');
  await m.minute();
  expect(at.map((folder) => existsSync(folder))).toEqual([false, false, false]);
  expect(ended()).toEqual(['SIGKILL', 'SIGTERM', null]);
  expect(m.signed_out()).toEqual([at[2], at[0]]);
  expect(readFileSync(start_file('hermes-acp'), 'utf8')).toBe(python(home_of_the_person));
  expect([chat_process, person].map(({ signalCode }) => signalCode)).toEqual(['SIGTERM', null]);
  expect(readFileSync(join(m.root, 'of-the-person'), 'utf8')).toBe(OF_THE_PERSON);
}

async function a_sign_out_that_fails() {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const m = machine();
  const work = m.login('claude', 'acc_work');
  writeFileSync(join(m.root, 'no-network'), '');
  m.removed.add('claude/acc_work');
  const outcomes = () => m.asked.flat().filter(({ outcome }) => outcome !== undefined);
  for (let tries = 1; tries < TRIES; tries++) await m.minute();
  // Time without an answer of home does not count.
  m.home.answers = false;
  for (let away = 0; away < 5; away++) await expect(m.minute()).rejects.toThrow('Home is away.');
  m.home.answers = true;
  expect(m.signed_out()).toHaveLength(TRIES - 1);
  expect(existsSync(join(work, '.credentials.json'))).toBe(true);
  await m.minute();
  expect(existsSync(work)).toBe(false);
  expect(outcomes()).toEqual([]);

  // Home can be away, or the machine can start again, before home has the answer.
  const failed = { program: 'claude', account_id: 'acc_work', outcome: 'sign_out_failed' };
  m.home.answers = false;
  await expect(m.minute()).rejects.toThrow('Home is away.');
  m.home.answers = true;
  m.restart();
  await m.minute();
  await m.minute();
  expect(outcomes()).toEqual([failed, failed]);

  // Claude deletes its login here, but the provider did not confirm. Another try cannot help.
  for (const code of ['0', '1']) {
    const unconfirmed = machine();
    writeFileSync(join(unconfirmed.root, 'unconfirmed'), `${code}\n`);
    const at = unconfirmed.login('claude', 'acc_work');
    unconfirmed.removed.add('claude/acc_work');
    // An outcome that nobody can read stops no other account, and it proves no sign-out.
    mkdirSync(join(unconfirmed.kept, 'claude/acc_damaged'), { recursive: true });
    writeFileSync(join(unconfirmed.kept, 'claude/acc_damaged/removal-outcome.json'), '');
    await unconfirmed.minute();
    expect(existsSync(at), code).toBe(false);
    await unconfirmed.minute();
    expect(unconfirmed.asked.at(-1), code).toEqual([failed]);
    expect(unconfirmed.asked[0], code).toContainEqual({
      program: 'claude',
      account_id: 'acc_damaged',
      outcome: 'sign_out_failed',
    });
  }
}
async function a_folder_that_cannot_go() {
  // It is no deleted login. After an hour, home hears why it stays.
  const m = machine();
  mkdirSync(join(m.kept, 'claude'), { recursive: true });
  m.login('claude', 'acc_team');
  m.removed.add('claude/acc_team');
  writeFileSync(join(m.kept, 'claude/acc_team'), 'in the way');
  for (let tries = 0; tries <= TRIES; tries++) await m.minute();
  expect(m.asked.flat().filter(({ outcome }) => outcome === 'deleted')).toEqual([]);
  expect(m.warnings).toHaveLength(1);
  expect(m.asked.findLast((folders) => folders.some(({ stays_because }) => stays_because))).toEqual(
    [{ program: 'claude', account_id: 'acc_team', stays_because: expect.any(String) }],
  );

  // An agent that never ends keeps the login, and home hears that too.
  const kept = machine();
  const in_use = kept.login('claude', 'acc_work');
  kept.removed.add('claude/acc_work');
  kept.running.add('claude/acc_work');
  for (let tries = 0; tries <= TRIES; tries++) await kept.minute();
  expect(existsSync(join(in_use, '.credentials.json'))).toBe(true);
  expect(kept.asked.at(-1)).toEqual([
    {
      program: 'claude',
      account_id: 'acc_work',
      stays_because: 'An agent can still run with it.',
    },
  ]);
  // It signs out, but its folder cannot go. Then home comes back from a copy from before the
  // removal, and the person signs in again. The next removal must sign that login out too.
  kept.running.clear();
  chmodSync(dirname(in_use), 0o500);
  await kept.minute();
  chmodSync(dirname(in_use), 0o700);
  expect(kept.signed_out()).toEqual([in_use]);
  kept.removed.clear();
  await kept.minute();
  kept.login('claude', 'acc_work');
  kept.removed.add('claude/acc_work');
  await kept.minute();
  expect(existsSync(in_use)).toBe(false);
  expect(kept.signed_out()).toEqual([in_use, in_use]);
  expect(kept.asked.at(-1)).toEqual([{ program: 'claude', account_id: 'acc_work' }]);
}
async function unsaved_work() {
  // It stays, but the login goes. A check can ask origin, so it runs only each ten minutes.
  const working = machine();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fern', '-c', 'user.email=fern@example.test', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const repository = join(working.root, 'repository');
  git(working.root, 'init', '--bare', 'origin');
  git(working.root, 'clone', 'origin', repository);
  git(repository, 'commit', '--allow-empty', '-m', 'base');
  git(repository, 'push', 'origin', 'HEAD');
  const with_work = working.login('claude', 'acc_work');
  // Claude keeps the recorded usage in this folder, and it moves only after the work is saved.
  const work_folder = join(with_work, 'projects/unsaved');
  const linked_git = join(with_work, 'linked');
  const outside = join(working.root, 'outside');
  for (const path of [work_folder, join(with_work, 'projects/saved'), outside])
    git(repository, 'worktree', 'add', '--detach', path);
  git(repository, 'worktree', 'lock', join(with_work, 'projects/saved'));
  mkdirSync(linked_git);
  symlinkSync(join(repository, '.git'), join(linked_git, '.git'));
  writeFileSync(join(with_work, 'projects/session'), 'usage');
  writeFileSync(join(working.root, 'unconfirmed'), '0\n');
  // A link and a clone inside the login folder hold nothing back.
  symlinkSync(outside, join(with_work, 'link'));
  git(working.root, 'clone', 'origin', join(with_work, 'plugin'));
  for (const path of [work_folder, linked_git, outside, join(with_work, 'plugin')])
    writeFileSync(join(path, 'idea.txt'), 'only here');
  working.removed.add('claude/acc_work');
  await working.minute();
  const left = () =>
    (readdirSync(with_work, { recursive: true }) as string[])
      .filter((path) => !path.startsWith('linked/.git/'))
      .sort();
  expect(left()).toEqual([
    'linked',
    'linked/.git',
    'linked/idea.txt',
    'projects',
    'projects/session',
    'projects/unsaved',
    'projects/unsaved/.git',
    'projects/unsaved/idea.txt',
  ]);
  expect(readFileSync(join(outside, 'idea.txt'), 'utf8')).toBe('only here');
  for (let tries = 0; tries <= TRIES; tries++) await working.minute();
  // Home hears of the failed sign-out beside the work, because the work can stay for ever.
  // The last question asks about this account again, right before the look at its folder.
  expect(working.asked.findLast(([one]) => one?.stays_because)).toEqual([
    {
      program: 'claude',
      account_id: 'acc_work',
      outcome: 'sign_out_failed',
      stays_because: `The login itself is deleted. This work is only there: ${linked_git}: changes that are not committed. And 1 more.`,
    },
  ]);
  expect(working.signed_out()).toEqual([with_work]);
  git(work_folder, 'add', '-A');
  git(work_folder, 'commit', '-m', 'saved');
  git(work_folder, 'push', 'origin', 'HEAD:refs/heads/saved');
  rmSync(linked_git, { recursive: true });
  let minutes = 0;
  for (; minutes < 10 && existsSync(with_work); minutes++) await working.minute();
  expect(existsSync(with_work)).toBe(false);
  expect(minutes).toBeGreaterThan(1);
  expect(git(repository, 'worktree', 'list')).not.toContain(with_work);
  await working.minute();
  expect(working.asked.at(-1)).toEqual([
    { program: 'claude', account_id: 'acc_work', outcome: 'sign_out_failed' },
  ]);
  expect(readFileSync(join(working.kept, 'claude/acc_work/projects/session'), 'utf8')).toBe(
    'usage',
  );
}
async function links_to_a_login() {
  // A link in the path can lead to the login of the person, so no sign-out may follow it.
  for (const step of ['', 'claude', 'claude/acc_work']) {
    const linked = machine();
    linked.login('claude', 'acc_work');
    linked.removed.add('claude/acc_work');
    const from = join(linked.paths.root, 'agent-accounts', step);
    const person = join(linked.root, 'of-the-person');
    renameSync(from, person);
    symlinkSync(person, from);
    for (let tries = 0; tries <= TRIES; tries++) await linked.minute();
    expect(linked.signed_out(), step).toEqual([]);
    expect(existsSync(join(linked.folder('claude', 'acc_work'), '.credentials.json'))).toBe(true);
    expect(linked.asked.flat().filter(({ outcome }) => outcome !== undefined)).toEqual([]);
    expect(linked.asked.at(-2)).toEqual([
      {
        program: 'claude',
        account_id: 'acc_work',
        stays_because: expect.stringContaining('is not a folder'),
      },
    ]);
  }

  // The login file can be a link too. Then the account goes at once, without a sign-out.
  const files = machine();
  expect(
    drivers.flatMap(({ driver_kind, manifest }) => (manifest.removal_sign_out ? driver_kind : [])),
  ).toEqual(expect.arrayContaining(Object.keys(LOGIN_FILES)));
  const of_the_person = join(files.root, 'of-the-person');
  const with_link: string[] = [];
  const without_link: string[] = [];
  for (const [program, names] of Object.entries(LOGIN_FILES)) {
    for (const [index, name] of names.entries()) {
      const at = files.login(program, `acc_${index}`, false);
      const target = join(of_the_person, program, String(index));
      const login = names.find((other) => other.startsWith(`${name}/`));
      const file = login === undefined ? target : join(target, login.slice(name.length + 1));
      for (const path of [file, join(at, name)]) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(file, OF_THE_PERSON);
      symlinkSync(target, join(at, name));
      with_link.push(at, file);
      files.removed.add(`${program}/acc_${index}`);
    }
    // A link to something else is no reason to keep the login at the provider.
    const other = files.login(program, 'acc_skills');
    symlinkSync(of_the_person, join(other, 'skills'));
    without_link.push(other);
    files.removed.add(`${program}/acc_skills`);
  }
  // A second name of the same file is not a link, but it is the same login.
  const second_name = files.login('codex', 'acc_name', false);
  linkSync(join(of_the_person, 'codex/0'), join(second_name, 'auth.json'));
  files.removed.add('codex/acc_name');
  await files.minute();
  expect([...new Set(files.signed_out())].sort()).toEqual(without_link.sort());
  for (let index = 0; index < with_link.length; index += 2) {
    expect(existsSync(with_link[index]!), with_link[index]).toBe(false);
    expect(readFileSync(with_link[index + 1]!, 'utf8')).toBe(OF_THE_PERSON);
  }
  expect(existsSync(second_name)).toBe(false);
  await files.minute();
  expect(
    files.asked
      .at(-1)!
      .filter(({ outcome }) => outcome === 'sign_out_failed')
      .map(({ program, account_id }) => files.folder(program, account_id)),
  ).toEqual(
    expect.arrayContaining([...with_link.filter((_, index) => index % 2 === 0), second_name]),
  );
}
// Risk: a person removes the home and does not read that a login can stay valid at the provider.
async function a_home_that_leaves() {
  const { root, paths, environment, login } = machine();
  writeFileSync(join(root, 'bin/pi'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  login('claude', 'acc_ends');
  writeFileSync(join(login('codex', 'acc_shared', false), 'auth.json'), '{}');
  for (const program of ['pi_coding_agent', 'mastracode']) login(program, 'acc_stays', false);
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const open = await sign_out_added_accounts({
    paths,
    environment,
    child_processes,
    panels_server_url: 'http://127.0.0.1:9',
    worker_supervision: uncontained_worker_supervision(one_shot_children),
    signal: new AbortController().signal,
    shared: [{ program: 'codex', account_id: 'acc_shared' }],
  });
  expect(open.map(({ program, because }) => [program, because]).sort()).toEqual([
    ['Codex', 'shared'],
    ['MastraCode', 'provider_not_told'],
    ['Pi', 'provider_not_told'],
  ]);
}
async function copies_of_a_login() {
  // Codex ends each saved login at the provider, so none of them may be in use somewhere else.
  const login = (token: string) => ({ tokens: { refresh_token: `invented-${token}` } });
  const saved = (token: string, other: string) => ({
    ...login(token),
    other_sessions: [login(other)],
  });
  for (const [what, person, leaving, team, signs_out] of [
    ['a login of its own', saved('P', 'P2'), saved('W', 'W2'), saved('T', 'T2'), true],
    ['a first account without a login', null, login('W'), login('T'), true],
    ['a copy of the first account', login('P'), login('P'), login('T'), false],
    ['a copy of another added account', login('P'), login('T'), login('T'), false],
    ['a copy of a saved login of the first', saved('P', 'P2'), login('P2'), login('T'), false],
    ['a copy of a saved login of another', login('P'), login('T2'), saved('T', 'T2'), false],
    ['the first account as a saved login', login('P'), saved('W', 'P'), login('T'), false],
    ['another account as a saved login', login('P'), saved('W', 'T'), login('T'), false],
    ['an unreadable login', login('P'), '{', login('T'), false],
    ['an unreadable first account', '{', login('W'), login('T'), false],
    ['an unreadable other account', login('P'), login('W'), '{', false],
    [
      'unreadable saved logins',
      login('P'),
      { ...login('W'), other_sessions: 'x' },
      login('T'),
      false,
    ],
  ] as const) {
    const codex = machine();
    const leaving_folder = codex.login('codex', 'acc_work', false);
    const stay = [
      [join(codex.root, 'codex'), person],
      [codex.login('codex', 'acc_team', false), team],
    ] as const;
    const content = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
    for (const [folder, value] of [...stay, [leaving_folder, leaving] as const]) {
      mkdirSync(folder, { recursive: true });
      if (value !== null) writeFileSync(join(folder, 'auth.json'), content(value));
    }
    codex.removed.add('codex/acc_work');
    await codex.minute();
    expect(codex.signed_out(), what).toEqual(signs_out ? [leaving_folder] : []);
    expect(existsSync(leaving_folder), what).toBe(false);
    for (const [folder, value] of stay)
      if (value !== null)
        expect(readFileSync(join(folder, 'auth.json'), 'utf8'), what).toBe(content(value));
    await codex.minute();
    expect(codex.asked.at(-1), what).toContainEqual({
      program: 'codex',
      account_id: 'acc_work',
      outcome: signs_out ? 'deleted' : 'sign_out_failed',
    });
  }
  // Claude has one login in the folder.
  for (const [what, person, leaving, team, signs_out] of [
    ['a login of its own', claude_login('P'), claude_login('W'), claude_login('T'), true],
    ['no file, as on a Mac', null, claude_login('W'), claude_login('T'), true],
    ['a copy of the first account', claude_login('P'), claude_login('P'), null, false],
    ['a copy of another added account', null, claude_login('T'), claude_login('T'), false],
    ['an unreadable login', claude_login('P'), '{', null, false],
    ['an unreadable first account', '{', claude_login('W'), null, false],
    ['an unreadable other account', null, claude_login('W'), '{"claudeAiOauth":1}', false],
  ] as const) {
    const claude = machine();
    const folders = [
      [join(claude.root, 'claude'), person],
      [claude.login('claude', 'acc_team', false), team],
      [claude.login('claude', 'acc_work', false), leaving],
    ] as const;
    for (const [folder, value] of folders) {
      mkdirSync(folder, { recursive: true });
      if (value !== null) writeFileSync(join(folder, '.credentials.json'), value);
    }
    claude.removed.add('claude/acc_work');
    await claude.minute();
    expect(claude.signed_out(), what).toEqual(signs_out ? [folders[2][0]] : []);
    expect(existsSync(folders[2][0]), what).toBe(false);
    for (const [folder, value] of folders.slice(0, 2))
      if (value !== null)
        expect(readFileSync(join(folder, '.credentials.json'), 'utf8'), what).toBe(value);
  }
}
