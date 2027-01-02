import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConversationAccess,
  ConversationRoleMaterials,
  ResolvedConversationStart,
  WorkspacePathPolicy,
} from '../../conversation/contracts.ts';
import type { AcpFlavor } from '../../drivers/acp/flavor.ts';
import { acp_child_environment } from '../../drivers/acp/environment.ts';
import type { ExecutorCatalogCustody, HomeSignInOnMachine } from '../../drivers/core/executor.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import type { ClaudeAgentSdkChildLaunch } from '../../drivers/claude/runtime/adapter.ts';
import type { AntigravityLaunchOptions } from '../../drivers/antigravity/runtime/flavor.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { AntigravityModelCatalog } from '../../drivers/antigravity/runtime/catalog.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import { BackendSpawnFailed, TurnEnded } from '../../conversation/backends/contracts.ts';
import type { BackendEventSink } from '../../conversation/backends/contracts.ts';
import { create_machine_adapter_host, load_executor_drivers } from './adapters.ts';
import type { MachineAdapterOptions } from './adapters.ts';
import { BUILT_IN_DRIVERS } from '../../drivers/built_in.ts';

const { claude_launches, claude_sinks, antigravity_flavors } = vi.hoisted(() => ({
  claude_sinks: [] as BackendEventSink[],
  claude_launches: [] as ClaudeAgentSdkChildLaunch[],
  antigravity_flavors: [] as { options: AntigravityLaunchOptions; flavor: AcpFlavor }[],
}));
vi.mock('../../drivers/claude/runtime/adapter.ts', async (original) => ({
  ...(await original<typeof import('../../drivers/claude/runtime/adapter.ts')>()),
  create_claude_backend_child_factory: (launch: ClaudeAgentSdkChildLaunch) => {
    claude_launches.push(launch);
    return ({ event_sink }: { event_sink: BackendEventSink }) => {
      claude_sinks.push(event_sink);
      throw new Error('This proof must not start Claude.');
    };
  },
}));
vi.mock('../../drivers/antigravity/runtime/flavor.ts', async (original) => {
  const actual = await original<typeof import('../../drivers/antigravity/runtime/flavor.ts')>();
  return {
    ...actual,
    create_antigravity_flavor: (
      options: AntigravityLaunchOptions,
      one_shot_children: OwnedOneShotChildren,
    ) => {
      const flavor = actual.create_antigravity_flavor(options, one_shot_children);
      antigravity_flavors.push({ options, flavor });
      return flavor;
    },
  };
});
vi.mock('../../conversation/backends/cli_compatibility.ts', async (original) => ({
  ...(await original<typeof import('../../conversation/backends/cli_compatibility.ts')>()),
  ensure_cli_compatible: vi.fn(),
}));

const home = '/synthetic/owner';
const drivers = await load_executor_drivers();
function mac_host(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = 'darwin',
  agent_sign_ins?: MachineAdapterOptions['agent_sign_ins'],
) {
  return create_machine_adapter_host({
    agent_sign_ins,
    executor_root: '/synthetic/executor',
    drivers,
    panels_server_url: 'http://127.0.0.1:9',
    child_processes: {} as OwnedChildProcesses,
    one_shot_children: {} as OwnedOneShotChildren,
    worker_supervision: {} as WorkerSupervisionRuntime,
    environment: { HOME: home, ...environment },
    executable_path: (name) => '/synthetic/bin/' + name,
    platform,
  });
}
function claude_launch(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform = 'darwin') {
  claude_launches.length = 0;
  const host = mac_host(environment, platform);
  host.factory({ backend_key: 'claude' } as ResolvedConversationStart);
  expect(claude_launches).toHaveLength(1);
  return {
    host,
    environment: new Map(claude_launches[0]!.environment_overrides),
  };
}

test('Claude gets CLAUDE_CONFIG_DIR unchanged, but not for the default folder on Linux or when it is unset', () => {
  for (const [platform, environment] of [
    ['darwin', {}],
    ['darwin', { CLAUDE_CONFIG_DIR: '' }],
    ['linux', {}],
    ['linux', { CLAUDE_CONFIG_DIR: join(home, '.claude') }],
  ] as const) {
    const launch = claude_launch(environment, platform);
    expect(launch.environment.has('CLAUDE_CONFIG_DIR')).toBe(false);
    expect(launch.environment.get('REGULAR_STAFF_SERVER_URL')).toBe('http://127.0.0.1:9');
    expect('CLAUDE_CONFIG_DIR' in launch.host.environment).toBe(false);
    expect(launch.host.native_skill_home('claude')).toEqual({
      path: join(home, '.claude'),
      skills_directory: 'skills',
      skill_form: 'links',
    });
  }
  const configured = '/synthetic/configured-claude';
  const launch = claude_launch({
    CLAUDE_CONFIG_DIR: configured,
    ANTHROPIC_API_KEY: 'selected',
    OPENAI_API_KEY: 'other',
  });
  expect(launch.environment.get('ANTHROPIC_API_KEY')).toBe('selected');
  expect(launch.environment.has('OPENAI_API_KEY')).toBe(false);
  expect(launch.environment.has('CODEX_HOME')).toBe(false);
  expect(launch.environment.get('CLAUDE_CONFIG_DIR')).toBe(configured);
  expect(launch.host.environment.CLAUDE_CONFIG_DIR).toBe(configured);
  expect(launch.host.native_skill_home('claude').path).toBe(configured);
  for (const [platform, folder] of [
    ['linux', configured],
    ['darwin', join(home, '.claude')],
  ] as const) {
    const other = claude_launch({ CLAUDE_CONFIG_DIR: folder }, platform);
    expect(other.environment.get('CLAUDE_CONFIG_DIR')).toBe(folder);
    expect(other.host.native_skill_home('claude').path).toBe(folder);
  }
  // Nobody signed in on a machine that uses the sign-ins of the home, so no folder exists yet.
  const folder = mkdtempSync(join(tmpdir(), 'adapters-'));
  try {
    for (const environment of [{}, { CODEX_HOME: join(folder, 'own/codex') }])
      for (const for_agent of [() => undefined, () => ({}) as HomeSignInOnMachine]) {
        const host = mac_host({ HOME: folder, ...environment }, 'linux', { for_agent });
        const { path } = host.native_skill_home('codex');
        expect(path).toBe(environment.CODEX_HOME ?? join(folder, '.codex'));
        const made = statSync(path, { throwIfNoEntry: false });
        expect(made && made.mode & 0o777).toBe(for_agent() && 0o700);
      }
  } finally {
    rmSync(folder, { recursive: true });
  }
  check_missing_sign_in();
});
/** A failed turn waits for a new sign-in only if the sign-in was the one of the home. */
function check_missing_sign_in() {
  const ended = (state: HomeSignInOnMachine['state'] | null, ending: 'failed' | 'completed') => {
    const home_sign_in = state === null ? undefined : ({ state } as HomeSignInOnMachine);
    const host = mac_host({}, 'linux', { for_agent: () => home_sign_in });
    return [false, true].map((sign_in_needed) => {
      const report = vi.fn(async (_turn: unknown, _event: unknown) => {});
      const make = host.factory({ backend_key: 'claude' } as ResolvedConversationStart);
      expect(() => make({ event_sink: { report } } as never)).toThrow('must not start');
      void claude_sinks.at(-1)!.report(null, new TurnEnded({ ending, sign_in_needed }));
      return (report.mock.calls[0]![1] as TurnEnded).sign_in_needed;
    });
  };
  expect(ended(null, 'failed')).toEqual([false, false]);
  expect(ended('unknown', 'failed')).toEqual([false, false]);
  expect(ended('signed_in', 'failed')).toEqual([false, true]);
  expect(ended('signed_out', 'failed')).toEqual([true, true]);
  expect(ended('signed_out', 'completed')).toEqual([false, false]);
}

test('a backend this build has no driver for is refused, not launched as another', () => {
  const host = mac_host({});
  const kinds = host.drivers.map((driver) => driver.driver_kind);
  expect(kinds).toEqual(
    BUILT_IN_DRIVERS.filter((driver) => !driver.client.machine_named).map(
      (driver) => driver.driver_kind,
    ),
  );
  expect(kinds).not.toContain('hermes');
  const start = { backend_key: 'hermes' } as ResolvedConversationStart;
  expect(() => host.factory(start)).toThrow(BackendSpawnFailed);
  expect(() => host.native_skill_home('hermes')).toThrow(
    'This machine cannot run the hermes backend.',
  );
  let installed: string | null = null;
  const empty = create_machine_adapter_host({
    executor_root: '/synthetic/executor',
    drivers,
    panels_server_url: 'http://127.0.0.1:9',
    child_processes: {} as OwnedChildProcesses,
    one_shot_children: {} as OwnedOneShotChildren,
    worker_supervision: {} as WorkerSupervisionRuntime,
    environment: { HOME: home },
    executable_path: (name) => (name === installed ? `/synthetic/bin/${name}` : null),
  });
  const refusal = () => {
    try {
      empty.factory({ backend_key: 'codex' } as ResolvedConversationStart);
    } catch (error) {
      return error;
    }
  };
  const message = 'Codex is not installed on this machine. Install it in Settings, Backends.';
  expect(refusal()).toMatchObject({ message, refusal_code: 'no_agent_installed' });
  installed = 'claude';
  expect(refusal()).toMatchObject({ message, refusal_code: 'agent_not_installed' });
});

// Risk: Antigravity on an executor omits GEMINI_HOME, leaks host Google credentials into agy acp,
// or fails to wire catalog probes and shutdown.
test('Antigravity runs on Mac and Linux executor hosts without leaking host Google credentials', async () => {
  antigravity_flavors.length = 0;
  let executable = '/synthetic/bin/agy';
  const host = create_machine_adapter_host({
    executor_root: '/synthetic/executor',
    drivers,
    panels_server_url: 'http://127.0.0.1:9',
    child_processes: {} as OwnedChildProcesses,
    one_shot_children: {} as OwnedOneShotChildren,
    worker_supervision: {} as WorkerSupervisionRuntime,
    environment: {
      HOME: home,
      PATH: '/synthetic/bin',
      GEMINI_API_KEY: 'secret-gemini-key',
      GOOGLE_APPLICATION_CREDENTIALS: '/synthetic/adc.json',
    },
    executable_path: (name) => (name === 'agy' ? executable : null),
  });
  expect(host.native_skill_home('antigravity')).toEqual({
    path: join(home, '.gemini'),
    skills_directory: 'config/skills',
    skill_form: 'links',
  });
  const start = new ResolvedConversationStart({
    conversation_id: 'conv-1',
    backend_key: parse_backend_instance_id('antigravity'),
    model: 'sample-choice',
    reasoning_effort: 'high',
    role_materials: new ConversationRoleMaterials({
      role_text: '',
      identity_environment_variables: [['REGULAR_STAFF_WORKER_PROCESS_ROOT', '/synthetic/workers']],
    }),
    workspace_folder: '/synthetic/work',
    workspace_path_policy: WorkspacePathPolicy.absolute,
    access: ConversationAccess.full,
  });
  host.factory(start);
  expect(antigravity_flavors).toHaveLength(1);
  const { options, flavor } = antigravity_flavors[0]!;
  expect(options.executable).toBe('/synthetic/bin/agy');
  expect(options.home).toBe(join(home, '.gemini'));
  expect(options.worker_process_root).toBeUndefined();
  const launch = await flavor.launch(start);
  const child_env = acp_child_environment(
    launch.environment_overrides,
    start,
    launch.inherited_environment,
  );
  expect(child_env).toMatchObject({
    HOME: home,
    PATH: '/synthetic/bin:/synthetic/owner/.local/share/regular-staff-agents/backends/gh/current/bin',
    GEMINI_HOME: join(home, '.gemini'),
    BROWSER: 'false',
    REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:9',
    REGULAR_STAFF_WORKER_PROCESS_ROOT: '/synthetic/workers',
  });
  expect(child_env).not.toHaveProperty('GEMINI_API_KEY');
  expect(child_env).not.toHaveProperty('GOOGLE_APPLICATION_CREDENTIALS');

  const antigravity = host.drivers.find((driver) => driver.driver_kind === 'antigravity')!;
  const read = vi
    .spyOn(AntigravityModelCatalog.prototype, 'read')
    .mockResolvedValue({ signed_in: false });
  const shutdown = vi.spyOn(AntigravityModelCatalog.prototype, 'shutdown').mockResolvedValue();
  try {
    const signal = new AbortController().signal;
    const stop_options = { deadline: 123 };
    const custody: ExecutorCatalogCustody = {
      probe: (fn) => fn(signal),
      retain: (error) => error,
      log: () => {},
      stop_options: () => stop_options,
    };
    const source = antigravity.executor.catalog(antigravity.host, custody);
    const probe = () =>
      source.status.probe({
        environment: {
          executable_path: host.executable_path,
          real_path: (p) => p,
          user_local_npm_prefix: () => '/synthetic/npm',
          prefix_is_owned_and_writable: () => false,
          latest_released_version: async () => null,
          run: async () => ({ exit_code: 0, standard_output: '1.5.10', standard_error: '' }),
        },
        discover_update_advisory: false,
        refresh: true,
        now: new Date(),
      });
    // ACP auth_required on this executor is authoritative, and a successful read in the same
    // session restores the picker.
    const card = await probe();
    expect(card.available_models).toEqual([]);
    read.mockResolvedValue({
      signed_in: true,
      models: answer({
        models: [model({ model_id: 'next', display_name: 'New choice' })],
        complete: true,
      }),
    });
    executable = '/synthetic/new/agy';
    host.factory(start);
    expect(antigravity_flavors[1]!.options.executable).toBe(executable);
    expect(options.executable).toBe('/synthetic/bin/agy');
    const ready = await probe();
    expect(ready.identity?.status).toBe('authenticated');
    expect(ready.available_models).toMatchObject([
      { model_id: 'next', display_name: 'New choice' },
    ]);
    expect(read).toHaveBeenCalledWith('/synthetic/bin/agy', undefined, undefined);
    expect(read).toHaveBeenLastCalledWith(executable, undefined, undefined);
    // The reader gets the custody that cancels it.
    expect(read.mock.contexts[0]).toMatchObject({ custody });
    expect(card.identity?.status).toBe('unauthenticated');
    await source.shutdown?.();
    expect(shutdown).toHaveBeenCalledWith(stop_options);
  } finally {
    read.mockRestore();
    shutdown.mockRestore();
  }
});
