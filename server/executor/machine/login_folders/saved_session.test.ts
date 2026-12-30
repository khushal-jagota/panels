import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readlinkSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { SessionContinuityFailed } from '../../../conversation/backends/contracts.ts';
import { parse_backend_instance_id, parse_driver_kind } from '../../../drivers/core/identity.ts';
import { codex_manifest } from '../../../drivers/codex/manifest.ts';
import { claude_manifest } from '../../../drivers/claude/manifest.ts';
import { session_format as codex } from '../../../drivers/codex/runtime/adapter.ts';
import { session_format as claude } from '../../../drivers/claude/runtime/adapter.ts';
import { create_login_folders, KEPT_FOLDERS } from './index.ts';
import { prepare_session } from './saved_session.ts';

function machine(program: 'claude' | 'codex') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'saved-chat-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const backend_key = parse_backend_instance_id(program);
  const manifest = program === 'codex' ? codex_manifest : claude_manifest;
  const first = join(root, 'first');
  const restart = () =>
    create_login_folders({
      environment: { HOME: root, [manifest.home!.environment_name]: first },
      platform: 'linux',
      drivers: [{ driver_kind: parse_driver_kind(program), label: program, manifest }],
      executor_root: root,
    });
  const cursor = randomUUID();
  const added = restart().create(program, 'acc_work').home!;
  const format = (program === 'codex' ? codex : claude)(cursor);
  const prepare = (account_id: string, previous_account_id?: string) =>
    prepare_session(
      root,
      restart(),
      { backend_key, account_id, previous_account_id },
      cursor,
      format,
    );
  return { root, first, added, cursor, prepare, restart };
}
const lines = (...entries: unknown[]) =>
  entries.map((entry) => JSON.stringify(entry) + '\n').join('');
const read = (file: string) => readFileSync(file, 'utf8');

// A switch must keep the original and the latest tool result across a failed start and a restart.
test('a switch advances a verified copy only after the agent starts', async () => {
  const { root, first, added, cursor, prepare, restart } = machine('codex');
  const source = join(first, 'sessions/2026/12/01', `rollout-2026-12-01T10-00-00-${cursor}.jsonl`);
  mkdirSync(dirname(source), { recursive: true });
  const fact = { type: 'response_item', payload: { type: 'message', content: 'the key is fern' } };
  const meta = { type: 'session_meta', payload: { id: cursor, account_scoped: true } };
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
  const rejected = (await prepare('acc_work', 'codex'))!;
  expect(read(rejected.path)).toBe(lines(meta, fact));
  const lookup = join(added, source.slice(first.length));
  await expect(
    rejected.lookup!(async () => {
      expect(readlinkSync(lookup)).toBe(rejected.path);
      throw new Error('Rejected by agent');
    }),
  ).rejects.toThrow('Rejected by agent');
  expect(existsSync(lookup)).toBe(false);
  appendFileSync(rejected.path, lines({ value: 'failed attempt' }));
  expect(await prepare('codex')).toBeUndefined();
  const switched = (await prepare('acc_work', 'codex'))!;
  await switched.commit!();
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
  const inode = lstatSync(source).ino;
  await back.lookup!(async () => {
    expect(readlinkSync(source)).toBe(back.path);
  });
  expect(lstatSync(source).ino).toBe(inode);
  await back.commit!();
  expect((await prepare('codex'))!.path).toBe(back.path);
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
    back.path,
    lines(
      compact(locked.payload, { ...call, encrypted_function_args: 'private' }, tool.payload),
      compact({ type: 'compaction', encrypted_content: 'private' }),
    ),
  );
  const again = (await prepare('acc_work', 'codex'))!;
  expect(read(again.path)).toBe(lines(meta, fact, tool, usage, compact(call, tool.payload)));
  await again.commit!();
});

// Removal already retains the native transcripts, which can be the only source of the session.
test('only the exact conversation in the selected removed account can resume', async () => {
  const { root, first, cursor, prepare } = machine('claude');
  const source = join(
    root,
    KEPT_FOLDERS,
    'claude/acc_work.2/projects/-workspace',
    cursor + '.jsonl',
  );
  mkdirSync(dirname(source), { recursive: true });
  const result = { type: 'tool_result', content: 'blue' };
  const record = {
    type: 'assistant',
    sessionId: cursor,
    message: { content: [{ type: 'thinking', signature: 'invented' }, result] },
  };
  const original = lines(record);
  const other = join(root, 'unrelated');
  writeFileSync(other, original);
  for (const link of [symlinkSync, linkSync]) {
    link(other, source);
    await expect(prepare('claude', 'acc_work')).rejects.toBeInstanceOf(SessionContinuityFailed);
    rmSync(source);
  }
  writeFileSync(source, lines({ ...record, sessionId: randomUUID() }));
  await expect(prepare('claude', 'acc_work')).rejects.toBeInstanceOf(SessionContinuityFailed);
  writeFileSync(source, original);
  await expect(prepare('claude', 'acc_other')).rejects.toBeInstanceOf(SessionContinuityFailed);
  const prepared = (await prepare('claude', 'acc_work'))!;
  await prepared.commit!();
  expect(read(prepared.path)).toBe(lines({ ...record, message: { content: [result] } }));
  expect(existsSync(first)).toBe(false);
  expect(read(source)).toBe(original);
  rmSync(prepared.path);
  await expect(prepare('claude')).rejects.toBeInstanceOf(SessionContinuityFailed);
});

// The native session index can be interrupted between the temporary lookup and restoration.
test('a restart restores a displaced native transcript without overwriting a changed file', async () => {
  const { first, cursor, prepare } = machine('codex');
  const source = join(first, 'sessions/2026/12/01', `rollout-2026-12-01T10-00-00-${cursor}.jsonl`);
  mkdirSync(dirname(source), { recursive: true });
  const original = lines({ type: 'session_meta', payload: { id: cursor } });
  writeFileSync(source, original);
  const switched = (await prepare('acc_work', 'codex'))!;
  await switched.commit!();
  const back = (await prepare('codex', 'acc_work'))!;
  await back.lookup!(async () => {
    expect(readlinkSync(source)).toBe(back.path);
    expect((await prepare('acc_work'))!.path).toBe(switched.path);
    expect(read(source)).toBe(original);
  });
  const retry = (await prepare('codex', 'acc_work'))!;
  await expect(
    retry.lookup!(async () => {
      rmSync(source);
      writeFileSync(source, 'another session');
    }),
  ).rejects.toThrow();
  expect(read(source)).toBe('another session');
  expect(read(source + '.regular-staff-original')).toBe(original);
});

// A large result has a preview in the transcript. The rest can be in a removed login's projects folder.
test('only the linked tool result follows the session, and only its native reference changes', async () => {
  const { root, cursor, prepare, added } = machine('claude');
  const project = 'projects/-workspace';
  const file = join(project, cursor, 'tool-results', 'item.txt');
  const path = join(added, file);
  const kept = join(root, KEPT_FOLDERS, 'claude/acc_work');
  const output = join(kept, file);
  const source = join(kept, project, cursor + '.jsonl');
  mkdirSync(dirname(output), { recursive: true });
  const preview = (reference: string) =>
    `<persisted-output>\nOutput too large (160KB). Full output saved to: ${reference}\n\nPreview: ${path}\n</persisted-output>`;
  const result = (reference: string) => ({
    type: 'user',
    sessionId: cursor,
    toolUseResult: { persistedOutputPath: reference },
    message: {
      content: [
        { type: 'tool_result', content: preview(reference) },
        { type: 'text', text: path },
      ],
    },
  });
  writeFileSync(source, lines(result(path)));
  const other = join(dirname(output), 'other.txt');
  writeFileSync(other, 'unrelated');
  symlinkSync(other, output);
  await expect(prepare('claude', 'acc_work')).rejects.toBeInstanceOf(SessionContinuityFailed);
  rmSync(output);
  writeFileSync(output, 'saved result');
  const session = (await prepare('claude', 'acc_work'))!;
  const relocated = JSON.parse(read(session.path)).toolUseResult.persistedOutputPath;
  expect(relocated.startsWith(join(root, 'agent-sessions'))).toBe(true);
  expect(read(relocated)).toBe('saved result');
  expect(readdirSync(dirname(relocated))).toEqual(['item.txt']);
  expect(read(session.path)).toBe(lines(result(relocated)));
  expect(read(source)).toBe(lines(result(path)));
});
