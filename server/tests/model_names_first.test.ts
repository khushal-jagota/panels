import { require_records } from '../core/testing/records.ts';
import { read_account } from '../conversation/account_readings/index.ts';
/** The real machine catalog, home relay and saved card, with one scripted agent process. */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, expect, test, vi } from 'vitest';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { snapshot_json } from '../conversation/snapshot/presentation.ts';
import { cancellable } from '../conversation/snapshot/cancellation.ts';
import { RecordingBackendProbeEnvironment } from '../conversation/snapshot/recording_environment.ts';
import { BackendSnapshotService } from '../conversation/snapshot/service.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { HomeCatalogRelay } from '../executor/catalog_relay.ts';
import {
  create_machine_adapter_host,
  load_executor_drivers,
} from '../executor/machine/adapters.ts';
import { create_machine_catalog } from '../executor/machine/catalog/production.ts';
import type { BackendRequest, ModelListRequest } from '../executor/wire.generated.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { fixture } from './ticket_fixture.ts';

// The names go at once, and a held model waits for its release, not for a clock.
vi.mock('../conversation/snapshot/configuration.ts', async (original) => ({
  ...(await original<typeof import('../conversation/snapshot/configuration.ts')>()),
  MODEL_NAMES_WAIT_SECONDS: 0,
  MODEL_LEVEL_TIMEOUT_SECONDS: 60,
}));

const AGENT = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const folder = __dirname + '/';
const plan = () => JSON.parse(readFileSync(folder + 'plan.json', 'utf8'));
const log = (line) => appendFileSync(folder + 'log', line + '\\n');
if(process.argv.includes('logout') || process.argv.includes('list')) process.exit(0);
if(process.argv.includes('--version')) { console.log('1.10.0'); process.exit(0); }
if (process.argv.includes('add') && process.argv[1].endsWith('/hermes')) {
  console.log('https://portal.nousresearch.com/device?user_code=TEST-0000 enter code: TEST-0000');
  setInterval(()=>{},1000);
} else if (process.argv.includes('login') && process.argv[1].endsWith('/grok')) {
  console.log('https://cursor.com/api/auth/login?test=1');
  setInterval(()=>{},1000);
} else if (process.argv.includes('login') && (process.argv[1].endsWith('/pi') || process.argv[1].endsWith('/mastracode'))) {
  const offer = () => {
    console.log('Open https://auth.openai.com/codex/device and '+ (process.stdin.isTTY ? 'enter' : 'Enter') +' code: TEST-0000');
    setInterval(()=>{if(!plan().hold_login) process.exit(plan().login_failed ? 1 : 0)},25);
  };
  if(process.argv[1].endsWith('/pi')) {
    if(!process.stdin.isTTY || process.argv.slice(2).join(' ') !== 'auth login openai-codex --no-browser') process.exit(1);
    offer();
  } else {
    let step = 0;
    console.log('2. ChatGPT Plus/Pro\\nChoose an option:');
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      if(line.trim() !== (++step === 1 ? '2' : '3')) process.exit(1);
      if(step===1) console.log('3. Device code:'); else offer();
    });
  }
} else if(process.argv.includes('login') && process.argv[1].endsWith('/muse')) {
  console.log('https://auth.meta.com/oauth/device/?code=TEST-0000 confirm this code matches: TEST-0000');
  log('login');
  setInterval(()=>{if(!plan().hold_login) process.exit(0)}, 25);
} else if (process.argv.includes('login')) {
  console.log('https://auth.openai.com/codex/device Enter code: ABCD-12345');
  setTimeout(() => process.exit(0), 50);
} else {
  log('start');
  // Its input can close first, so it stays until the signal.
  setInterval(() => {}, 1000);
  process.on('exit', () => log('stopped'));
  process.on('SIGTERM', () => setTimeout(() => process.exit(0), plan().stop_ms ?? 0));
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
  const select = (id, category, currentValue, values) =>
    ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) });
  const session = (current, models) => [select('model', 'model', current, models), select('effort', 'thought_level', 'low', ['low', 'high'])];
  ${require_records}(process.stdin).on('data', (line) => {
    const { id, method, params, type } = JSON.parse(line);
    if(type==='get_available_models' || type==='get_state') {
      const models = plan().models.map(id=>({id,name:id,provider:'openai-codex'}));
      return send({id,type:'response',success:true,data:{models}});
    }
    if (method === 'model/list') return send({id,result:{providerId:'local',models:plan().models.map(modelId=>({modelId,displayLabel:modelId,providerId:'local'}))}});
    if (method === 'initialize' && process.argv.includes('serve')) return send({id,result:{schema:{version:1}}});
    if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: plan().status ? {auth:{status:{}}} : {} } });
    if (method === 'auth/status') return send({id,result:{state:plan().status}});
    if (method === 'session/new') {
      const state = plan();
      if (state.no_session) return log('no session');
      if (state.signed_out) return send({ id, error: { code: -32000, message: 'Authentication required' } });
      if (process.argv[1].endsWith('/hermes')) return send({ id, result: {
        sessionId: 's',
        ...(state.models.length ? { models: { currentModelId: state.models[0], availableModels: state.models.map((modelId) => ({ modelId, name: modelId })) } } : {}),
        _meta: { hermes: { sessionProvenance: { acpSessionId: 's', currentHermesSessionId: 's' } } },
      } });
      return send({ id, result: { sessionId: 's', configOptions: session(state.models[0], state.models) } });
    }
    if (method !== 'session/set_config_option') return;
    log('ask ' + params.value);
    const reply = () => {
      const state = plan();
      if ((state.held ?? []).includes(params.value)) return setTimeout(reply, 5);
      const code = (state.refused ?? {})[params.value];
      if (code) return send({ id, error: { code, message: params.value + ' CODE-1234 /private/path' } });
      const silent = (state.silent ?? []).includes(params.value);
      send({ id, result: { configOptions: session(silent ? state.models[0] : params.value, state.models) } });
    };
    reply();
  });
}
`;
interface Plan {
  models: string[];
  held?: string[];
  hold_login?: boolean;
  login_failed?: boolean;
  refused?: Record<string, number>;
  /** The agent answers about another model. */
  silent?: string[];
  no_session?: boolean;
  stop_ms?: number;
  signed_out?: boolean;
  status?: 'authenticated' | 'unknown';
}
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});
async function home_with(
  kind:
    | 'opencode'
    | 'factory_droid'
    | 'muse_code'
    | 'pi_coding_agent'
    | 'mastracode'
    | 'hermes_agent'
    | 'grok_build',
  command: string,
  first: Plan,
) {
  const folder = mkdtempSync(join(tmpdir(), 'names-first-'));
  const bin = kind === 'mastracode' ? join(folder, 'bin') : folder;
  const executable = join(bin, command);
  mkdirSync(bin, { recursive: true });
  if (kind === 'mastracode') {
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({
        name: 'mastracode',
        version: '0.52.1',
        bin: { mastracode: 'bin/mastracode' },
        main: 'fixture.mjs',
      }),
    );
    writeFileSync(
      join(folder, 'fixture.mjs'),
      `
      import {readFileSync} from 'node:fs';
      export const denyPolicy={};
      export function createMastraCode() {
        const {models}=JSON.parse(readFileSync(new URL('./bin/plan.json',import.meta.url),'utf8'));
        return {controller:{listAvailableModels:()=>models.map(id=>({id,hasApiKey:true}))}};
      }
    `,
    );
  }
  writeFileSync(executable, AGENT);
  chmodSync(executable, 0o755);
  const plan = (value: Plan) => {
    // The agent can read the plan between truncation and the first byte of a write.
    const next = join(bin, 'plan.next');
    writeFileSync(next, JSON.stringify(value));
    renameSync(next, join(bin, 'plan.json'));
  };
  plan(first);
  const log = () =>
    existsSync(join(folder, 'log'))
      ? readFileSync(join(folder, 'log'), 'utf8').trim().split('\n')
      : [];
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const probes = new RecordingBackendProbeEnvironment();
  probes.executables.set(command, executable);
  probes.outcomes.set(JSON.stringify([executable, '--version']), {
    exit_code: 0,
    standard_output: '9.9.9',
    standard_error: '',
  });
  const drivers = await load_executor_drivers(
    BUILT_IN_DRIVERS.filter((driver) => driver.driver_kind === kind),
  );
  const failure = vi.fn();
  let service: BackendSnapshotService | undefined;
  const snapshot = BackendSnapshotService.prototype.snapshot;
  const seen = vi.spyOn(BackendSnapshotService.prototype, 'snapshot').mockImplementation(function (
    this: BackendSnapshotService,
    ...input
  ) {
    service = this;
    return snapshot.apply(this, input);
  });
  const host = create_machine_adapter_host({
    executor_root: folder,
    drivers,
    environment: { HOME: folder, PATH: process.env.PATH },
    executable_path: () => executable,
    child_processes,
    one_shot_children,
    panels_server_url: 'http://127.0.0.1:9',
    worker_supervision: null as never,
  });
  const machine = create_machine_catalog({
    host,
    environment: probes,
    child_processes,
    one_shot_children,
    on_failure: failure,
  });
  const body = async (reading: ReturnType<typeof machine.read_result>) => {
    const result = await reading;
    try {
      return JSON.parse(await text(await result.open()));
    } finally {
      await result.close();
    }
  };
  const key = parse_backend_instance_id(kind);
  const requests: ModelListRequest[] = [];
  const waits: number[] = [];
  const database = fixture();
  let answer = (request: ModelListRequest): Promise<unknown> =>
    body(machine.read_result(`list-${requests.length}`, request));
  const relay = new HomeCatalogRelay(
    database,
    { owns_conversation: () => false },
    { machine_id: HOME_MACHINE_ID, current_identity: () => null, is_present: () => true },
    {
      put_model_list_request: async (value) => {
        requests.push(value as ModelListRequest);
        return { command_id: 'list' } as never;
      },
      wait_result: async (_id, seconds, options) => {
        waits.push(seconds!);
        return (await cancellable(answer(requests.at(-1)!), options?.signal)) as never;
      },
      withdraw_waiting: async () => false,
    },
  );
  const saved = () =>
    database.read((sql) =>
      JSON.stringify(
        read_account(sql, { machine_id: HOME_MACHINE_ID, backend_key: key, account_id: key })
          .snapshot,
      ),
    );
  const levels = () =>
    Object.fromEntries(
      JSON.parse(saved()).available_models.map(
        (model: { model_id: string; reasoning_effort_options: string[] | null }) => [
          model.model_id,
          model.reasoning_effort_options,
        ],
      ),
    );
  const control = async (operation: BackendRequest['operation'], session_id?: string) =>
    (await body(machine.backend_result('control', { backend_key: kind, operation, session_id })))
      .backend_result;
  closing.push(async () => {
    const options = { deadline: performance.now() / 1000 + 5 };
    await relay.stop(options);
    await machine.stop(options);
    seen.mockRestore();
    rmSync(folder, { recursive: true, force: true });
    expect(failure).not.toHaveBeenCalled();
  });
  return {
    plan,
    log,
    executable,
    probes,
    provider_home: host.drivers[0]!.host.home!,
    clear_log: () => rmSync(join(folder, 'log'), { force: true }),
    /** The machine's own service, after a first read. */
    snapshots: () => service!,
    relay,
    machine,
    key,
    requests,
    waits,
    saved,
    async readiness(signed_out = false) {
      await relay.snapshot(key, { account_id: key, refresh: true, after_change: true, signed_out });
      return snapshot_json(
        JSON.parse(saved()),
        null,
        {
          driver: null,
          can_sign_in: true,
          reports_allowance_usage: false,
        },
        undefined,
        key,
      ).readiness;
    },
    levels,
    control,
    answer_with: (next: typeof answer) => (answer = next),
  };
}
const both = ['low', 'high'];

// Risk: a slow model hides the names of all the others, or its late answer starts a second agent,
// an endless read, or shows a choice that the agent refused.
async function names_then_levels() {
  const rejected_model = 'rejected-probe-model';
  const models = ['now', 'slow', rejected_model];
  const home = await home_with('opencode', 'opencode', { models, held: ['slow'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(home.levels()).toEqual({ now: both, slow: null, [rejected_model]: null });
  expect(JSON.parse(home.saved()).model_read).toBe('pending');

  const release_slow = async (next: Plan) => {
    await vi.waitFor(() => expect(home.log().slice(-2)).toEqual(['start', 'ask slow']));
    home.plan(next);
  };
  await release_slow({ models, refused: { [rejected_model]: -32602 } });
  await vi.waitFor(() => expect(home.levels()).toEqual({ now: both, slow: both }));
  expect(JSON.parse(home.saved())).toMatchObject({ model_read: 'model_refused' });
  expect(home.saved()).not.toMatch(new RegExp(`${rejected_model}|CODE|private`));
  expect(home.log()).toEqual(['start', 'ask slow', `ask ${rejected_model}`, 'stopped']);
  expect(home.requests.map(({ refresh }) => refresh)).toEqual([true, false]);
  // Both reads share one limit.
  expect(home.waits[1]!).toBeLessThan(home.waits[0]!);

  // The next names leave out the refused choice before the agent refuses it again.
  home.plan({ models, held: ['slow', rejected_model] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(home.levels()).toEqual({ now: both, slow: both });
  expect(home.saved()).not.toContain(rejected_model);

  // The check before an update gets no answer about either, and forgets nothing.
  home.plan({ models, silent: ['slow', rejected_model] });
  const update = { refresh: true, after_change: true, same_login: true };
  const { available_models } = await home.snapshots().snapshot(home.key, update);
  expect(available_models).toMatchObject([
    { model_id: 'now' },
    { model_id: 'slow', reasoning_effort_options: both },
  ]);
  home.plan({ models, held: ['slow', rejected_model] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(home.saved()).not.toContain(rejected_model);

  // The agent accepts it now, so neither the gap nor its warning stays.
  await release_slow({ models });
  await vi.waitFor(() =>
    expect(home.levels()).toEqual({ now: both, slow: both, [rejected_model]: both }),
  );
  expect(JSON.parse(home.saved())).toMatchObject({ models_complete: true, diagnoses: [] });
}

// Risk: a replaced read overwrites the newer card, two agents run together, or a home that went
// away leaves an agent behind.
async function newer_read_stops_the_older() {
  const home = await home_with('opencode', 'opencode', { models: ['old', 'slow'], held: ['slow'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  await vi.waitFor(() => expect(home.log()).toEqual(['start', 'ask slow']));
  home.plan({ models: ['new', 'slow'], held: ['slow'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(home.log().slice(0, 4)).toEqual(['start', 'ask slow', 'stopped', 'start']);
  expect(home.levels()).toEqual({ new: both, slow: null });
  await home.machine.settle();
  await vi.waitFor(() => expect(home.log().filter((line) => line === 'stopped')).toHaveLength(2));
  expect(home.levels()).toEqual({ new: both, slow: null });

  // The home goes away after the names. The agent ends when its models answer, with nobody to collect
  // them. This does not prove the time limit of a model that never answers.
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  await home.relay.stop({ deadline: performance.now() / 1000 + 5 });
  home.plan({ models: ['new', 'slow'] });
  await vi.waitFor(() => expect(home.log().filter((line) => line === 'stopped')).toHaveLength(3));
  expect(home.levels()).toEqual({ new: both, slow: null });
}

// A refresh joins discovery. A change of login must still discard the old models.
async function refresh_shares_only_the_same_login() {
  const home = await home_with('opencode', 'opencode', { models: ['old', 'slow'], held: ['slow'] });
  const background = home.relay.snapshot(home.key, { account_id: home.key });
  const refresh = home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(await refresh).toEqual(await background);
  expect(home.log().filter((line) => line === 'start')).toHaveLength(1);
  home.plan({ models: ['new'] });
  const changed = await home.relay.snapshot(home.key, {
    account_id: home.key,
    refresh: true,
    after_change: true,
  });
  expect(changed.available_models.map(({ model_id }) => model_id)).toEqual(['new']);
  expect(home.requests.at(-1)!.refresh).toBe(true);
  // A setup change must also bypass the older ordinary request with no wait.
  const before = home.requests.length;
  home.relay.connected();
  home.plan({ models: ['installed'] });
  const installed = await home.relay.snapshot(home.key, {
    account_id: home.key,
    refresh: true,
    after_change: true,
  });
  expect(installed.available_models.map((model) => model.model_id)).toEqual(['installed']);
  expect(home.requests.length).toBeGreaterThan(before);
}

// Risk: a cancelled check lets the next read start a second agent beside its own, or a read that
// failed passes the old list on as a new one.
async function a_cancelled_check_stops_its_agent_first() {
  const models = ['old', 'slow'];
  const home = await home_with('opencode', 'opencode', { models, held: ['slow'], stop_ms: 200 });
  const { snapshots } = home;
  home.plan({ models });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  home.plan({ models, held: ['slow'], stop_ms: 200 });
  home.clear_log();
  const check = new AbortController();
  const checked = snapshots().snapshot(home.key, {
    refresh: true,
    after_change: true,
    signal: check.signal,
  });
  await vi.waitFor(() => expect(home.log()).toContain('ask slow'));
  check.abort(new DOMException('over', 'TimeoutError'));
  const next = snapshots().snapshot(home.key, { refresh: true });
  await expect(checked).rejects.toThrow('over');
  await next;
  expect(home.log().slice(0, 4)).toEqual(['start', 'ask slow', 'stopped', 'start']);

  // The version lookup is cut off while the agent still reads the levels.
  // The previous agent can still log "ask slow" after the log is cleared.
  home.plan({ models: ['old', 'lookup'], held: ['slow', 'lookup'], stop_ms: 200 });
  home.clear_log();
  const lookup = new AbortController();
  home.probes.writable_prefixes.add('/synthetic/.local');
  home.probes.real_paths.set(
    home.executable,
    '/synthetic/.local/lib/node_modules/opencode-ai/bin/opencode',
  );
  home.probes.latest_released_version = async () => {
    await vi.waitFor(() => expect(home.log()).toContain('ask lookup'));
    lookup.abort(new DOMException('over', 'TimeoutError'));
    return Promise.reject(lookup.signal.reason);
  };
  const cut_off = snapshots().snapshot(home.key, { refresh: true, signal: lookup.signal });
  await expect(cut_off).rejects.toThrow('over');
  home.probes.latest_released_version = async () => null;
  // The read fails only after its agent stopped.
  expect(home.log().filter((line) => line === 'start')).toHaveLength(1);
  expect(home.log().at(-1)).toBe('stopped');
  home.plan({ models, held: ['slow'], stop_ms: 200 });
  await snapshots().snapshot(home.key, { refresh: true });

  // This read stops the level read and then fails. The one behind it still asks the agent.
  const failed = new AbortController();
  const first = snapshots().snapshot(home.key, { refresh: true, signal: failed.signal });
  const second = snapshots().snapshot(home.key, { refresh: true });
  failed.abort(new DOMException('over', 'TimeoutError'));
  home.plan({ models: ['new'] });
  await expect(first).rejects.toThrow('over');
  expect((await second).available_models.map(({ model_id }) => model_id)).toEqual(['new']);
}

// Risk: a card that stays incomplete makes the home ask for ever.
async function one_follow_up() {
  const home = await home_with('opencode', 'opencode', { models: ['now'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  const card = JSON.parse(home.saved());
  for (const [model_read, reads] of [
    [undefined, 1],
    ['levels_missing', 1],
    ['model_refused', 1],
    // The machine still says `pending` in its second answer.
    ['pending', 2],
  ] as const) {
    home.requests.length = 0;
    home.answer_with(async () => ({
      command_id: 'list',
      model_list: { ...card, models_complete: false, model_read },
    }));
    await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(home.requests, String(model_read)).toHaveLength(reads);
  }
}

// Risk: a read of another account that names no model shows the models of the account before it, and
// passes them on to the other machines of the new account.
async function accounts_never_share_a_list() {
  const home = await home_with('opencode', 'opencode', { models: ['now'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  const { backend_key: _, ...draft } = JSON.parse(home.saved());
  const login = (status: string, account_label: string | null) => ({
    status,
    account_label,
    detail: null,
    login_command: null,
  });
  const a = login('authenticated', 'a@example.test');
  const nothing = {
    available_models: [],
    reasoning_effort_options: [],
    default_model_id: null,
    default_reasoning_effort: null,
    models_complete: false,
    diagnoses: ['No models.'],
  };
  // Equal paths and versions alone cannot carry a saved list into another private profile.
  const prior = JSON.parse(home.saved());
  expect(prior.profile_key).toBeTruthy();
  home.answer_with(async () => ({
    command_id: 'list',
    model_list: { ...prior, ...nothing, profile_key: 'new-profile' },
  }));
  expect(
    (await home.relay.snapshot(home.key, { account_id: home.key, refresh: true })).available_models,
  ).toEqual([]);
  const lists = [
    {},
    ...['pending', 'levels_missing', 'model_refused'].map((model_read) => ({
      model_read,
      models_complete: false,
    })),
  ];
  for (const list of lists)
    for (const [before, after, kept] of [
      [a, login('authenticated', 'b@example.test'), false],
      // A sign-in that succeeded names an account, and the list before it named none.
      [null, a, false],
      [login('unknown', null), login('authenticated', null), false],
      // An expired Codex login still names its account, and an API key login names none.
      [a, login('unknown', 'b@example.test'), false],
      [a, login('authenticated', null), false],
      [login('unknown', 'a@example.test'), a, true],
      [a, login('unknown', 'a@example.test'), true],
      // The login moved during the read. The old list is no sign that it works.
      [a, null, login('unknown', null)],
      [a, login('unauthenticated', null), false],
      [a, a, true],
      // Nothing names another account here, and such a card feeds no other machine.
      [a, login('unknown', null), true],
      [null, null, true],
    ] as const) {
      const shown = typeof kept === 'object' ? kept : after;
      const cards = [
        { ...draft, ...list, identity: before },
        { ...draft, ...nothing, identity: after },
      ];
      const about = JSON.stringify([list, before, after]);
      const expected = kept
        ? { available_models: [{ model_id: 'now' }], default_model_id: 'now' }
        : nothing;

      const machine_cards = [...cards];
      const service = new BackendSnapshotService({
        environment: home.probes,
        machine_catalog: true,
        sources: [
          {
            instance_id: home.key,
            executable_name: 'opencode',
            status: { version_detects_upgrade: false, probe: async () => machine_cards.shift()! },
          },
        ],
      });
      await service.snapshot(home.key, { refresh: true });
      const card = await service.snapshot(home.key, { refresh: true });
      expect(card, about).toMatchObject({
        ...expected,
        identity: shown,
        diagnoses: ['No models.'],
      });
      expect(service.retained(home.key), about).toEqual(card);

      // The home applies the same rule to its saved card.
      const home_cards = [
        cards[0],
        ...('model_read' in list && list.model_read === 'pending' ? [cards[0]] : []),
        cards[1],
      ];
      home.answer_with(async () => ({
        command_id: 'list',
        model_list: { ...home_cards.shift(), backend_key: home.key },
      }));
      await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
      await vi.waitFor(() => expect(home_cards).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
      expect(JSON.parse(home.saved()), about).toMatchObject({ ...expected, identity: shown });
    }
}

// Risk: OpenCode signs in to OpenAI. Models of another provider must not confirm that login when
// the agent refuses the OpenAI ones, and a slow level must not undo a login that works.
async function sign_in_needs_the_real_models() {
  const models = ['free/one', 'openai/a', 'openai/b'];
  const home = await home_with('opencode', 'opencode', { models });
  const sign_in = async (plan: Plan) => {
    home.plan(plan);
    await home.control('sign_in_start');
    let state = 'pending';
    await vi.waitFor(
      async () => {
        state = (await home.control('sign_in_read')).sign_in.state;
        expect(state).not.toBe('pending');
      },
      { timeout: 10_000, interval: 50 },
    );
    return state;
  };
  const check = home.readiness;
  await check();
  home.plan({ models, status: 'unknown' });
  await home.control('sign_out');
  expect((await check(true)).selectable).toBe(false);
  expect(await sign_in({ models: ['free/one'] })).toBe('unconfirmed');
  expect(await sign_in({ models })).toBe('confirmed');
  expect(await check()).toMatchObject({ selectable: true, login: { state: 'signed_in' } });
  expect(await sign_in({ models, status: 'authenticated' })).toBe('confirmed');
  for (const code of [-32000, -32602, -32603])
    expect(await sign_in({ models, refused: { 'openai/a': code, 'openai/b': code } })).toBe(
      'unconfirmed',
    );
  expect(await sign_in({ models, status: 'authenticated', silent: ['openai/a'] })).toBe(
    'confirmed',
  );
  expect(await sign_in({ models, signed_out: true })).toBe('unconfirmed');
  expect(await check()).toMatchObject({ selectable: false, login: { state: 'signed_out' } });
  // A read that was cancelled falls back to the last list, which is no sign of this login.
  await sign_in({ models });
  const checked = sign_in({ models, no_session: true });
  await vi.waitFor(() => expect(home.log()).toContain('no session'), 10_000);
  await home.machine.settle();
  expect(await checked).toBe('unconfirmed');
}

// A cached list can survive logout. Only the new login command can supersede the refusal.
async function command_login_after_logout() {
  const home = await home_with('muse_code', 'muse', { models: ['cached'] });
  const refresh = () =>
    home.relay.snapshot(home.key, { account_id: home.key, refresh: true, after_change: true });
  expect((await refresh()).identity).toBeNull();
  await home.control('sign_out');
  await home.relay.snapshot(home.key, {
    account_id: home.key,
    refresh: true,
    after_change: true,
    signed_out: true,
  });
  expect((await refresh()).identity?.status).toBe('unauthenticated');
  home.plan({ models: ['cached'], hold_login: true });
  const started = (await home.control('sign_in_start')).sign_in;
  expect((await refresh()).identity?.status).toBe('unauthenticated');
  expect((await home.control('sign_in_read')).sign_in).toMatchObject({
    session_id: started.session_id,
    state: 'pending',
  });
  expect(home.log().filter((line) => line === 'login')).toHaveLength(1);
  home.plan({ models: [] });
  await vi.waitFor(async () =>
    expect((await home.control('sign_in_read')).sign_in.state).toBe('confirmed'),
  );
  expect(await refresh()).toMatchObject({
    identity: { status: 'authenticated' },
    models_failed: true,
  });
  home.plan({ models: ['new'] });
  expect(await refresh()).toMatchObject({
    identity: { status: 'authenticated' },
    available_models: [{ model_id: 'new' }],
  });
  home.probes.modified_times.set(home.executable, 10);
  expect((await refresh()).identity).toBeNull();
  await home.control('sign_out');
  expect((await refresh()).identity?.status).toBe('unauthenticated');
}

// A stale switch must leave a shared store intact. Pi still signs out before login.
async function provider_switch(
  kind: 'pi_coding_agent' | 'mastracode' | 'hermes_agent' | 'grok_build',
  command: string,
) {
  const models = ['cached'];
  const home = await home_with(kind, command, { models });
  const read = home.readiness;
  const store = join(home.provider_home, 'auth.json');
  const logins = JSON.stringify({ providers: { original: {}, unrelated: { account: 'other' } } });
  if (kind === 'pi_coding_agent' || kind === 'mastracode')
    expect((await read()).selectable, kind).toBe(true);
  if (kind === 'pi_coding_agent') {
    expect(await home.control('sign_out')).toMatchObject({ sign_in: null });
    expect((await read(true)).login.state).toBe('signed_out');
  } else {
    mkdirSync(home.provider_home, { recursive: true });
    writeFileSync(store, logins);
    expect(await home.control('sign_out')).toMatchObject(
      kind === 'mastracode' ? { error: { status: 503 } } : { sign_in: null },
    );
    expect(readFileSync(store, 'utf8')).toBe(logins);
    if (kind === 'hermes_agent') {
      // Another provider still gives models after the sign-out of Nous.
      expect(await read(true)).toMatchObject({ selectable: true, login: { state: 'unknown' } });
      home.plan({ models: [] });
      expect(await read(true)).toMatchObject({ selectable: false, login: { state: 'signed_out' } });
    }
  }
  const outcomes =
    kind === 'pi_coding_agent'
      ? ['failed', 'cancelled', 'confirmed']
      : kind === 'mastracode'
        ? ['confirmed', 'failed', 'cancelled']
        : ['cancelled'];
  for (const outcome of outcomes) {
    home.plan({ models, hold_login: true });
    const { sign_in: started } = await home.control('sign_in_start');
    expect(started, kind).toMatchObject({ state: 'pending' });
    if (outcome === 'cancelled') await home.control('sign_in_cancel', started.session_id);
    home.plan({ models, login_failed: outcome === 'failed' });
    await vi.waitFor(
      async () =>
        expect((await home.control('sign_in_read')).sign_in).toMatchObject({
          session_id: started.session_id,
          state: outcome === 'confirmed' ? 'confirmed' : 'ended',
          account_label: null,
        }),
      { timeout: 5000 },
    );
    if (kind !== 'pi_coding_agent') expect(readFileSync(store, 'utf8')).toBe(logins);
    if (kind === 'hermes_agent' || kind === 'grok_build') continue;
    const signed_in = kind === 'mastracode' || outcome === 'confirmed';
    expect(await read(), kind + ' ' + outcome).toMatchObject({
      selectable: signed_in,
      login: { state: signed_in ? 'signed_in' : 'signed_out' },
    });
  }
}

// Risk: Factory Droid polls while the person still approves. A list that is not finished must not
// end that wait.
async function factory_droid_asks_no_levels() {
  const home = await home_with('factory_droid', 'droid', { models: ['a', 'b'], held: ['b'] });
  await home.relay.snapshot(home.key, { account_id: home.key, refresh: true });
  expect(home.log().filter((line) => line.startsWith('ask'))).toEqual([]);
  expect(JSON.parse(home.saved())).toMatchObject({ models_complete: true });
  expect(home.saved()).not.toContain('model_read');
  expect(home.levels()).toEqual({ a: both, b: null });
}

test('the names come first, and one agent and one more read bring the levels', async () => {
  for (const scenario of [
    names_then_levels,
    newer_read_stops_the_older,
    refresh_shares_only_the_same_login,
    a_cancelled_check_stops_its_agent_first,
    one_follow_up,
    accounts_never_share_a_list,
    sign_in_needs_the_real_models,
    command_login_after_logout,
    () => provider_switch('pi_coding_agent', 'pi'),
    () => provider_switch('mastracode', 'mastracode'),
    () => provider_switch('hermes_agent', 'hermes'),
    () => provider_switch('grok_build', 'grok'),
    factory_droid_asks_no_levels,
  ]) {
    await scenario();
    for (const close of closing.splice(0)) await close();
  }
}, 60_000);
