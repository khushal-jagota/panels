import { session_machine, lines, read } from '../../testing/saved_session.ts';
import { codex_manifest } from '../manifest.ts';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readlinkSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { attachment_cases, attachment_inputs } from '../../testing/attachment_inputs.ts';
import { parse_backend_instance_id } from '../../core/identity.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ALLOWED_STAFF_COMMANDS } from '../../../agent_access/allowed_commands.ts';
import { profile_arguments, write_allowed_command_rules } from './access.ts';
import { READ_ONLY_NAMES } from '../../../agent_access/program_settings.ts';
import * as questions from '../../core/question.ts';
import { answer_codex_question } from './question.ts';
import { plain_command } from './asks.ts';
import { JsonNumber } from '../../../core/http/numeric_json.ts';
import { decode_notification } from './protocol.ts';
import { ASK_WITHDRAWAL_TIMEOUT_SECONDS } from './adapter_configuration.ts';
import * as B from '../../../conversation/backends/contracts.ts';
import {
  ResolvedConversationStart,
  ConversationAccess,
  PromptDeliveryMode,
} from '../../../conversation/contracts.ts';
import { MessageImage, text_message_content } from '../../../conversation/message_content.ts';
import { MessageFileMissing } from '../../../conversation/record/message_files.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import type { OldCopyOff } from '../../../conversation/contracts.ts';
import { CodexAppServerError } from './errors.ts';
import type { CodexServerMessageHandler } from './client.ts';
import { CodexOutputLineLimitExceeded, CodexRequestRejected, CodexWireFailed } from './client.ts';
import {
  OUTPUT_LINE_LIMIT_REASON,
  RESUME_OPTION_UNSUPPORTED_REASON,
} from '../../../conversation/backends/safe_failures.ts';
import {
  session_format,
  codex_app_server_child_launch,
  CodexAppServerBackendChild,
} from './adapter.ts';
import { codex_selection_transition } from '../models.ts';
import { codex_driver } from '../driver.ts';
import type { CodexClient } from './adapter.ts';
import { Deferred } from '../../../core/deferred.ts';
import { error_summary } from './events.ts';
import { name_chatgpt_limit } from '../../core/chatgpt_limit.ts';
import { codex_account_limit } from './account_limit.ts';

async function setup(
  message_files = {} as ConversationMessageFiles,
  start_agent_turn?: B.BackendEventSink['start_agent_turn'],
  started: {
    model?: string;
    reasoning_effort?: string | null;
    vendor_session_cursor?: string | null;
    previous_account_id?: string;
    worker?: boolean;
    notice?: B.SessionNotice;
    before_thread?: (methods: string[]) => Promise<void>;
    asks_first_in?: string;
    older_codex?: boolean;
    shared_skill_originals?: string[];
    old_copies_off?: OldCopyOff[];
    refused_config?: (servers: Record<string, { url?: string }>) => string | undefined;
  } = {},
) {
  let handler!: CodexServerMessageHandler;
  let next = 0;
  const pending = new Map<number, Deferred<unknown>>();
  const calls: [string, unknown][] = [];
  const report = vi.fn(async (_turn: B.TurnToken | null, _event: B.BackendEventValue) => {});
  const client: CodexClient = {
    is_alive: true,
    end_reason: null,
    start: vi.fn(async () => {}),
    async stop() {},
    async request(method, params) {
      calls.push([method, params]);
      if (method === 'thread/start' || method === 'thread/resume') {
        await handler.on_notification('thread/started', {
          thread: { id: 'thread', parentThreadId: null },
        });
        const { permissions, config } = params as { permissions?: string; config?: any };
        const refused = started.refused_config?.(config?.mcp_servers ?? {});
        if (refused) throw new CodexAppServerError(refused);
        return {
          thread: { id: 'thread', ephemeral: false },
          model: 'server-choice',
          activePermissionProfile:
            permissions && !started.older_codex ? { id: permissions, extends: ':workspace' } : null,
        };
      }
      if (method === 'skills/list') return { data: [] };
      if (method === 'plugin/installed') return { marketplaces: [] };
      if (method === 'app/installed') return { apps: [] };
      return {};
    },
    async begin_request(method, params) {
      calls.push([method, params]);
      const request_id = ++next;
      const answer = new Deferred<unknown>();
      pending.set(request_id, answer);
      return { request_id, promise: Promise.resolve({}) };
    },
    async finish_request(_method, answer) {
      return pending.get(answer.request_id)!.promise;
    },
    async notify() {},
    respond: vi.fn(async () => {}),
    async respond_with_error() {},
    standard_error_tail: () => null,
    standard_error_bytes_so_far: () => 0,
    standard_error_since: () => null,
    async settle_standard_error() {},
  };
  const start = new ResolvedConversationStart({
    conversation_id: 'conversation',
    shared_skill_originals: started.shared_skill_originals,
    old_copies_off: started.old_copies_off,
    previous_account_id: started.previous_account_id,
    backend_key: parse_backend_instance_id('codex'),
    model: started.model ?? 'test-model',
    reasoning_effort: started.reasoning_effort === undefined ? 'low' : started.reasoning_effort,
    workspace_folder: started.asks_first_in ?? '/tmp',
    asks_first: started.asks_first_in !== undefined,
    mode: 'approve_for_me',
    access: ConversationAccess.full,
    role_materials: started.worker
      ? {
          role_text: 'Worker',
          identity_environment_variables: [
            ['PLAN_ACTOR', 'worker'],
            ['PLAN_TICKET_ID', 'synthetic'],
          ],
        }
      : null,
  });
  const child = new CodexAppServerBackendChild({
    child_processes: new ChildProcesses(),
    launch: { argv: ['/never/run/codex', 'app-server'] },
    resolved_start: start,
    event_sink: { report, start_agent_turn },
    message_files,
    client_factory(options) {
      handler = options.handler;
      return client;
    },
  });
  await child.start(start, {
    vendor_session_cursor: started.vendor_session_cursor ?? null,
    notice: started.notice,
    ...(started.before_thread
      ? { before_thread: () => started.before_thread!(calls.map(([method]) => method)) }
      : {}),
  });
  const token = { conversation_id: 'conversation', turn_number: 1 };
  const prompt = () =>
    child.write_prompt(token, text_message_content('hello'), {
      sender_label: 'Owner',
      sender_content: text_message_content('hello'),
      mode: PromptDeliveryMode.queue,
      selection_change: null,
    });
  const reply = (id: number, result: unknown) => pending.get(id)!.resolve(result);
  return { child, client, handler, report, calls, token, prompt, reply, pending };
}

// A read without an id while a steer waits can be the read of that steer.
test.each(attachment_cases)('Codex sends %s in both a new turn and a steer', async (shape) => {
  const input = await attachment_inputs('conversation', shape);
  const state = await setup(input.files);
  try {
    const options = { sender_label: 'Owner', sender_content: input.content };
    const writing = state.child.write_prompt(state.token, input.content, {
      ...options,
      mode: PromptDeliveryMode.steer,
      selection_change: null,
    });
    await vi.waitFor(() => expect(state.pending.has(1)).toBe(true));
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    const request = vi.spyOn(state.client, 'request').mockResolvedValue({ turnId: 'native' });
    const interrupt = async (turnId: string, client_ids: readonly (string | null)[]) => {
      const threadId = 'thread';
      for (const clientId of client_ids) {
        const item = { type: 'userMessage', clientId };
        await state.handler.on_notification(
          'item/started',
          decode_notification('item/started', { threadId, turnId, item })!,
        );
      }
      const cancelled = state.child.cancel_running_turn();
      await state.handler.on_notification('turn/completed', {
        threadId,
        turn: { id: turnId, status: 'interrupted', error: null },
      });
      return await cancelled;
    };
    for (const message_id of ['read', 'unread'])
      await expect(
        state.child.steer(state.token, input.content, { ...options, message_id }),
      ).resolves.toBeInstanceOf(B.BackendSteerAccepted);
    const pieces = [
      { type: 'text', text: expect.stringContaining(input.text) },
      ...(input.file_path
        ? [{ type: 'text', text: expect.stringContaining(input.file_path) }]
        : []),
      ...(input.image_path ? [{ type: 'localImage', path: input.image_path }] : []),
    ];
    expect(state.calls.find(([method]) => method === 'turn/start')?.[1]).toMatchObject({
      input: pieces,
    });
    expect(request).toHaveBeenCalledWith(
      'turn/steer',
      expect.objectContaining({
        expectedTurnId: 'native',
        clientUserMessageId: 'unread',
        input: pieces,
      }),
      expect.anything(),
    );
    const client_ids = { text: ['read'], file: [null], 'file and image': ['read', null] }[shape];
    const proved = shape === 'text' ? { unread_steers: ['unread'] } : undefined;
    expect(await interrupt('native', client_ids)).toEqual(proved);
    if (shape !== 'text') return;

    // The proof of the first turn does not make a read without an id certain in a later turn.
    const token = { ...state.token, turn_number: 2 };
    const next = state.child.write_prompt(token, input.content, {
      ...options,
      mode: PromptDeliveryMode.queue,
      selection_change: null,
    });
    await vi.waitFor(() => expect(state.pending.has(2)).toBe(true));
    state.reply(2, { turn: { id: 'later', status: 'inProgress' } });
    await next;
    request.mockResolvedValue({ turnId: 'later' });
    await state.child.steer(token, input.content, { ...options, message_id: 'doubtful' });
    expect(await interrupt('later', [null])).toBe(undefined);
  } finally {
    await state.child.stop();
    await input.close();
  }
});

function question_request(binary: string, args: readonly string[]) {
  const server = join(import.meta.dirname, '../../..');
  const fixture = 'drivers/codex/testing/question_request.ts';
  const files = [fixture, 'memory/agents/tools.ts', 'memory/commands.ts'];
  const isolation = ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL'];
  const runtime = ['/usr', '/lib', '/lib64'].flatMap((path) => ['--ro-bind', path, path]);
  const folders = ['--dev', '/dev', '--proc', '/proc', '--tmpfs', '/scratch', '--dir', '/empty'];
  const programs = [
    '--ro-bind',
    process.execPath,
    '/probe/node',
    '--ro-bind',
    binary,
    '/probe/codex',
  ];
  const sources = files.flatMap((file) => ['--ro-bind', join(server, file), '/probe/' + file]);
  const result = execFileSync(
    '/usr/bin/bwrap',
    [
      ...isolation,
      ...runtime,
      ...folders,
      ...programs,
      ...sources,
      '--chdir',
      '/empty',
      '/probe/node',
      '/probe/' + fixture,
      ...args,
    ],
    {
      encoding: 'utf8',
      env: { HOME: '/scratch/home', PATH: '/probe:/usr/bin', TMPDIR: '/scratch' },
    },
  );
  return JSON.parse(result);
}

test('Codex starts in its sandbox and asks in plain words, or does not start if it cannot ask first', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'codex-asks-first-'));
  const ask_program = vi.spyOn(questions, 'ask_program').mockResolvedValue({
    code: 0,
    out: '{"item":{"type":"agent_message","text":"ok"}}\n{"type":"turn.completed","usage":{}}',
    err: '',
  });
  try {
    for (const tools of [undefined, { address: 'http://memory.invalid', pass: 'test' }]) {
      await answer_codex_question({ executable: '/never/run/codex' } as never, {
        model: 'gpt-5.5',
        text: 'Question',
        folder,
        signal: new AbortController().signal,
        tools,
      });
      const args = ask_program.mock.calls.at(-1)![1];
      expect(args[args.indexOf('agents.enabled=false') - 1]).toBe('-c');
      expect(args[args.indexOf('multi_agent') - 1]).toBe('--disable');
      expect(args[args.indexOf('skills.include_instructions=false') - 1]).toBe('-c');
      expect(args[args.indexOf('web_search="disabled"') - 1]).toBe('-c');
      const binary = process.env.CODEX_TEST_BINARY;
      if (binary) {
        expect(question_request(binary, args)).toEqual({
          catalog: false,
          tools: tools
            ? [
                'apply_patch',
                'list_mcp_resource_templates',
                'list_mcp_resources',
                'read_mcp_resource',
                'tool_search',
              ]
            : ['apply_patch', 'tool_search'],
          commands: tools
            ? ['mcp__memory.list_commands', 'mcp__memory.read_skill', 'mcp__memory.use_command']
            : [],
        });
      }
    }
    await answer_codex_question({ executable: '/never/run/codex' } as never, {
      model: 'gpt-5.5',
      text: 'File.',
      folder,
      signal: new AbortController().signal,
      tools: { address: 'http://memory.invalid', pass: 'test' },
      web: true,
    });
    const web_args = ask_program.mock.calls.at(-1)![1];
    expect(web_args[web_args.indexOf('web_search="live"') - 1]).toBe('-c');
    expect(web_args).not.toContain('web_search="disabled"');

    const used_up = { resets_at: null, this_model_only: false };
    for (const [message, refusal, limit] of [
      ['You’ve hit your usage limit. Try again later.', 'usage_limit', used_up],
      [
        'You’ve hit your usage limit. To get more access now, send a request to your admin or try again at Jan 5th, 2040 3:45 PM.',
        'usage_limit',
        { ...used_up, resets_at: new Date(2040, 0, 5, 15, 45).toISOString() },
      ],
      [
        'You’ve hit your usage limit for GPT-5. Switch to another model now, or try again later.',
        'usage_limit',
        { ...used_up, this_model_only: true },
      ],
      ['Your workspace is out of credits. Add credits to continue.', 'usage_limit', used_up],
      [
        'You hit your spend cap set in your workspace. Increase your spend cap to continue.',
        'usage_limit',
        used_up,
      ],
      ['Quota exceeded. Check your plan and billing details.', 'usage_limit', used_up],
      ['Your project has reached its spend limit.', 'usage_limit', used_up],
      ['exceeded retry limit, last status: 429 Too Many Requests', 'usage_limit', null],
      ['Selected model is at capacity. Please try a different model.', 'failed', null],
    ] as const) {
      ask_program.mockResolvedValueOnce({
        code: 1,
        out: JSON.stringify({ type: 'turn.failed', error: { message } }),
        err: '',
      });
      await expect(
        answer_codex_question({ executable: '/never/run/codex' } as never, {
          model: 'gpt-5.5',
          text: 'Question',
          folder,
          signal: new AbortController().signal,
        }),
        message,
      ).rejects.toMatchObject({ refusal, limit });
    }
  } finally {
    ask_program.mockRestore();
  }
  const [, profile] = profile_arguments();
  for (const name of READ_ONLY_NAMES) expect(profile).toContain(`"${name}"="read"`);
  await expect(
    setup(undefined, undefined, { asks_first_in: folder, older_codex: true }),
  ).rejects.toThrow('This version of Codex cannot work in a mode that asks');
  // Its folder of rules is a link.
  await mkdir(join(folder, 'agent/.codex'), { recursive: true });
  await mkdir(join(folder, 'other'));
  await symlink(join(folder, 'other'), join(folder, 'agent/.codex/rules'));
  await expect(write_allowed_command_rules(join(folder, 'agent'))).rejects.toThrow('is a link');
  expect(await readdir(join(folder, 'other'))).toEqual([]);
  // The sandbox of a stopped command left the first one. The second one is of a person.
  await writeFile(join(folder, '.claude'), '', { mode: 0o444 });
  await writeFile(join(folder, 'opencode.json'), '');
  const original = join(folder, '.agents', 'skills', 'weekly-summary', 'SKILL.md');
  const state = await setup(undefined, undefined, {
    asks_first_in: folder,
    shared_skill_originals: [original],
  });
  try {
    expect(state.client.start).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: [
          '/never/run/codex',
          'app-server',
          '-c',
          `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`,
          '-c',
          `skills.config=[{path=${JSON.stringify(original)}, enabled=false}]`,
          ...profile_arguments(),
        ],
      }),
    );
    const file = join(folder, '.codex/rules/panels.rules');
    expect(await readFile(file, 'utf8')).not.toContain('"staff"');
    await write_allowed_command_rules(folder, { staff_command: true, panels_command: true });
    const rules = await readFile(file, 'utf8');
    expect(rules).toContain('prefix_rule(pattern=["panels","ticket","show"], decision="allow")\n');
    expect(rules).toContain('prefix_rule(pattern=["staff","ticket","show"], decision="allow")\n');
    expect(rules.match(/^prefix_rule/gm)).toHaveLength(2 * ALLOWED_STAFF_COMMANDS.length);
    await write_allowed_command_rules(folder, { staff_command: false, panels_command: false });
    expect(await readFile(file, 'utf8')).not.toContain('prefix_rule');
    const launch = codex_app_server_child_launch({
      codex_executable: '/never/run/codex',
      panels_server_url: 'https://home.example',
      environment: { PATH: '/service' },
      shell_commands: {
        panels_command: true,
        staff_command: true,
        non_login_path: '/release/bin:/profile:/service',
      },
    });
    expect(launch.argv).toEqual([
      '/never/run/codex',
      'app-server',
      '-c',
      'allow_login_shell=false',
    ]);
    expect(Object.fromEntries(launch.environment_overrides!).PATH).toBe(
      '/release/bin:/profile:/service',
    );
    expect(await readFile(file, 'utf8')).not.toContain('"staff"');
    expect(state.calls.find(([method]) => method === 'thread/start')![1]).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'asks_first',
    });
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    expect(state.calls.find(([method]) => method === 'turn/start')![1]).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: 'asks_first',
    });
    const ask = (params: object) =>
      state.handler.on_server_request('item/commandExecution/requestApproval', 1, {
        threadId: 'thread',
        turnId: 'native',
        itemId: 'item',
        ...params,
      } as never);
    await ask({ command: "/bin/bash -lc 'git push origin main'", reason: 'Publish the branch.' });
    await ask({ command: 'curl', networkApprovalContext: { host: 'example.com' } });
    const changes = [
      { path: '/elsewhere/a', kind: { type: 'add' } },
      { path: '/elsewhere/b', kind: { type: 'update', move_path: '/elsewhere/c' } },
    ];
    const item = { type: 'fileChange', id: 'files', changes, status: 'inProgress' };
    const step = { threadId: 'thread', turnId: 'native', item };
    await state.handler.on_notification('item/started', decode_notification('item/started', step)!);
    await state.handler.on_server_request('item/fileChange/requestApproval', 2, {
      ...{ threadId: 'thread', turnId: 'native', itemId: 'files' },
      ...{ reason: null, grantRoot: null },
    });
    const asks = state.report.mock.calls.flatMap(([, event]) =>
      event instanceof B.PermissionAskRaised ? [event.ask] : [],
    );
    expect(asks).toMatchObject([
      { title: 'Run a command', detail: 'git push origin main', reason: 'Publish the branch.' },
      { title: 'Use the internet', detail: 'example.com' },
      {
        title: 'Change files',
        detail: 'add /elsewhere/a\nupdate /elsewhere/b and move it to /elsewhere/c',
      },
    ]);
    await state.child.stop();
    const left = (await readdir(folder)).sort();
    expect(left).toEqual(['.codex', 'agent', 'opencode.json', 'other']);
  } finally {
    await state.child.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test('the question for a command shows what the agent wrote', () => {
  for (const [given, shown] of [
    [`/bin/bash -lc "echo \\"hi\\" '\\$HOME'"`, `echo "hi" '$HOME'`],
    [`bash -c 'it'"'"'s'`, `it's`],
    // More than one word after the shell is not one command, so a person reads all of it.
    [`bash -c 'echo a' b`, `bash -c 'echo a' b`],
    ['git status', 'git status'],
  ] as const)
    expect(plain_command(given), given).toBe(shown);
});

async function resume_switched_thread(
  run_resume: (
    id: string,
    on_resume: (params: unknown) => Promise<unknown>,
    stderr?: string,
    stop?: () => Promise<void>,
    session?: B.PrepareSession,
  ) => Promise<{ start: () => Promise<unknown>; child: { stop: () => Promise<unknown> } }>,
) {
  const { root, first, added, cursor, for_account, restart } = session_machine(
    'codex',
    codex_manifest,
  );
  const prepare = (account: string, previous?: string) =>
    for_account(account, previous)(cursor, session_format(cursor));
  const source = join(first, 'sessions/2026/12/01', `rollout-2026-12-01T10-00-00-${cursor}.jsonl`);
  mkdirSync(dirname(source), { recursive: true });
  const fact = { type: 'response_item', payload: { type: 'message', content: 'the key is fern' } };
  const meta = {
    type: 'session_meta',
    payload: { id: cursor, label: 'a\u2028b\u2029c', account_scoped: true },
  };
  const locked = {
    type: 'response_item',
    payload: { type: 'reasoning', encrypted_content: 'invented' },
  };
  const usage = { type: 'event_msg', payload: { type: 'token_count' } };
  const tool = {
    type: 'response_item',
    payload: { type: 'function_call_output', output: 'twelve' },
  };
  const original = lines(meta, fact, locked, usage);
  writeFileSync(source, original);
  expect(await prepare('codex')).toBeUndefined();
  const lookup = join(added, source.slice(first.length));
  const rejected = (await prepare('acc_work', 'codex'))!;
  expect(read(rejected.path)).toBe(lines(meta, fact));

  await expect(
    rejected.lookup!(async () => {
      expect(readlinkSync(lookup)).toBe(rejected.path);
      throw new Error('Rejected by agent');
    }),
  ).rejects.toThrow('Rejected by agent');
  expect(existsSync(lookup)).toBe(false);
  appendFileSync(rejected.path, lines({ value: 'failed attempt' }));
  expect(await prepare('codex')).toBeUndefined();

  // The same ID can point to an older copy. Refuse it and retry with the verified one.
  for (const stale of [true, false]) {
    const run = await run_resume(
      cursor,
      async (params) => {
        const path = readlinkSync(lookup);
        expect(params).toMatchObject({ threadId: cursor, path, excludeTurns: true });
        expect(read(path)).toBe(lines(meta, fact));
        return { thread: { id: cursor, ephemeral: false, path: stale ? source : path } };
      },
      undefined,
      undefined,
      for_account('acc_work', 'codex'),
    );
    if (stale) {
      await expect(run.start()).rejects.toBeInstanceOf(B.SessionContinuityFailed);
      expect(await prepare('codex')).toBeUndefined();
    } else {
      await run.start();
      await run.child.stop();
    }
    expect(existsSync(lookup)).toBe(false);
  }
  const switched = (await prepare('acc_work'))!;
  expect(read(switched.path)).toBe(lines(meta, fact));
  expect(switched.path.startsWith(join(root, 'agent-sessions'))).toBe(true);
  expect(
    restart()
      .usage_folders()
      .some(({ folder }) => switched.path.startsWith(folder + '/')),
  ).toBe(true);
  appendFileSync(switched.path, lines(tool, locked, usage));
  const resumed = (await prepare('acc_work'))!;
  expect(read(resumed.path)).toBe(lines(meta, fact, tool, locked, usage));
  const interrupted = (await prepare('codex', 'acc_work'))!;
  expect((await prepare('acc_work'))!.path).toBe(resumed.path);
  expect(existsSync(interrupted.path)).toBe(false);
  const back = (await prepare('codex', 'acc_work'))!;
  expect(read(back.path)).toBe(lines(meta, fact, tool, usage));

  // An interruption during lookup restores the displaced native file on restart.
  await back.lookup!(async () => {
    expect(readlinkSync(source)).toBe(back.path);
    expect((await prepare('acc_work'))!.path).toBe(switched.path);
    expect(read(source)).toBe(original);
  });
  const retry = (await prepare('codex', 'acc_work'))!;
  const inode = lstatSync(source).ino;
  await retry.lookup!(async () => {
    expect(readlinkSync(source)).toBe(retry.path);
  });
  expect(lstatSync(source).ino).toBe(inode);
  await retry.commit!();
  expect((await prepare('codex'))!.path).toBe(retry.path);
  expect(existsSync(resumed.path)).toBe(false);
  expect(read(source)).toBe(original);
  expect(readdirSync(dirname(lookup))).toEqual([]);

  // A compaction can repeat the provider's private fields alongside visible tool calls.
  const call = { type: 'function_call', arguments: '{"value":"fir"}', call_id: 'test' };
  const compact = (...items: unknown[]) => ({
    type: 'compacted',
    payload: { replacement_history: items },
  });
  appendFileSync(
    retry.path,
    lines(
      compact(locked.payload, { ...call, encrypted_function_args: 'private' }, tool.payload),
      compact({ type: 'compaction', encrypted_content: 'private' }),
    ),
  );
  const again = (await prepare('acc_work', 'codex'))!;
  expect(read(again.path)).toBe(lines(meta, fact, tool, usage, compact(call, tool.payload)));
  await again.commit!();
  // Recovery must leave another writer's replacement alone.
  const final = (await prepare('codex', 'acc_work'))!;
  await expect(
    final.lookup!(async () => {
      rmSync(source);
      writeFileSync(source, 'another session');
    }),
  ).rejects.toThrow();
  expect(read(source)).toBe('another session');
  expect(read(source + '.regular-staff-original')).toBe(original);
}

async function thread_starts_with_its_effort(cursor: string | null, method: string) {
  for (const reasoning_effort of ['low', null]) {
    const use_default = !cursor && reasoning_effort === null;
    const state = await setup(undefined, undefined, {
      model: use_default ? '' : 'test-model',
      reasoning_effort,
      vendor_session_cursor: cursor,
      previous_account_id: cursor ? 'first' : undefined,
    });
    const [, params] = state.calls.find(([called]) => called === method)!;
    if (use_default) {
      expect(params).not.toHaveProperty('model');
      expect(state.child.default_model_ids).toEqual(['server-choice']);
    } else expect(params).toHaveProperty('model', 'test-model');
    expect(params).toMatchObject({
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'danger-full-access',
      ...(cursor === null ? {} : { threadId: cursor, excludeTurns: true }),
    });
    if (cursor === null) expect(params).not.toHaveProperty('excludeTurns');
    expect(params).not.toHaveProperty('path');
    expect(params).not.toHaveProperty('history');
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    if (use_default)
      expect(state.calls.find(([called]) => called === 'turn/start')?.[1]).toHaveProperty(
        'model',
        'server-choice',
      );
    expect(state.calls.find(([called]) => called === 'turn/start')?.[1]).toMatchObject({
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
    expect((params as { config: Record<string, unknown> }).config.model_reasoning_effort).toBe(
      reasoning_effort ?? undefined,
    );
    // A transfer can start and then be refused. A fresh handover that also fails must stop.
    if (reasoning_effort === 'low') {
      for (const id of ['native', 'later']) {
        if (id === 'later') {
          const later = state.prompt();
          await Promise.resolve();
          state.reply(2, { turn: { id, status: 'inProgress' } });
          await later;
        }
        await state.handler.on_notification('turn/completed', {
          threadId: 'thread',
          turn: {
            id,
            status: 'failed',
            error: {
              message: 'invalid_encrypted_content',
              codexErrorInfo: null,
              additionalDetails: null,
            },
          },
        });
      }
      expect(
        state.report.mock.calls.flatMap(([, event]) =>
          event instanceof B.TurnEnded ? [event.account_history_refused] : [],
        ),
      ).toEqual([cursor ? true : undefined, undefined]);
    }
    await state.child.stop();
  }
  if (cursor === null) return;

  // Cover blank/missing/mismatched thread IDs, ignored and rejected excludeTurns, and startup overflow.
  const start_config = new ResolvedConversationStart({
    conversation_id: 'conversation',
    backend_key: parse_backend_instance_id('codex'),
    model: 'test-model',
    reasoning_effort: 'low',
    workspace_folder: '/tmp',
    access: ConversationAccess.full,
    role_materials: null,
  });
  const run_resume = async (
    vendor_session_cursor: string | null,
    on_resume: (params: unknown) => Promise<unknown>,
    stderr = 'SENSITIVE_STDERR_MARKER excludeTurns',
    stop = async () => {},
    prepare_session?: B.PrepareSession,
  ) => {
    const calls: [string, unknown][] = [];
    const report = vi.fn(async () => {});
    const client: CodexClient = {
      is_alive: true,
      end_reason: null,
      async start() {},
      stop,
      async request(req_method, params) {
        calls.push([req_method, params]);
        if (req_method === 'thread/resume') return on_resume(params);
        if (req_method === 'skills/list') return { data: [] };
        if (req_method === 'plugin/installed') return { marketplaces: [] };
        if (req_method === 'app/installed') return { apps: [] };
        return {};
      },
      async begin_request() {
        throw new Error('no turn expected');
      },
      async finish_request() {
        throw new Error('no turn expected');
      },
      async notify() {},
      respond: vi.fn(async () => {}),
      async respond_with_error() {},
      standard_error_tail: () => stderr,
      standard_error_bytes_so_far: () => 0,
      standard_error_since: () => stderr,
      async settle_standard_error() {},
    };
    const child = new CodexAppServerBackendChild({
      child_processes: new ChildProcesses(),
      launch: { argv: ['/never/run/codex', 'app-server'] },
      resolved_start: start_config,
      prepare_session,
      event_sink: { report },
      message_files: {} as ConversationMessageFiles,
      client_factory: () => client,
    });
    return {
      child,
      calls,
      report,
      start: () => child.start(start_config, { vendor_session_cursor }),
    };
  };

  await resume_switched_thread(run_resume);
  // Blank saved ID fails before sending any thread request.
  {
    const r = await run_resume('   ', async () => ({}));
    await expect(r.start()).rejects.toBeInstanceOf(B.SessionLoadFailed);
    expect(r.calls.filter(([m]) => m.startsWith('thread/'))).toEqual([]);
    expect(r.report).not.toHaveBeenCalled();
  }
  // Missing, blank, and mismatched reply IDs fail without creating a thread or rebinding cursor.
  for (const bad of [
    { thread: { ephemeral: false } },
    { thread: { id: '  ', ephemeral: false } },
    { thread: { id: 'other-thread', ephemeral: false } },
  ]) {
    const r = await run_resume('saved-thread', async () => bad);
    await expect(r.start()).rejects.toBeInstanceOf(B.SessionLoadFailed);
    expect(r.calls.filter(([m]) => m.startsWith('thread/'))).toHaveLength(1);
    expect(r.report).not.toHaveBeenCalled();
  }
  // Version that ignores excludeTurns and returns turns still succeeds within limit, with no second resume.
  {
    const r = await run_resume('saved-thread', async () => ({
      thread: { id: 'saved-thread', ephemeral: false, turns: [{ id: 'old-turn' }] },
    }));
    await r.start();
    expect(r.calls.filter(([m]) => m === 'thread/resume')).toHaveLength(1);
    await r.child.stop();
  }
  // Startup overflow routes to BackendSpawnFailed with fixed safe reason and zero stderr leakage.
  {
    const r = await run_resume(
      'saved-thread',
      async () => {
        throw new CodexOutputLineLimitExceeded({ request_may_have_been_written: true });
      },
      undefined,
      async () => {
        throw new Error('Worker cleanup remains unproven');
      },
    );
    const err = await r.start().catch((e) => e);
    expect(err).toBeInstanceOf(B.BackendSpawnFailed);
    expect(err.message).toBe(OUTPUT_LINE_LIMIT_REASON);
    expect(err.message).not.toContain('SENSITIVE_STDERR_MARKER');
    expect(r.calls.filter(([m]) => m.startsWith('thread/'))).toHaveLength(1);
  }
  // A structured rejection of excludeTurns fails before the send with the fixed reason and no fallback.
  for (const [code, message] of [
    [-32602, 'unknown field `excludeTurns`'],
    [-32600, 'Invalid request: unknown field `excludeTurns`, expected `threadId`'],
  ] as const) {
    const r = await run_resume('saved-thread', async () => {
      throw new CodexRequestRejected('thread/resume', code, message);
    });
    const err = await r.start().catch((e) => e);
    expect(err).toBeInstanceOf(B.BackendSpawnFailed);
    expect(err.message).toBe(RESUME_OPTION_UNSUPPORTED_REASON);
    expect(r.calls.filter(([m]) => m.startsWith('thread/'))).toHaveLength(1);
  }
  // Neither stderr nor an error about another field names excludeTurns as unsupported.
  for (const [code, message] of [
    [-32000, 'thread not found'],
    [-32600, 'Invalid request: unknown field `other`, expected one of `threadId`, `excludeTurns`'],
  ] as const) {
    const r = await run_resume('saved-thread', async () => {
      throw new CodexRequestRejected('thread/resume', code, message);
    });
    const err = await r.start().catch((e) => e);
    expect(err).toBeInstanceOf(B.SessionLoadFailed);
    expect(err.message).not.toBe(RESUME_OPTION_UNSUPPORTED_REASON);
  }
}
/** Also if the person changed one of them since the last look. */
async function starts_without_the_old_copies(): Promise<void> {
  const old_copies_off = [
    { name: 'linear', kind: 'local' as const },
    { name: 'my tasks/v1.2', kind: 'remote' as const },
  ];
  const sent = async (refused_config: (servers: Record<string, { url?: string }>) => any) => {
    const state = await setup(undefined, undefined, { old_copies_off, refused_config });
    await state.child.stop();
    const starts = state.calls.filter(([method]) => method === 'thread/start');
    return (starts.at(-1)![1] as { config: { mcp_servers?: object } }).config.mcp_servers;
  };
  const refusal = (name: string) => `invalid transport\nin \`mcp_servers.${name}\``;
  const off = { enabled: false, url: expect.any(String) };
  // Codex refuses the other kind. Now each one is an address in the file.
  expect(
    await sent(({ linear }) => (linear && !linear.url ? refusal('linear') : undefined)),
  ).toEqual({ linear: off, 'my tasks/v1.2': off });
  // With no way at all, the run starts and keeps the old copy.
  const never = (servers: object) =>
    'my tasks/v1.2' in servers ? refusal('"my tasks/v1.2"') : undefined;
  expect(await sent(never)).toBeUndefined();
}
// Codex pins a thread's starting effort, so an effort not set at thread start reaches the model
// only as a later "Juice" note.
test('Codex starts with the chosen effort and without the old copies, and resumes the verified thread across accounts', async () => {
  for (const [name, cursor, method] of [
    ['a new thread', null, 'thread/start'],
    ['a resumed thread', 'thread', 'thread/resume'],
  ] as const)
    await thread_starts_with_its_effort(cursor, method).catch((cause: unknown) => {
      throw new Error(`${name} failed`, { cause });
    });
  await starts_without_the_old_copies();
});

// Codex keeps the thread's pinned effort for every later turn, so an effort change needs a fresh
// child.
test('an effort change needs a fresh Codex child, and a model change does not', () => {
  const plan = (target: { model: string; reasoning_effort: string | null }) =>
    codex_selection_transition({
      current: { model: 'terra', reasoning_effort: 'medium' },
      target,
      session_capabilities: codex_driver.capabilities,
    }).type;
  expect(plan({ model: 'terra', reasoning_effort: 'high' })).toBe('restart_session');
  expect(plan({ model: 'terra', reasoning_effort: null })).toBe('restart_session');
  expect(plan({ model: 'sample-live', reasoning_effort: 'medium' })).toBe('apply_on_next_turn');
});

test('missing prompt input refuses before any native start and leaves no active turn', async () => {
  const state = await setup({
    path_of() {
      throw new MessageFileMissing('missing');
    },
  } as unknown as ConversationMessageFiles);
  try {
    const content = [new MessageImage({ stored_file_id: 'missing', media_type: 'image/png' })];
    const begin = vi.spyOn(state.client, 'begin_request');
    await expect(
      state.child.write_prompt(state.token, content, {
        sender_label: 'Owner',
        sender_content: content,
        mode: PromptDeliveryMode.queue,
        selection_change: null,
      }),
    ).rejects.toBeInstanceOf(B.PromptWriteRefused);
    expect(begin).not.toHaveBeenCalled();
    await expect(
      state.child.steer(state.token, text_message_content('more'), { sender_label: 'Owner' }),
    ).resolves.toMatchObject({ refusal_reason: 'no_running_turn_to_steer_into' });
    expect(state.report.mock.calls.some(([, event]) => event instanceof B.TurnEnded)).toBe(false);
  } finally {
    await state.child.stop();
  }
});

test('invalid native command input refuses before a native command starts', async () => {
  const state = await setup();
  try {
    const content = [
      ...text_message_content('/review'),
      new MessageImage({ stored_file_id: 'attachment', media_type: 'image/png' }),
    ];
    const begin = vi.spyOn(state.client, 'begin_request');
    await expect(
      state.child.write_prompt(state.token, content, {
        sender_label: 'Owner',
        sender_content: content,
        mode: PromptDeliveryMode.queue,
        selection_change: null,
      }),
    ).rejects.toBeInstanceOf(B.PromptWriteRefused);
    expect(begin).not.toHaveBeenCalled();
    await expect(
      state.child.steer(state.token, text_message_content('more'), { sender_label: 'Owner' }),
    ).resolves.toMatchObject({ refusal_reason: 'no_running_turn_to_steer_into' });
  } finally {
    await state.child.stop();
  }
});

test('an invalid or failed permission answer retains the ask for another answer', async () => {
  const state = await setup();
  try {
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    vi.spyOn(state.client, 'request').mockRejectedValueOnce(
      new CodexRequestRejected('turn/steer', -32000, 'rejected', {
        codexErrorInfo: { activeTurnNotSteerable: new JsonNumber('1') },
      }),
    );
    await expect(
      state.child.steer(state.token, text_message_content('more'), { sender_label: 'Owner' }),
    ).resolves.toMatchObject({ refusal_reason: 'backend_rejected_steer' });
    await state.handler.on_server_request('item/commandExecution/requestApproval', 7, {
      threadId: 'thread',
      turnId: 'native',
      itemId: 'tool',
      command: 'echo safe',
      cwd: '/tmp',
      reason: null,
    });
    const ask = state.report.mock.calls.find(
      ([, event]) => event instanceof B.PermissionAskRaised,
    )![1] as B.PermissionAskRaised;
    await expect(
      state.child.answer_permission_ask(ask.ask.ask_id, 'invented'),
    ).rejects.toBeInstanceOf(B.PermissionAnswerWriteFailed);
    vi.mocked(state.client.respond).mockRejectedValueOnce(
      new CodexWireFailed('synthetic failed answer'),
    );
    await expect(
      state.child.answer_permission_ask(ask.ask.ask_id, 'accept'),
    ).rejects.toBeInstanceOf(B.PermissionAnswerWriteFailed);
    await expect(state.child.answer_permission_ask(ask.ask.ask_id, 'decline')).resolves.toBe(
      'applied',
    );
    expect(state.client.respond).toHaveBeenLastCalledWith(7, { decision: 'decline' });
  } finally {
    await state.child.stop();
  }
});

test('child death before admission leaves ending and login diagnosis to the failed request', async () => {
  const state = await setup();
  try {
    const writing = state.prompt();
    await Promise.resolve();
    const login = vi.spyOn(state.client, 'standard_error_since');
    await state.handler.on_child_ended();
    expect(state.report.mock.calls.some(([, event]) => event instanceof B.TurnEnded)).toBe(false);
    expect(login).not.toHaveBeenCalled();
    state.reply(1, { turn: {} });
    await expect(writing).rejects.toBeInstanceOf(B.PromptWriteFailed);
  } finally {
    await state.child.stop();
  }
});

// Risk: the child exits while turn/start is pending, the wire rejects the request, and the failed
// start is reported as a turn ending or leaves a turn behind for the next prompt.
test('child death while turn/start is pending fails the write through the broken wire', async () => {
  const state = await setup();
  try {
    const writing = state.prompt();
    await Promise.resolve();
    await state.handler.on_child_ended();
    state.pending
      .get(1)!
      .reject(
        new CodexWireFailed('the codex process ended', { request_may_have_been_written: true }),
      );
    await expect(writing).rejects.toBeInstanceOf(B.PromptWriteFailed);
    expect(state.report.mock.calls.some(([, event]) => event instanceof B.TurnEnded)).toBe(false);
    expect((state.child as unknown as { turn: unknown }).turn).toBeNull();

    // Unsent queued write on overflow throws PromptWriteRefused; uncertain write throws PromptWriteFailed.
    vi.spyOn(state.client, 'begin_request').mockRejectedValueOnce(
      new CodexOutputLineLimitExceeded({ request_may_have_been_written: false }),
    );
    await expect(state.prompt()).rejects.toMatchObject({
      constructor: B.PromptWriteRefused,
      message: OUTPUT_LINE_LIMIT_REASON,
    });
    expect((state.child as unknown as { turn: unknown }).turn).toBeNull();

    vi.spyOn(state.client, 'begin_request').mockRejectedValueOnce(
      new CodexOutputLineLimitExceeded({ request_may_have_been_written: true }),
    );
    await expect(state.prompt()).rejects.toMatchObject({
      constructor: B.PromptWriteFailed,
      message: OUTPUT_LINE_LIMIT_REASON,
    });
    expect((state.child as unknown as { turn: unknown }).turn).toBeNull();

    // Mid-turn overflow reports the fixed reason with no stderr tail and no login-error override.
    const active = state.prompt();
    await Promise.resolve();
    state.reply(2, { turn: { id: 'mid-turn', status: 'inProgress' } });
    await active;
    Object.assign(state.client, {
      is_alive: false,
      end_reason: OUTPUT_LINE_LIMIT_REASON,
      ended_by_output_line_limit: true,
      standard_error_tail: () => 'codex_login::auth: invalid_grant SENSITIVE_MIDTURN',
      standard_error_since: () => 'codex_login::auth: invalid_grant SENSITIVE_MIDTURN',
    });
    await state.handler.on_child_ended();
    const ended = state.report.mock.calls.find(
      ([, event]) => event instanceof B.TurnEnded,
    )![1] as B.TurnEnded;
    expect(ended.error_summary).toBe(OUTPUT_LINE_LIMIT_REASON);
    expect(ended.standard_error_tail).toBeNull();
    expect(ended.child_disposition).toBe('broken');
  } finally {
    await state.child.stop();
  }
});

// Risk: a child that died while idle blocks the conversation until the idle janitor runs.
test('a prompt to a child that ended while idle asks for a new child', async () => {
  const state = await setup();
  try {
    Object.assign(state.client, { is_alive: false, end_reason: 'synthetic exit' });
    await state.handler.on_child_ended();
    const begin = vi.spyOn(state.client, 'begin_request');
    const refusal = await state.prompt().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(B.NeedsRebind);
    expect(refusal).toMatchObject({
      failed_child_recovery: true,
      message: expect.stringContaining('synthetic exit'),
    });
    Object.assign(state.client, {
      end_reason: OUTPUT_LINE_LIMIT_REASON,
      ended_by_output_line_limit: true,
    });
    await expect(state.prompt()).rejects.toMatchObject({
      constructor: B.NeedsRebind,
      message: OUTPUT_LINE_LIMIT_REASON,
    });
    expect(begin).not.toHaveBeenCalled();
  } finally {
    await state.child.stop();
  }

  // Scripted app-server child process proof: unexcluded resume overflows 50 MiB, while adapter
  // resume with excludeTurns: true returns the identical thread ID and preserves both markers.
  {
    const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { OneShotChildren } = await import('../../../lifecycle/owned_processes.ts');
    const { uncontained_worker_supervision } =
      await import('../../testing/uncontained_supervision.ts');
    const { CodexAppServerClient } = await import('./client.ts');
    const folder = mkdtempSync(join(tmpdir(), 'codex-large-resume-'));
    const child_processes = new ChildProcesses();
    const supervision = uncontained_worker_supervision(new OneShotChildren(child_processes));
    const script = fileURLToPath(new URL('../testing/scripted_app_server.ts', import.meta.url));
    const wrapper = join(folder, 'scripted-codex');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
    );
    chmodSync(wrapper, 0o755);
    const env: readonly (readonly [string, string])[] = [
      ['UNIT17_TRACE', join(folder, 'trace.jsonl')],
      ['UNIT17_CORE_PROOF', '1'],
      ['UNIT17_LARGE_HISTORY', '1'],
      ['REGULAR_STAFF_WORKER_PROCESS_ROOT', join(folder, 'supervision')],
    ];
    const start_config = new ResolvedConversationStart({
      conversation_id: 'scripted-large-history',
      backend_key: parse_backend_instance_id('codex'),
      model: 'synthetic-model',
      reasoning_effort: 'low',
      workspace_folder: folder,
      access: ConversationAccess.full,
      role_materials: null,
    });
    const run_turn = async (cursor: string, turn_number: number, text: string) => {
      let thread_id = cursor;
      let completed = '';
      const ended = new Deferred<void>();
      const child = new CodexAppServerBackendChild({
        child_processes,
        worker_supervision: supervision,
        launch: { argv: [wrapper, 'app-server'], environment_overrides: env },
        resolved_start: start_config,
        event_sink: {
          async report(_turn, event) {
            if (event instanceof B.VendorSessionCursorRebound)
              thread_id = event.vendor_session_cursor;
            if (event instanceof B.AgentMessageCompleted)
              completed = event.content
                .map((piece) => ('text' in piece ? piece.text : ''))
                .join('');
            if (event instanceof B.TurnEnded) ended.resolve();
          },
        },
        message_files: {} as ConversationMessageFiles,
      });
      try {
        await child.start(start_config, { vendor_session_cursor: cursor });
        await child.write_prompt(
          { conversation_id: start_config.conversation_id, turn_number },
          text_message_content(text),
          {
            sender_label: 'User',
            sender_content: text_message_content(text),
            mode: PromptDeliveryMode.queue,
            selection_change: null,
          },
        );
        await ended.promise;
        return { thread_id, completed };
      } finally {
        await child.stop();
      }
    };
    try {
      // The saved thread of a process that already ended, with one earlier turn.
      const saved_thread = 'unit17-thread';
      writeFileSync(
        join(folder, 'trace.jsonl.state.json'),
        JSON.stringify({ nextTurn: 1, resumes: 0, memory: '', history: ['EARLY_MARKER_SCRIPTED'] }),
      );

      // Without excludeTurns, the scripted reply exceeds 50 MiB and fails promptly on overflow.
      const raw = new CodexAppServerClient({
        child_processes,
        worker_supervision: supervision,
        description: 'scripted-overflow',
        handler: {
          async on_notification() {},
          async on_server_request() {},
          async on_child_ended() {},
        },
      });
      try {
        await raw.start({
          argv: [wrapper, 'app-server'],
          environment: Object.fromEntries(env),
          working_directory: folder,
          conversation_id: 'scripted-large-history-overflow',
        });
        await raw.request('initialize', {
          clientInfo: { name: 'panels', title: 'Regular Staff', version: '2.0.0' },
          capabilities: { experimentalApi: true },
        });
        await raw.notify('initialized');
        await expect(
          raw.request('thread/resume', { threadId: saved_thread, cwd: folder }),
        ).rejects.toMatchObject({
          constructor: CodexOutputLineLimitExceeded,
          message: OUTPUT_LINE_LIMIT_REASON,
        });
      } finally {
        await raw.stop();
      }

      // With excludeTurns: true via adapter, resume keeps the identical ID and both markers.
      const second = await run_turn(saved_thread, 2, 'FOLLOWUP_MARKER_SCRIPTED');
      expect(second.thread_id).toBe(saved_thread);
      expect(second.completed).toContain('EARLY_MARKER_SCRIPTED');
      expect(second.completed).toContain('FOLLOWUP_MARKER_SCRIPTED');
    } finally {
      await supervision.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

test('close fences a blocked catalog publication before it adopts a new snapshot', async () => {
  vi.useFakeTimers();
  const state = await setup();
  const entered = new Deferred<void>();
  const release = new Deferred<void>();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const internal = state.child as unknown as { catalog: unknown; published_catalog: unknown };
    const before = [internal.catalog, internal.published_catalog];
    const request = state.client.request.bind(state.client);
    vi.spyOn(state.client, 'request').mockImplementation(async (method, params, options) =>
      method === 'skills/list'
        ? {
            data: [
              {
                skills: [
                  {
                    name: 'late',
                    path: '/tmp/late',
                    enabled: true,
                    description: 'Late',
                    shortDescription: null,
                    interface: null,
                  },
                ],
              },
            ],
          }
        : request(method, params, options),
    );
    state.report.mockImplementation(async (_turn, event) => {
      if (event instanceof B.ComposerCatalogReported) {
        entered.resolve();
        await release.promise;
      }
    });
    await state.handler.on_notification('skills/changed', {});
    await vi.advanceTimersByTimeAsync(50);
    await entered.promise;
    const stop = vi.spyOn(state.client, 'stop');
    await state.child.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    const publications = state.report.mock.calls.length;
    release.resolve();
    await vi.advanceTimersByTimeAsync(300_000);
    expect([internal.catalog, internal.published_catalog]).toEqual(before);
    expect(state.report.mock.calls).toHaveLength(publications);
  } finally {
    release.resolve();
    await state.child.stop();
    vi.useRealTimers();
  }
});

test('shutdown reaches child cleanup when a parked ask withdrawal stalls', async () => {
  const state = await setup();
  try {
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    await state.handler.on_server_request('item/commandExecution/requestApproval', 7, {
      threadId: 'thread',
      turnId: 'native',
      itemId: 'tool',
      command: 'echo safe',
      cwd: '/tmp',
      reason: null,
    });
    vi.mocked(state.client.respond).mockImplementationOnce(() => new Promise<void>(() => {}));
    const stop = vi.spyOn(state.client, 'stop');
    vi.useFakeTimers();
    const stopping = state.child.stop();
    await vi.advanceTimersByTimeAsync(ASK_WITHDRAWAL_TIMEOUT_SECONDS * 1000);
    await stopping;
    expect(state.client.respond).toHaveBeenCalledWith(7, { decision: 'decline' });
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

// The client owns native cleanup, so detach must preserve the core's absolute budget.
test('detach forwards the existing stop deadline to its client', async () => {
  const state = await setup();
  const stop = vi.spyOn(state.client, 'stop');
  const options = { deadline: performance.now() / 1000 + 1 };
  try {
    await state.child.detach(options);
    expect(stop).toHaveBeenCalledWith(options);
  } finally {
    await state.child.stop();
  }
});

test('records Codex last input separately from cumulative usage', async () => {
  const state = await setup();
  try {
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    await state.handler.on_notification('thread/tokenUsage/updated', {
      threadId: 'thread',
      turnId: 'native',
      tokenUsage: {
        total: { inputTokens: 90000, outputTokens: 10, cachedInputTokens: 3 },
        last: { inputTokens: 12000, outputTokens: 4, cachedInputTokens: 2 },
      },
    });
    expect(
      state.report.mock.calls.find(([, event]) => event instanceof B.TokenUsageReported)?.[1],
    ).toMatchObject({ input_tokens: 90000, context_input_tokens: 12000 });
  } finally {
    await state.child.stop();
  }
});

test('Codex receives a readable managed file reference in its structured answer and retries missing files', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ConversationMessageFiles } =
    await import('../../../conversation/record/message_files.ts');
  const { MessageFile } = await import('../../../conversation/message_content.ts');
  const { UserInputAnswer } = await import('../../../conversation/events.ts');
  const root = mkdtempSync(join(tmpdir(), 'codex-answer-'));
  const files = new ConversationMessageFiles(join(root, 'record.sqlite'));
  const state = await setup(files);
  try {
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'native', status: 'inProgress' } });
    await writing;
    await state.handler.on_server_request('item/tool/requestUserInput', 7, {
      threadId: 'thread',
      turnId: 'native',
      itemId: 'question',
      questions: [
        {
          id: 'proof',
          header: 'Proof',
          question: 'What proof?',
          isOther: true,
          isSecret: false,
          options: [],
        },
      ],
    });
    const request = state.report.mock.calls.find(
      ([, event]) => event instanceof B.UserInputRequested,
    )![1] as B.UserInputRequested;
    await expect(
      state.child.answer_user_input(request.request.request_id, [
        new UserInputAnswer({
          question_id: 'proof',
          answers: [],
          attachments: [
            new MessageFile({
              stored_file_id: 'missing',
              file_name: 'missing.txt',
              media_type: 'text/plain',
              byte_count: 1,
            }),
          ],
        }),
      ]),
    ).rejects.toBeInstanceOf(B.UserInputAnswerWriteFailed);
    expect(state.client.respond).not.toHaveBeenCalled();
    const bytes = Buffer.from('native Codex answer proof');
    const kept = await files.keep('conversation', bytes, { media_type: 'text/plain' });
    await state.child.answer_user_input(request.request.request_id, [
      new UserInputAnswer({
        question_id: 'proof',
        answers: [],
        attachments: [
          new MessageFile({
            stored_file_id: kept.stored_file_id,
            file_name: 'proof.txt',
            media_type: 'text/plain',
            byte_count: bytes.length,
          }),
        ],
      }),
    ]);
    const native = vi.mocked(state.client.respond).mock.calls.at(-1)![1] as {
      answers: { proof: { answers: string[] } };
    };
    const reference = native.answers.proof.answers[0].match(/is available at (.+)\.$/)![1];
    expect(readFileSync(reference)).toEqual(bytes);
  } finally {
    await state.child.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

// Risk: a spend limit reads as an allowance that comes back, or Codex's local time reads as UTC.
function check_account_limits(): void {
  const now = new Date(2026, 10, 22, 11, 0);
  const read = (message: string, codexErrorInfo = 'usageLimitExceeded') =>
    codex_account_limit({ message, codexErrorInfo, additionalDetails: null }, now);
  const every = (resets_at: Date | null) => ({
    resets_at: resets_at?.toISOString() ?? null,
    this_model_only: false,
  });
  const reached = 'You’ve hit your usage limit. Visit https://example.test/usage to buy more or';
  expect(read(`${reached} try again at Nov 29th, 2026 5:00 PM.`)).toEqual(
    every(new Date(2026, 10, 29, 17, 0)),
  );
  expect(read(`${reached} try again at 12:10 PM.`)).toEqual(every(new Date(2026, 10, 22, 12, 10)));
  expect(read("You've hit your usage limit. Try again at Dec 1st, 2026 12:05 AM.")).toEqual(
    every(new Date(2026, 11, 1, 0, 5)),
  );
  expect(read(`Error running remote compact task: ${reached} try again later.`)).toEqual(
    every(null),
  );
  expect(
    read(
      'You’ve hit your usage limit for Sample-1.5. Switch to another model now, or try again at 2:26 PM.',
    ),
  ).toEqual({ ...every(new Date(2026, 10, 22, 14, 26)), this_model_only: true });
  expect(read('Your workspace is out of credits. Add credits to continue.')).toBeNull();
  expect(read(`${reached} try again later.`, 'rateLimitExceeded')).toBeNull();

  // The last words of Codex 0.177.1 and Pi 1.11.0, from a trial with a stand-in for OpenAI.
  const said =
    'The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.';
  const summary = error_summary({
    message: `stream disconnected before completion: ${said}`,
    codexErrorInfo: 'other',
    additionalDetails: null,
  });
  expect(summary).toMatch(/^ChatGPT's usage limit is reached\. See Settings > Usage in ChatGPT /);
  for (const words of [
    `subscription_sharing_usage_limit_exceeded: ${said}\nCheck your ChatGPT usage: https://chatgpt.com/settings/usage`,
    `OpenAI API error (429): {"message":"${said}","type":"rate_limit_error"}`,
  ])
    expect(name_chatgpt_limit(words)).toBe(summary);
  expect(name_chatgpt_limit('429 Too Many Requests')).toBe('429 Too Many Requests');
}

// Risk: a root turn ends before its direct agent, so the completion never reaches Regular Staff.
test('tracks direct sub-agent work beyond the root turn and deduplicates terminal notices', async () => {
  check_account_limits();
  const admit = vi.fn(async () => null);
  const state = await setup(undefined, admit);
  try {
    const writing = state.prompt();
    await Promise.resolve();
    await state.handler.on_notification('turn/started', {
      threadId: 'thread',
      turn: { id: 'root-turn', status: 'inProgress', error: null },
    });
    state.reply(1, { turn: { id: 'root-turn', status: 'inProgress' } });
    await writing;
    await state.handler.on_notification('item/completed', {
      threadId: 'thread',
      turnId: 'root-turn',
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        senderThreadId: 'thread',
        receiverThreadIds: ['child'],
        prompt: 'Inspect the result',
        agentsStates: { child: { status: 'running' } },
      },
    });
    await state.handler.on_notification('turn/completed', {
      threadId: 'thread',
      turn: { id: 'root-turn', status: 'completed', error: null },
    });
    expect(admit).not.toHaveBeenCalled();
    const completed = {
      threadId: 'child',
      turn: { id: 'child-turn', status: 'completed', error: null },
    };
    await state.handler.on_notification('turn/completed', {
      ...completed,
      threadId: 'unrelated',
    });
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskEnded),
    ).toHaveLength(0);
    await state.handler.on_notification('turn/completed', completed);
    await state.handler.on_notification('turn/completed', completed);
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskStarted),
    ).toEqual([
      [
        null,
        new B.BackgroundTaskStarted({
          task_id: 'agent:child',
          task_description: 'Inspect the result',
        }),
      ],
    ]);
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskEnded),
    ).toEqual([
      [null, new B.BackgroundTaskEnded({ task_id: 'agent:child', task_status: 'completed' })],
    ]);
    await state.handler.on_notification('item/completed', {
      threadId: 'thread',
      turnId: 'later-root-turn',
      item: {
        type: 'collabAgentToolCall',
        id: 'resume',
        tool: 'resumeAgent',
        senderThreadId: 'thread',
        receiverThreadIds: ['resumed-child'],
        prompt: null,
        agentsStates: { 'resumed-child': { status: 'running' } },
      },
    });
    await state.handler.on_notification('turn/completed', {
      threadId: 'resumed-child',
      turn: { id: 'resumed-turn', status: 'failed', error: null },
    });
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskEnded).at(-1),
    ).toEqual([
      null,
      new B.BackgroundTaskEnded({ task_id: 'agent:resumed-child', task_status: 'failed' }),
    ]);
    // Codex's own answer for a model that it cannot use, as version 0.177.1 sends it.
    const refused = state.prompt();
    await Promise.resolve();
    state.reply(2, { turn: { id: 'refused-turn', status: 'inProgress' } });
    await refused;
    await state.handler.on_notification('turn/completed', {
      threadId: 'thread',
      turn: {
        id: 'refused-turn',
        status: 'failed',
        error: { message: 'No.', codexErrorInfo: 'modelNotFound', additionalDetails: null },
      },
    });
    expect(
      state.report.mock.calls.flatMap(([, event]) =>
        event instanceof B.TurnEnded ? [event.model_not_found] : [],
      ),
    ).toEqual([false, true]);
    const limited = state.prompt();
    await Promise.resolve();
    state.reply(3, { turn: { id: 'limited-turn', status: 'inProgress' } });
    await limited;
    await state.handler.on_notification('turn/completed', {
      threadId: 'thread',
      turn: {
        id: 'limited-turn',
        status: 'failed',
        error: {
          message: 'You’ve hit your usage limit. Try again later.',
          codexErrorInfo: 'usageLimitExceeded',
          additionalDetails: null,
        },
      },
    });
    expect(state.report.mock.calls.at(-1)![1]).toMatchObject({
      model_not_found: false,
      account_limit: { resets_at: null, this_model_only: false },
    });
  } finally {
    await state.child.stop();
  }
});

// Risk: code-mode sub-agents emit no root collaboration item, only native child events.
test('tracks code-mode activity without a collaboration tool item', async () => {
  const state = await setup();
  try {
    await state.handler.on_notification('thread/started', {
      thread: { id: 'metadata-child', parentThreadId: 'thread' },
    });
    await state.handler.on_notification('thread/started', {
      thread: { id: 'nested', parentThreadId: 'child' },
    });
    for (const method of ['item/started'])
      await state.handler.on_notification(method, {
        threadId: 'thread',
        turnId: 'root-turn',
        item: {
          type: 'subAgentActivity',
          id: 'spawn',
          kind: 'started',
          agentThreadId: 'child',
        },
      });
    for (const id of ['child', 'nested', 'metadata-child']) {
      await state.handler.on_notification('turn/started', {
        threadId: id,
        turn: { id: `${id}-turn`, status: 'inProgress', error: null },
      });
      await state.handler.on_notification('turn/completed', {
        threadId: id,
        turn: { id: `${id}-turn`, status: 'completed', error: null },
      });
    }
    await state.handler.on_notification('item/completed', {
      threadId: 'thread',
      turnId: 'root-turn',
      item: {
        type: 'subAgentActivity',
        id: 'spawn',
        kind: 'started',
        agentThreadId: 'child',
      },
    });
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskStarted),
    ).toEqual([
      [
        null,
        new B.BackgroundTaskStarted({
          task_id: 'agent:child',
          task_description: 'Codex sub-agent',
        }),
      ],
      [
        null,
        new B.BackgroundTaskStarted({
          task_id: 'agent:metadata-child',
          task_description: 'Codex sub-agent',
        }),
      ],
    ]);
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskEnded),
    ).toEqual([
      [null, new B.BackgroundTaskEnded({ task_id: 'agent:child', task_status: 'completed' })],
      [
        null,
        new B.BackgroundTaskEnded({ task_id: 'agent:metadata-child', task_status: 'completed' }),
      ],
    ]);
  } finally {
    await state.child.stop();
  }
});

// Risk: native turns have no prompted token and their output is silently lost.
test('admits a native root turn and records its output and ending under its core token', async () => {
  const token = { conversation_id: 'conversation', turn_number: 2 };
  const admit = vi.fn(async () => token);
  // Initialization can overlap Git. No thread or catalog request may cross the admission gate.
  const gate = vi.fn(async (methods: string[]) => {
    expect(methods).toEqual(['initialize']);
  });
  const notice = { text: 'Fresh checkout', delivered: vi.fn() };
  const state = await setup(undefined, admit, { before_thread: gate, notice });
  expect(gate).toHaveBeenCalledOnce();
  expect(state.calls.find(([method]) => method === 'thread/start')?.[1]).toMatchObject({
    developerInstructions: notice.text,
  });
  expect(notice.delivered).toHaveBeenCalledOnce();
  try {
    await state.handler.on_notification('turn/started', {
      threadId: 'thread',
      turn: { id: 'native', status: 'inProgress', error: null },
    });
    await state.handler.on_notification('item/agentMessage/delta', {
      threadId: 'thread',
      turnId: 'native',
      itemId: 'message',
      delta: 'Resumed',
    });
    await state.handler.on_notification('turn/completed', {
      threadId: 'thread',
      turn: { id: 'native', status: 'completed', error: null },
    });
    expect(admit).toHaveBeenCalledOnce();
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.AgentMessageCompleted),
    ).toEqual([[token, new B.AgentMessageCompleted({ content: text_message_content('Resumed') })]]);
    expect(state.report.mock.calls.find(([, event]) => event instanceof B.TurnEnded)?.[0]).toEqual(
      token,
    );
  } finally {
    await state.child.stop();
  }
});

// Risk: a pending native activation receipt prevents client drain on shutdown.
test('cancels a pending native admission before stopping the client', async () => {
  const admitted = new Deferred<void>();
  const state = await setup(undefined, async (_reason, signal) => {
    admitted.resolve();
    await new Promise<void>((resolve) =>
      signal!.addEventListener('abort', () => resolve(), { once: true }),
    );
    return null;
  });
  const notification = state.handler.on_notification('turn/started', {
    threadId: 'thread',
    turn: { id: 'native', status: 'inProgress', error: null },
  });
  await admitted.promise;
  await state.child.stop();
  await notification;
  expect(state.report.mock.calls.some(([, event]) => event instanceof B.TurnEnded)).toBe(false);
});

// A terminal can survive its turn, so the stop must target its process.
test('times out only the idle Worker terminal after its turn and consumes late completion once', async () => {
  const admission = new Deferred<B.TurnToken>();
  const state = await setup(undefined, () => admission.promise, { worker: true });
  const hours = 60 * 60 * 1000;
  try {
    const writing = state.prompt();
    await Promise.resolve();
    state.reply(1, { turn: { id: 'root-turn', status: 'inProgress' } });
    await writing;
    vi.useFakeTimers();
    const turn = { threadId: 'thread', turnId: 'root-turn' };
    const command = (id: string, status = 'inProgress') => {
      const method = status === 'inProgress' ? 'item/started' : 'item/completed';
      return state.handler.on_notification(
        method,
        decode_notification(method, {
          ...turn,
          item: {
            type: 'commandExecution',
            id,
            processId: 'native-' + id,
            command: 'run ' + id,
            cwd: '/workspace',
            status,
            aggregatedOutput: null,
          },
        })!,
      );
    };
    const request = state.client.request;
    vi.spyOn(state.client, 'request').mockImplementation(async (method, params, options) => {
      if (method !== 'thread/backgroundTerminals/terminate')
        return request(method, params, options);
      state.calls.push([method, params]);
      const id = params?.processId === 'native-idle' ? 'idle' : 'failed';
      // Real Codex sends the terminal event before its reply, even for an intentional stop.
      await command(id, 'failed');
      return { terminated: id === 'idle' };
    });
    await command('foreground');
    await command('foreground', 'completed');
    await command('idle');
    await command('active');
    await vi.advanceTimersByTimeAsync(6 * hours);
    expect(
      state.report.mock.calls.some(([, event]) => event instanceof B.BackgroundTaskStarted),
    ).toBe(false);
    await state.handler.on_notification('turn/completed', {
      threadId: 'thread',
      turn: { id: 'root-turn', status: 'completed', error: null },
    });
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskStarted),
    ).toEqual([
      [
        null,
        new B.BackgroundTaskStarted({ task_id: 'command:idle', task_description: 'run idle' }),
      ],
      [
        null,
        new B.BackgroundTaskStarted({ task_id: 'command:active', task_description: 'run active' }),
      ],
    ]);
    await vi.advanceTimersByTimeAsync(5 * hours);
    const next = {
      threadId: 'thread',
      turn: { id: 'next-turn', status: 'inProgress', error: null },
    };
    const starting = state.handler.on_notification('turn/started', next);
    await vi.advanceTimersByTimeAsync(2 * hours);
    admission.resolve({ conversation_id: 'conversation', turn_number: 2 });
    await starting;
    await vi.advanceTimersByTimeAsync(7 * hours);
    await state.handler.on_notification('turn/completed', {
      ...next,
      turn: { ...next.turn, status: 'completed' },
    });
    await command('failed');
    await vi.advanceTimersByTimeAsync(5 * hours);
    await state.handler.on_notification('item/commandExecution/outputDelta', {
      ...turn,
      itemId: 'active',
      delta: 'next',
    });
    const stops = () =>
      state.calls.filter(([method]) => method === 'thread/backgroundTerminals/terminate');
    expect(stops()).toEqual([]);
    await vi.advanceTimersByTimeAsync(hours);
    expect(stops()).toEqual([
      ['thread/backgroundTerminals/terminate', { threadId: 'thread', processId: 'native-idle' }],
      ['thread/backgroundTerminals/terminate', { threadId: 'thread', processId: 'native-failed' }],
    ]);
    await command('idle', 'failed');
    await command('active', 'completed');
    expect(
      state.report.mock.calls.filter(([, event]) => event instanceof B.BackgroundTaskEnded),
    ).toEqual([
      [null, new B.BackgroundTaskEnded({ task_id: 'command:idle', task_status: 'timed_out' })],
      [null, new B.BackgroundTaskEnded({ task_id: 'command:failed', task_status: 'failed' })],
      [null, new B.BackgroundTaskEnded({ task_id: 'command:active', task_status: 'completed' })],
    ]);
  } finally {
    vi.useRealTimers();
    await state.child.stop();
  }
});
