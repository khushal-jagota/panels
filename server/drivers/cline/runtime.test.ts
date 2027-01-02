import { require_records } from '../../core/testing/records.ts';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import type { ExecutorDriverHost } from '../core/executor.ts';
import type { StatusProbeContext } from '../core/status.ts';
import { chatgpt_is_chosen } from './provider_choice.ts';
import { executor, sign_in_error } from './runtime.ts';

// Answers as Cline 3.0.77 did on 25 December 2026, with one difference: the session names the
// environment that chose its provider.
const CLINE = `#!${process.execPath}
const { readFileSync, appendFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const state = JSON.parse(readFileSync(join(__dirname, 'state.json'), 'utf8'));
const [first] = process.argv.slice(2);
appendFileSync(join(__dirname, 'calls'), first + '\\n');
if (first === '--version') { console.log(state.version); process.exit(0); }
if (first === 'local') { console.log(JSON.stringify(state.local)); process.exit(0); }
const { CLINE_PROVIDER, CLINE_API_KEY, CLINE_MODEL, CLINE_PROVIDER_SETTINGS_PATH } = process.env;
const provider = CLINE_PROVIDER ?? state.logins[0];
const listed = CLINE_PROVIDER_SETTINGS_PATH
  ? Object.keys(JSON.parse(readFileSync(join(dirname(CLINE_PROVIDER_SETTINGS_PATH), 'models.json'), 'utf8')).providers[provider].models)
  : [provider + '-model'];
const offered = ['cline', 'cline-pass', 'openai-codex'].filter((id) => !state.ended || !id.startsWith('cline'));
${require_records}(process.stdin).on('data', (line) => {
  const { id, method } = JSON.parse(line);
  const reply = (body) => console.log(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  if (method === 'initialize')
    return reply({ result: { protocolVersion: 1, agentCapabilities: {}, authMethods: offered.map((id) => ({ id, name: id })) } });
  if (!state.logins.length && !CLINE_API_KEY)
    return reply({ error: { code: -32000, message: 'Authentication required: Call authenticate before starting a session' } });
  const select = (id, category, currentValue, values) => ({ type: 'select', id, name: id, category, currentValue, options: values.map((value) => ({ value, name: value })) });
  reply({ result: { sessionId: 's', configOptions: [
    select('provider', '_provider', provider, [provider]),
    select('model', 'model', listed.includes(CLINE_MODEL) ? CLINE_MODEL : listed[0], listed),
  ] } });
});
`;
const WHAT_WORKS =
  'Run `cline local` for a local model, or `cline auth openai-codex` for ChatGPT. A key of another provider does not work here yet.';
const local = (in_use: boolean) => ({
  runtime: 'ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  models: [
    { model: 'other:3b', contextWindow: 32768, inUse: false },
    { model: 'llama:8b', contextWindow: 32768, inUse: in_use },
  ],
});
const settings_start = (provider: string) =>
  `{\n  "version": 1,\n  "lastUsedProvider": "${provider}",\n  "modes": {}`;

let folder: string;
let home: string;
let settings: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'cline-runtime-'));
  home = join(folder, 'home');
  settings = join(home, 'data', 'settings', 'providers.json');
  mkdirSync(dirname(settings), { recursive: true });
  writeFileSync(join(folder, 'cline'), CLINE);
  chmodSync(join(folder, 'cline'), 0o755);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

async function read_card(state: object) {
  writeFileSync(
    join(folder, 'state.json'),
    JSON.stringify({ version: '3.0.77', logins: [], local: local(false), ended: false, ...state }),
  );
  const executable = join(folder, 'cline');
  const child_processes = new ChildProcesses();
  const host = {
    environment: { PATH: process.env.PATH, HOME: folder, CLINE_DIR: home },
    child_processes,
    one_shot_children: new OneShotChildren(child_processes),
    executable,
  } as unknown as ExecutorDriverHost;
  const { status, shutdown } = executor.catalog(host, {
    probe: (run) => run(new AbortController().signal),
    stop_options: () => undefined,
    retain: (error) => error,
    log: () => {},
  });
  const card = await status.probe({
    environment: {
      executable_path: () => executable,
      run: async () => ({ exit_code: 0, standard_output: '3.0.77', standard_error: '' }),
    },
  } as unknown as StatusProbeContext);
  await shutdown!();
  return {
    detail: card.identity?.detail ?? null,
    models: card.available_models.map(({ model_id }) => model_id),
    card,
  };
}

// Risk: after 15 January the end of the Cline account hides an agent that still works, or a person
// on that account sees models that cannot answer. The settings file also holds provider keys, and
// Regular Staff must not read or show one. No other test runs the start of Cline.
test('Cline follows the present choice of the person, and says why when it cannot run', async () => {
  // An older Cline is never asked for local models.
  const older = await read_card({ version: '3.0.76', local: local(true) });
  expect(older.detail).toBe(`Update Cline to 3.0.77 or later first. ${WHAT_WORKS}`);
  expect(readFileSync(join(folder, 'calls'), 'utf8')).not.toContain('local');

  // An update replaces the program, and the next look sees its new version.
  rmSync(join(folder, 'cline'));
  writeFileSync(join(folder, 'cline'), CLINE, { mode: 0o755 });

  // A local model is ready without an account only while Cline marks it as in use.
  expect(await read_card({ local: local(true) })).toMatchObject({
    detail: null,
    models: ['llama:8b'],
  });
  expect(await read_card({})).toMatchObject({
    detail: `Cline needs a model. ${WHAT_WORKS}`,
    models: [],
  });

  // Only a person on the Cline account loses Cline when that account ends.
  const account = { logins: ['cline', 'openai-codex'] };
  expect(await read_card(account)).toMatchObject({ detail: null, models: ['cline-model'] });
  expect(await read_card({ ...account, ended: true })).toMatchObject({
    detail: `The Cline account has ended. ${WHAT_WORKS}`,
    models: [],
  });
  expect(await read_card({ ...account, ended: true, local: local(true) })).toMatchObject({
    detail: null,
    models: ['llama:8b'],
  });
  writeFileSync(settings, settings_start('openai-codex'));
  for (const ended of [false, true])
    expect(await read_card({ ...account, ended })).toMatchObject({
      detail: null,
      models: ['openai-codex-model'],
    });

  // A message on an ended account gives the reason of Cline and what works here.
  const reason = 'Cline credits and ClinePass ended on January 15, 2027.';
  const advice =
    ' Choose another provider with /settings or `cline auth` to continue. Your tasks and settings are not affected.';
  const text = sign_in_error(
    new RequestError(-32603, 'Internal error', { details: reason + advice }),
  );
  expect(text).toBe(`The Cline account has ended. ${WHAT_WORKS} Cline says: ${reason}`);
  // A turn keeps no more than this of its failure.
  expect(text!.length).toBeLessThanOrEqual(240);
  expect(
    sign_in_error(new RequestError(-32603, 'Internal error', { details: 'other' })),
  ).toBeNull();

  // The look at the settings file answers only whether ChatGPT is chosen.
  rmSync(settings);
  const environment = { CLINE_DIR: home };
  expect(await chatgpt_is_chosen(environment)).toBe(false);
  writeFileSync(settings, settings_start('openai-codex'));
  expect(await chatgpt_is_chosen(environment)).toBe(true);
  writeFileSync(settings, settings_start('openai-codex-other'));
  expect(await chatgpt_is_chosen(environment)).toBe(false);
  writeFileSync(settings, settings_start('openrouter'));
  expect(await chatgpt_is_chosen(environment)).toBe(false);

  const key = 'sk-invented-0123456789';
  const with_key = `{"apiKey":"${key}","lastUsedProvider":"openai-codex"}`;
  writeFileSync(settings, with_key);
  const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const { card, detail } = await read_card({});
  expect(detail).toBe(`Cline needs a model. ${WHAT_WORKS}`);
  const shown = JSON.stringify([card, logged.map(({ mock }) => mock.calls)]);
  for (let start = 0; start + 6 <= key.length; start += 1)
    expect(shown).not.toContain(key.slice(start, start + 6));
  expect(readFileSync(settings, 'utf8')).toBe(with_key);
});
