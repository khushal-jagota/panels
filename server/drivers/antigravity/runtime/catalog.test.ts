import { require_records } from '../../../core/testing/records.ts';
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
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import type { ExecutorCatalogCustody, HomeSignInOnMachine } from '../../core/executor.ts';
import { RecordingBackendProbeEnvironment } from '../../../conversation/snapshot/recording_environment.ts';
import { answer, model } from '../../../conversation/snapshot/catalogs/readers.ts';
import { AntigravityModelCatalog } from './catalog.ts';
import type { AntigravityCatalogRead } from './contracts.ts';
import { create_antigravity_status } from './status.ts';

const FAKE_AGY = `#!/usr/bin/env node
const { mkdirSync, writeFileSync, existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const read_records = ${require_records};
if (process.argv[2] === '--version') { console.log('1.5.10'); process.exit(0); }
const home = process.argv[process.argv.indexOf('--gemini-dir') + 1];
// The launch leaves agy on its default app data directory.
if (process.argv.includes('--app-data-dir')) process.exit(2);
const state = join(home, 'antigravity-cli');
const recorded = JSON.parse(readFileSync(join(home, 'session_new.json'), 'utf8'));
const choices = recorded.configOptions.find(o => o.category === 'model').options;
const levels = (model) => model === choices[1].value ? ['low', 'medium', 'high', 'xhigh']
  : model === choices.at(-1).value ? null : ['low', 'medium', 'high'];
const options = (model) => recorded.configOptions.flatMap((option) =>
  option.category !== 'thought_level' ? [{ ...option, currentValue: option.category === 'model' ? model : option.currentValue }]
  : levels(model) === null ? [] : [{ ...option, options: levels(model).map((value) => ({ value, name: value })) }]);
let given;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
read_records(process.stdin).on('data', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.10' }, authMethods: existsSync(join(home, 'takes_key')) ? [{ id: 'gemini-api-key', name: 'Gemini API key' }] : [] } });
  else if (method === 'authenticate') {
    given = params._meta['api-key'];
    send({ id, result: {} });
  }
  else if (method === 'session/new') {
    if (existsSync(join(home, 'signed_out')) && given !== 'invented-key')
      return send({ id, error: { code: -32000, message: 'Authentication required' } });
    writeFileSync(join(home, 'session_cwd'), params.cwd);
    mkdirSync(join(state, 'conversations'), { recursive: true });
    mkdirSync(join(state, 'brain', recorded.sessionId), { recursive: true });
    writeFileSync(join(state, 'conversations', recorded.sessionId + '.db'), '');
    send({ id, result: recorded });
  } else if (method === 'session/set_config_option')
    send({ id, result: { configOptions: options(params.value) } });
});
`;
let home: string;
let agy: string;
const children = new ChildProcesses();
const catalog = (
  custody?: Pick<ExecutorCatalogCustody, 'probe'>,
  home_sign_in?: HomeSignInOnMachine,
) =>
  new AntigravityModelCatalog(
    {
      home,
      worker_process_root: home,
      panels_server_url: 'http://127.0.0.1:9',
      home_sign_in: () => home_sign_in,
    },
    { child_processes: children, one_shot_children: new OneShotChildren(children), custody },
  );
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-catalog-'));
  agy = join(home, 'agy');
  writeFileSync(agy, FAKE_AGY);
  chmodSync(agy, 0o755);
  writeFileSync(
    join(home, 'session_new.json'),
    readFileSync(new URL('./testing/agy_1.5.10_session_new.json', import.meta.url)),
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// Risk: the path from a live agy to the card breaks or leaves a throwaway session behind, or a
// signed-out agy reads as a failure.
test('the catalog reads each model from a throwaway session it then removes', async () => {
  const read = await catalog().read(agy);
  if (!read.signed_in) throw new Error('the fake agy is signed in');
  const { models, default_model_id, default_reasoning_effort, complete } = read.models;
  const recorded = JSON.parse(readFileSync(join(home, 'session_new.json'), 'utf8'));
  const menu = recorded.configOptions.find((o: { category: string }) => o.category === 'model');
  const three = ['low', 'medium', 'high'];
  expect(models.map((m) => [m.model_id, m.display_name, m.reasoning_effort_options])).toEqual(
    menu.options.map(({ value, name }: { value: string; name: string }, index: number) => [
      value,
      name,
      value === menu.currentValue
        ? three
        : index === 1
          ? [...three, 'xhigh']
          : index === menu.options.length - 1
            ? null
            : three,
    ]),
  );
  expect(read.models.reasoning_effort_options).toEqual([...three, 'xhigh']);
  expect({ default_model_id, default_reasoning_effort, complete }).toEqual({
    default_model_id: menu.currentValue,
    default_reasoning_effort: 'medium',
    complete: true,
  });
  const session = 'd054a0e0-e154-41e0-8aa7-38cef63181da';
  expect(existsSync(join(home, 'antigravity-cli', 'conversations', `${session}.db`))).toBe(false);
  expect(existsSync(join(home, 'antigravity-cli', 'brain', session))).toBe(false);
  expect(existsSync(readFileSync(join(home, 'session_cwd'), 'utf8'))).toBe(false);

  writeFileSync(join(home, 'signed_out'), '');
  expect(await catalog().read(agy)).toEqual({ signed_in: false });

  // The key of the home opens the session. An agy that does not take it fails, and never goes on
  // without it.
  const home_key: HomeSignInOnMachine = {
    command: '',
    args: [],
    secret: async () => 'invented-key',
    state: 'signed_in',
    check: async () => 'signed_in',
  };
  await expect(catalog(undefined, home_key).read(agy)).rejects.toThrow(
    'does not take a Gemini key',
  );
  writeFileSync(join(home, 'takes_key'), '');
  expect(await catalog(undefined, home_key).read(agy)).toMatchObject({ signed_in: true });

  // A cancelled read says nothing about the login.
  const cancelled = AbortSignal.abort(new DOMException('over', 'AbortError'));
  rmSync(join(home, 'signed_out'));
  await expect(catalog({ probe: (run) => run(cancelled) }).read(agy)).rejects.toThrow();
  await card_shows_the_login();
});

// Risk: agy has no identity command, so a card without a catalog-derived identity never offers
// the sign-in the web gates on.
async function card_shows_the_login() {
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('agy', '/synthetic/agy');
  const folder = mkdtempSync(join(tmpdir(), 'agy-login-'));
  const log_directory = join(folder, 'log');
  mkdirSync(log_directory);
  writeFileSync(
    join(log_directory, 'acp-server-20261126_211159-1.log'),
    'OAuth: authenticated successfully as owner@example.com\n',
  );
  const card = async (read: () => Promise<AntigravityCatalogRead>) =>
    create_antigravity_status({ catalog: read, log_directory }).probe({
      environment,
      refresh: true,
      discover_update_advisory: false,
      now: new Date(0),
    });
  expect((await card(async () => ({ signed_in: false }))).identity?.status).toBe('unauthenticated');
  const signed_in = await card(async () => ({
    signed_in: true,
    models: answer({ models: [model({ model_id: 'synthetic' })], complete: true }),
  }));
  expect(signed_in.identity?.status).toBe('authenticated');
  expect(signed_in.identity?.account_label).toBe('owner@example.com');
  expect(
    (
      await card(async () => {
        throw new Error('agy did not answer');
      })
    ).identity?.status,
  ).toBe('unknown');
  rmSync(folder, { recursive: true, force: true });
}
