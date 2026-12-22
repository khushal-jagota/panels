/** The real machine catalog, home relay and saved card, with one scripted agent process. */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, expect, test, vi } from 'vitest';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { cancellable } from '../conversation/snapshot/cancellation.ts';
import { RecordingBackendProbeEnvironment } from '../conversation/snapshot/recording_environment.ts';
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
if (process.argv.includes('login')) {
  console.log('https://auth.openai.com/codex/device Enter code: ABCD-12345');
  setTimeout(() => process.exit(0), 50);
} else {
  log('start');
  process.on('SIGTERM', () => { log('stopped'); process.exit(0); });
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
  const select = (id, category, currentValue, values) =>
    ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) });
  const session = (current) => [select('model', 'model', current, plan().models), select('effort', 'thought_level', 'low', ['low', 'high'])];
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    if (method === 'session/new') {
      if (plan().no_session) return log('no session');
      if (plan().signed_out) return send({ id, error: { code: -32000, message: 'Authentication required' } });
      return send({ id, result: { sessionId: 's', configOptions: session(plan().models[0]) } });
    }
    if (method !== 'session/set_config_option') return;
    log('ask ' + params.value);
    const reply = () => {
      if ((plan().held ?? []).includes(params.value)) return setTimeout(reply, 5);
      const code = (plan().refused ?? {})[params.value];
      if (code) return send({ id, error: { code, message: params.value + ' CODE-1234 /private/path' } });
      const silent = (plan().silent ?? []).includes(params.value);
      send({ id, result: { configOptions: session(silent ? plan().models[0] : params.value) } });
    };
    reply();
  });
}
`;
interface Plan {
  models: string[];
  held?: string[];
  refused?: Record<string, number>;
  /** The agent answers about another model. */
  silent?: string[];
  no_session?: boolean;
  signed_out?: boolean;
}
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});
async function home_with(kind: 'opencode' | 'factory_droid', command: string, first: Plan) {
  const folder = mkdtempSync(join(tmpdir(), 'names-first-'));
  const executable = join(folder, command);
  mkdirSync(folder, { recursive: true });
  writeFileSync(executable, AGENT);
  chmodSync(executable, 0o755);
  const plan = (value: Plan) => writeFileSync(join(folder, 'plan.json'), JSON.stringify(value));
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
  const machine = create_machine_catalog({
    host: create_machine_adapter_host({
      drivers,
      environment: { HOME: folder, PATH: process.env.PATH },
      executable_path: () => executable,
      child_processes,
      one_shot_children,
      panels_server_url: 'http://127.0.0.1:9',
      worker_supervision: null as never,
    }),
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
    database.read(
      (sql) =>
        sql.get<{ snapshot_json: string }>(
          'SELECT snapshot_json FROM machine_backend_snapshots WHERE backend_key=?',
          [key],
        )!.snapshot_json,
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
  const control = async (operation: BackendRequest['operation']) =>
    (await body(machine.backend_result('control', { backend_key: kind, operation })))
      .backend_result;
  closing.push(async () => {
    const options = { deadline: performance.now() / 1000 + 5 };
    await relay.stop(options);
    await machine.stop(options);
    rmSync(folder, { recursive: true, force: true });
    expect(failure).not.toHaveBeenCalled();
  });
  return {
    plan,
    log,
    relay,
    machine,
    key,
    requests,
    waits,
    saved,
    levels,
    control,
    answer_with: (next: typeof answer) => (answer = next),
  };
}
const both = ['low', 'high'];

// Risk: a slow model hides the names of all the others, or its late answer starts a second agent,
// an endless read, or shows a choice that the agent refused.
test('the saved card gets the names, and then the levels from the same agent', async () => {
  const models = ['now', 'slow', 'bad'];
  const home = await home_with('opencode', 'opencode', { models, held: ['slow'] });
  await home.relay.snapshot(home.key, { refresh: true });
  expect(home.levels()).toEqual({ now: both, slow: null, bad: null });
  expect(JSON.parse(home.saved()).model_read).toBe('pending');

  home.plan({ models, refused: { bad: -32602 } });
  await vi.waitFor(() => expect(home.levels()).toEqual({ now: both, slow: both }));
  expect(JSON.parse(home.saved())).toMatchObject({ model_read: 'model_refused' });
  expect(home.saved()).not.toMatch(/bad|CODE|private/);
  expect(home.log()).toEqual(['start', 'ask slow', 'ask bad', 'stopped']);
  expect(home.requests.map(({ refresh }) => refresh)).toEqual([true, false]);
  // Both reads share one limit.
  expect(home.waits[1]!).toBeLessThan(home.waits[0]!);

  // The next names leave out the refused choice before the agent refuses it again.
  home.plan({ models, held: ['slow', 'bad'] });
  await home.relay.snapshot(home.key, { refresh: true });
  expect(home.levels()).toEqual({ now: both, slow: both });
  expect(home.saved()).not.toContain('bad');
});

// Risk: a replaced read overwrites the newer card, two agents run together, or a home that went
// away leaves an agent behind.
test('a newer read or a home that is gone stops the agent of the older read', async () => {
  const home = await home_with('opencode', 'opencode', { models: ['old', 'slow'], held: ['slow'] });
  await home.relay.snapshot(home.key, { refresh: true });
  await vi.waitFor(() => expect(home.log()).toEqual(['start', 'ask slow']));
  home.plan({ models: ['new', 'slow'], held: ['slow'] });
  await home.relay.snapshot(home.key, { refresh: true });
  expect(home.log().slice(0, 4)).toEqual(['start', 'ask slow', 'stopped', 'start']);
  expect(home.levels()).toEqual({ new: both, slow: null });
  await home.machine.settle();
  await vi.waitFor(() => expect(home.log().filter((line) => line === 'stopped')).toHaveLength(2));
  expect(home.levels()).toEqual({ new: both, slow: null });
});

// Risk: a card that stays incomplete makes the home ask for ever.
test('only names from this read cause one more read', async () => {
  const home = await home_with('opencode', 'opencode', { models: ['now'] });
  await home.relay.snapshot(home.key, { refresh: true });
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
    await home.relay.snapshot(home.key, { refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(home.requests, String(model_read)).toHaveLength(reads);
  }
});

// Risk: OpenCode signs in to OpenAI. Models of another provider must not confirm that login when
// the agent refuses the OpenAI ones, and a slow level must not undo a login that works.
test('a refused model leaves an OpenCode sign-in unconfirmed, and missing levels do not', async () => {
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
  expect(await sign_in({ models })).toBe('confirmed');
  for (const code of [-32000, -32602, -32603])
    expect(await sign_in({ models, refused: { 'openai/a': code, 'openai/b': code } })).toBe(
      'unconfirmed',
    );
  expect(await sign_in({ models, silent: ['openai/a'] })).toBe('confirmed');
  expect(await sign_in({ models, signed_out: true })).toBe('unconfirmed');
  // A read that was cancelled falls back to the last list, which is no sign of this login.
  await sign_in({ models });
  const checked = sign_in({ models, no_session: true });
  await vi.waitFor(() => expect(home.log()).toContain('no session'), 10_000);
  await home.machine.settle();
  expect(await checked).toBe('unconfirmed');
}, 30_000);

// Risk: Factory Droid polls while the person still approves. A list that is not finished must not
// end that wait.
test('a Factory Droid read asks for no levels and is never pending', async () => {
  const home = await home_with('factory_droid', 'droid', { models: ['a', 'b'], held: ['b'] });
  await home.relay.snapshot(home.key, { refresh: true });
  expect(home.log().filter((line) => line.startsWith('ask'))).toEqual([]);
  expect(JSON.parse(home.saved())).toMatchObject({ models_complete: true });
  expect(home.saved()).not.toContain('model_read');
  expect(home.levels()).toEqual({ a: both, b: null });
});
