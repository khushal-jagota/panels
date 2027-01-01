import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { afterAll, expect, test, vi } from 'vitest';
import { OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { ConversationAccess, ResolvedConversationStart } from '../../../conversation/contracts.ts';
import { parse_backend_instance_id } from '../../core/identity.ts';
import * as questions from '../../core/question.ts';
import { acp_child_environment } from '../../acp/environment.ts';
import { ANTIGRAVITY_SIGN_IN_REQUIRED, create_antigravity_flavor } from './flavor.ts';
import { answer_antigravity_question } from './question.ts';

const scratch = mkdtempSync(join(tmpdir(), 'antigravity-flavor-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
function agy_reporting(version: string): string {
  const path = join(scratch, `agy-${version}`);
  writeFileSync(path, `#!/bin/sh\necho ${version}\n`);
  chmodSync(path, 0o755);
  return path;
}
const flavor_for = (executable: string) =>
  create_antigravity_flavor(
    {
      executable,
      home: '/home/owner/.gemini',
      worker_process_root: '/srv/panels/workers',
      panels_server_url: 'http://127.0.0.1:9999',
    },
    new OneShotChildren(),
  );
const executable = agy_reporting('unversioned');
const flavor = flavor_for(executable);
const start = new ResolvedConversationStart({
  conversation_id: 'conversation-1',
  backend_key: parse_backend_instance_id('antigravity'),
  model: 'sample-default',
  reasoning_effort: 'medium',
  role_materials: null,
  workspace_folder: '/srv/work',
  access: ConversationAccess.full,
});

// Risk: agy runs on a state directory other than the CLI's own login, or a server Google
// credential signs agy in as someone else.
test('a full-access launch skips permissions, one that asks first does not, and both use the CLI login and inherit no credential', async () => {
  const launch = await flavor.launch(start);
  expect(launch.argv).toEqual([
    executable,
    'acp',
    '--gemini-dir',
    '/home/owner/.gemini',
    '--disable-telemetry',
    '--dangerously-skip-permissions',
  ]);
  const asks_first = new ResolvedConversationStart({ ...start, asks_first: true, mode: 'auto' });
  expect((await flavor.launch(asks_first)).argv).not.toContain('--dangerously-skip-permissions');
  expect([start, asks_first].map((one) => flavor.session_mode!(one))).toEqual([undefined, 'auto']);
  const environment = acp_child_environment(launch.environment_overrides, start, {
    HOME: '/home/owner',
    PATH: '/usr/bin',
    GEMINI_API_KEY: 'gemini-key',
    GOOGLE_API_KEY: 'google-key',
    GOOGLE_APPLICATION_CREDENTIALS: '/home/owner/adc.json',
    GOOGLE_CLOUD_PROJECT: 'someone-else',
  });
  expect(environment).toMatchObject({
    GEMINI_HOME: '/home/owner/.gemini',
    BROWSER: 'false',
  });
  expect(environment).not.toHaveProperty('AGY_ACP_FORCE_FILE_STORAGE');
  expect(Object.keys(environment).filter((name) => /GEMINI_API|GOOGLE/.test(name))).toEqual([]);
});

// Risk: a signed-out agy reads as a broken session instead of asking for a sign-in.
test('only ACP auth_required means agy needs a sign-in', () => {
  expect(flavor.requires_sign_in!(new RequestError(-32000, 'Authentication required'))).toBe(
    ANTIGRAVITY_SIGN_IN_REQUIRED,
  );
  expect(flavor.requires_sign_in!(new RequestError(-32603, 'Internal error'))).toBeNull();
  expect(flavor.requires_sign_in!(new Error('Authentication required'))).toBeNull();
});

test('launch uses the installed executable even with unfamiliar version output', async () => {
  const local = agy_reporting('custom');
  expect((await flavor_for(local).launch(start)).argv[0]).toBe(local);
  const ask_program = vi
    .spyOn(questions, 'ask_program')
    .mockImplementation(async (_host, args) => ({
      code: 0,
      out:
        args[0] === 'models'
          ? 'sample-model\n'
          : '{"event":"result","result":{"response":"ok","usage":{"input_tokens":1,"output_tokens":1}}}\n',
      err: '',
    }));
  try {
    await answer_antigravity_question({ executable: '/never/run/agy', home: null } as never, {
      model: 'sample-model',
      text: 'Read.',
      folder: '/empty',
      signal: new AbortController().signal,
    });
    let args = ask_program.mock.calls.at(-1)![1];
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!).permissions.deny).toContain('web(*)');

    await answer_antigravity_question({ executable: '/never/run/agy', home: null } as never, {
      model: 'sample-model',
      text: 'File.',
      folder: '/empty',
      signal: new AbortController().signal,
      web: true,
    });
    args = ask_program.mock.calls.at(-1)![1];
    const deny = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions.deny as string[];
    expect(deny).not.toContain('web(*)');
    expect(deny).toEqual(['command(*)', 'read_file(*)', 'write_file(*)', 'mcp(*)']);
  } finally {
    ask_program.mockRestore();
  }
});
