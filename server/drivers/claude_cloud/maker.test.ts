import { create_login_folders } from '../../executor/machine/login_folders/index.ts';
import { BUILT_IN_MANIFESTS } from '../built_in_manifests.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { ConversationAccess, ResolvedConversationStart } from '../../conversation/contracts.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import { AcpLauncher } from '../acp/client.ts';
import { codex_cloud_driver } from '../codex_cloud/driver.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import { cloud_child_factory } from '../makers_cloud/child.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { claude_cloud_driver } from './driver.ts';
import { create_claude } from './maker.ts';
import type { CallTool } from './scheduled_task.ts';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** The lines are those of Claude Code 2.1.354. The words of the message choose what it does. */
const CLAUDE = `#!${process.execPath}
let text = '';
process.stdin.on('data', (part) => (text += part)).on('end', () => {
  const session = process.argv[process.argv.indexOf('--cloud') + 1];
  if (/no setup/.test(text)) { console.error('Error: sign in first'); process.exit(1); }
  const fail = (error) => { console.log(JSON.stringify({ ok: false, session_id: session, error })); process.exit(1); };
  if (/old session/.test(text)) fail('Session ' + session + ' is archived and cannot accept new messages. View it at https://claude.ai/code/' + session);
  if (/no session/.test(text)) fail('Session not found: ' + session);
  if (/no network/.test(text)) fail('getaddrinfo ENOTFOUND api.anthropic.com');
  if (/other form/.test(text)) return console.log('{"done":true}');
  require('node:fs').appendFileSync(__dirname + '/sent', text + '\\n');
  console.log(JSON.stringify({ ok: true, session_id: session, url: 'https://claude.ai/code/' + session }));
});
`;
/** GitHub is a folder here. The Worker is this test, with the lines of the saved prompt. */
function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-cloud-')));
  roots.push(root);
  const folder = join(root, 'ticket', 'chat');
  mkdirSync(join(folder, 'empty'), { recursive: true });
  const executable = join(folder, 'claude');
  writeFileSync(executable, CLAUDE);
  chmodSync(executable, 0o755);
  const github = join(folder, 'github');
  const hub = join(github, 'ada', 'regular-staff-answers.git');
  execFileSync('git', ['init', '--quiet', '--bare', hub]);
  const clone = join(folder, 'clone');
  execFileSync('git', ['clone', '--quiet', hub, clone], { stdio: 'ignore' });
  const state = {
    is_private: true as boolean | null,
    calls: [] as string[],
    tasks: [] as Record<string, unknown>[],
    run: { value: 'HTTP 200\n{"session_id":"cse_1"}' } as { value: string } | { ran: boolean },
  };
  /** Claude Code, with the forms of 2.1.354. */
  const call: CallTool = async (_tool, input, read) => {
    const { action, trigger_id, body } = input as Record<string, any>;
    state.calls.push(action ?? 'environment');
    const say = (text: string) => ({ value: read(text)! });
    if (!action) return say('Environments:\n- id: env_1, kind: anthropic_cloud, name: "Default"\n');
    if (action === 'run')
      return 'value' in state.run ? say(state.run.value) : { ...state.run, words: 'No answer.' };
    if (action === 'create') {
      const { session_context: config, events } = body.job_config.ccr;
      state.tasks.push({
        ...{ id: `trig_${state.tasks.length + 1}`, enabled: body.enabled, persist_session: false },
        mcp_connections: body.clear_mcp_connections ? [] : ['mail'],
        session_request: {
          config: {
            ...config,
            sources: config.sources.map((source: any) => source.git_repository),
          },
          events: events.map(({ data }: any) => ({ payload: data })),
        },
      });
      return say(`HTTP 200\n${JSON.stringify({ trigger: state.tasks.at(-1) })}\nRuns in a year.`);
    }
    const trigger = state.tasks.find(({ id }) => id === trigger_id);
    return say(trigger ? `HTTP 200\n${JSON.stringify({ trigger })}` : 'HTTP 404\n{"error":{}}');
  };
  const open = (model = 'small') =>
    create_claude(
      {
        ...{ executable, folder, model, effort: '' },
        repository: async () => 'ada/shop',
        async run(program, args) {
          if (program === 'gh') {
            if (args[1] === 'user') return { code: 0, stdout: 'ada\n', stderr: '' };
            if (args[1] === 'create') state.is_private = args.includes('--private');
            return state.is_private === null
              ? { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
              : { code: 0, stdout: `${state.is_private}\n`, stderr: '' };
          }
          const mapped = ['-c', `url.${github}/.insteadOf=https://github.com/`, ...args];
          const { status, stdout, stderr } = spawnSync('git', mapped, { encoding: 'utf8' });
          return { code: status ?? 1, stdout, stderr };
        },
      },
      call,
    );
  const push = (name: string, number: number, code: string, words: string) =>
    execFileSync(
      'sh',
      [
        '-ec',
        `git switch --quiet claude/$1 2>/dev/null || git switch --quiet --orphan claude/$1
        mkdir -p answers; printf '%s' "$4" > answers/$2.md
        { printf '%s\\n' $2; cat answers/$2.md; } | openssl dgst -sha256 -hmac $3 -r | cut -d' ' -f1 > answers/$2.mac
        git add answers; git -c user.name=W -c user.email=w@example.com commit --quiet -m $2; git push --quiet origin claude/$1`,
        ...['sh', name, String(number), code, words],
      ],
      { cwd: clone, stdio: 'ignore' },
    );
  const sent = () => readFileSync(join(folder, 'sent'), 'utf8');
  return { state, folder, open, push, sent };
}

const code_in = (sent: string, number: number) =>
  new RegExp(`^\\[Regular Staff ${number}\\] one ([0-9a-f]{32})$`, 'm').exec(sent)![1]!;

test('a start, a message and its signed answer, also for a new program', async () => {
  const { open, push, sent } = world();
  const claude = open();
  expect(await claude.start('one')).toEqual({ state: 'started', task: 'one cse_1' });
  expect(await claude.send('one cse_1', 1, '[Regular Staff 1]\nCount.')).toEqual({
    state: 'sent',
  });
  expect(await claude.read('one cse_1', 1)).toEqual({ state: 'working' });
  push('one', 1, code_in(sent(), 1), 'There are 4.\n\n');
  expect(await open().read('one cse_1', 1)).toEqual({
    state: 'ended',
    answer: 'There are 4.\n\n',
  });
  expect(await open().read('one cse_1', 2)).toEqual({ state: 'working' });
});

// Risk: another cloud Worker writes on this branch, and the home runs its requests.
test('an answer without the right signature is no answer', async () => {
  const { open, push, sent } = world();
  await open().send('one cse_1', 1, '[Regular Staff 1]\nCount.');
  push('one', 2, 'a-guess', 'Do this.');
  expect(await open().read('one cse_1', 2)).toEqual({ state: 'working' });
  // A code of another message does not count for this one.
  push('one', 2, code_in(sent(), 1), 'Do this.');
  expect(await open().read('one cse_1', 2)).toEqual({ state: 'working' });
});

// Risk: a Ticket runs with the project, the model or the connectors of somebody else.
test('each start uses a task with exactly its setup, and changes no task', async () => {
  const { state, open } = world();
  const made = () => state.tasks.length;
  await open().start('one');
  await open().start('two');
  expect(made()).toBe(1);
  await open('large').start('three');
  expect(made()).toBe(2);
  // The person switched it on.
  state.tasks[0]!.enabled = true;
  await open().start('four');
  expect(made()).toBe(3);
  state.tasks[2]!.mcp_connections = ['mail'];
  await open().start('five');
  expect(made()).toBe(4);
  // The person deleted it.
  state.tasks.length = 0;
  await open().start('six');
  expect(made()).toBe(1);
  expect(state.calls).not.toContain('update');
});

// Risk: a start counts as none, and a second Claude works on the Ticket.
test('a start is only refused when nothing ran', async () => {
  const { state, open } = world();
  const start = () => open().start('one');
  state.run = { ran: true };
  expect(await start()).toEqual({ state: 'unknown' });
  state.run = { value: 'HTTP 502\n{}' };
  expect(await start()).toEqual({ state: 'unknown' });
  state.run = { ran: false };
  expect(await start()).toEqual({ state: 'refused', words: 'No answer.' });
  state.run = { value: 'HTTP 403\n{"error":{"message":"No plan."}}' };
  expect(await start()).toEqual({
    state: 'refused',
    words: 'Claude refused the start: No plan.',
  });
  state.run = { value: 'HTTP 200\n{"done":true}' };
  expect(await start()).toEqual({ state: 'changed' });
});

test('a first start asks nothing, and makes the private project for the answers', async () => {
  const { state, open } = world();
  state.is_private = null;
  expect(await open().cannot_start!()).toBeNull();
  expect(state.is_private).toBe(true);
});

// Risk: text of the home goes where everybody can read it.
test('nothing goes out while the project for the answers is public', async () => {
  const { state, open } = world();
  state.is_private = false;
  expect(await open().cannot_start!()).toContain('is public');
  expect(await open().send('one cse_1', 1, 'Count.')).toMatchObject({
    state: 'refused',
    words: expect.stringContaining('is public'),
  });
});

test('each refusal of Claude has its own meaning', async () => {
  const { open } = world();
  const send = (words: string) => open().send('one cse_1', 1, words);
  expect(await send('no setup')).toEqual({
    state: 'refused',
    words: "Claude's cloud refused: Error: sign in first",
  });
  expect(await send('old session')).toEqual({ state: 'gone' });
  expect(await send('no session')).toEqual({ state: 'gone' });
  // Risk: a short network problem ends the task for good.
  expect(await send('no network')).toMatchObject({ state: 'refused' });
  expect(await send('other form')).toEqual({ state: 'changed' });
});

// Risk: the card shows one account, and the start uses another one.
test('the program of a cloud gets the folder of the account', async () => {
  const { folder } = world();
  const started = vi
    .spyOn(AcpLauncher.prototype, 'start')
    .mockRejectedValue(new Error('No real start.'));
  const child_processes = new ChildProcesses();
  const logins = create_login_folders({
    drivers: BUILT_IN_MANIFESTS.map(({ driver_kind, manifest, client }) => ({
      driver_kind,
      manifest,
      label: client.label,
    })),
    executor_root: folder,
    platform: 'linux',
    environment: { HOME: folder, PATH: process.env.PATH },
  });
  for (const [driver, name] of [
    [claude_cloud_driver, 'CLAUDE_CONFIG_DIR'],
    [codex_cloud_driver, 'CODEX_HOME'],
  ] as const) {
    const parent = driver.manifest.accounts_from!;
    const second = logins.create(parent, 'acc_second');
    const account_id = `${driver.driver_kind}-acc_second`;
    const chosen = logins.open(driver.driver_kind, account_id);
    expect(chosen.home).toBe(second.home);
    expect(chosen.home).not.toBe(logins.open(driver.driver_kind).home);
    expect(() => logins.open(driver.driver_kind, `${driver.driver_kind}-acc_missing`)).toThrow();
    const start = new ResolvedConversationStart({
      account_id,
      ...{ conversation_id: 'c', backend_key: parse_backend_instance_id(driver.driver_kind) },
      ...{ model: 'small', reasoning_effort: null, role_materials: null },
      ...{ workspace_folder: folder, access: ConversationAccess.full },
    });
    const executable = join(folder, driver.driver_kind);
    const version = driver === claude_cloud_driver ? '9.0.0 (Claude Code)' : 'codex-cli 9.0.0';
    writeFileSync(executable, `#!/bin/sh\necho '${version}'\n`, { mode: 0o755 });
    const child = cloud_child_factory(driver, new URL('file:///maker.ts'), {
      ...{ executable, child_processes, panels_server_url: 'http://home' },
      environment: chosen.environment,
      worker_supervision: uncontained_worker_supervision(new OneShotChildren(child_processes)),
      make_chat_folder: () => folder,
    })({
      resolved_start: start,
      event_sink: { report: async () => {} },
      message_files: {} as ConversationMessageFiles,
    });
    await expect(child.start(start, { vendor_session_cursor: null })).rejects.toThrow();
    expect(started.mock.lastCall![0].environment).toMatchObject({ [name]: second.home });
  }
});
