import { add_account, add_first_accounts } from '../agent_accounts/index.ts';
import { import_records } from '../core/testing/records.ts';
import { bind_cloud_computers } from '../cloud/bound.ts';
import { insert_cloud_computer } from '../cloud/data.ts';
import type { BackendUpdateResult, InstallProgress } from '../conversation/snapshot/contracts.ts';
import { believable_progress } from '../conversation/snapshot/install_progress.ts';
import { decode_machine_update } from '../conversation/snapshot/machine.ts';
import { BackendLaunchGuard } from '../executor/machine/runner/backend_launch_guard.ts';
import { BackendUpdates } from '../executor/machine/catalog/backend_updates.ts';
import { run_backend_request } from '../executor/backend_controls.ts';
import { VersionWatch } from '../executor/machine/catalog/version_watch.ts';
import { with_previous_catalog } from '../conversation/snapshot/logic/catalog.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { expect, test, vi } from 'vitest';
import {
  mkdirSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendSnapshotService } from '../conversation/snapshot/service.ts';
import type {
  BackendCardSource,
  BackendSnapshot,
  BackendProbeEnvironment,
} from '../conversation/snapshot/contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { StatusProbeContext } from '../drivers/core/status.ts';
import {
  BUILT_IN_MANIFESTS,
  KNOWN_BACKEND_INSTANCE_IDS,
  built_in_driver_of,
} from '../drivers/built_in_manifests.ts';
import { text } from 'node:stream/consumers';
import { executor as grok_build } from '../drivers/grok_build/runtime.ts';
import { executor as kimi_code } from '../drivers/kimi_code/runtime.ts';
import { create_machine_catalog } from '../executor/machine/catalog/production.ts';
import { HomeCatalogRelay } from '../executor/catalog_relay.ts';
import type { BackendRequest, ModelListRequest } from '../executor/wire.generated.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { Deferred } from '../core/deferred.ts';
import { BackendStateStore, usage_covers_backend } from '../conversation/backend_state.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { BackendUsageService } from '../conversation/backend_usage/service.ts';
import { createBackendRoutes } from '../conversation/snapshot/routes.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { createVoiceRoutes } from '../conversation/voice_transcription/routes.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import type { DriverHost } from '../drivers/core/host.ts';
import { SubprocessBackendProbeEnvironment } from '../conversation/snapshot/environment.ts';

// Gap: successful HTTP comparisons cannot prove the shared shutdown seal retains
// admitted catalog/voice work and prevents either route from starting new I/O.
test('backend and voice HTTP work share admission and remain owned until both settle', async () => {
  const database = fixture();
  const writes = new ConversationHttpWriteScope();
  const catalog_entered = new Deferred<void>();
  const voice_entered = new Deferred<void>();
  const release = new Deferred<void>();
  let probes = 0;
  let trims = 0;
  let posts = 0;
  const snapshots = new BackendSnapshotService({
    environment: machine(),
    sources: sources_of(async (key) => {
      probes++;
      catalog_entered.resolve();
      await release.promise;
      return { ...card(), backend_key: key };
    }),
  });
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  config.voice_transcription_base_url = 'http://127.0.0.1:9/v1';
  config.voice_transcription_api_key = 'synthetic-key';
  const app = await createApp(config, {
    database,
    areas: [
      {
        prefix: '/api/conversation',
        routes: createBackendRoutes(
          {
            settled: () => writes.drain(),
            database,
            backend_snapshots: snapshots,
            backend_usage: new BackendUsageService(new Map()),
            backend_state: null,
            backend_ids: KNOWN_BACKEND_INSTANCE_IDS,
            sign_in: () => null,
            machine_catalog: () => null,
            drivers: BUILT_IN_MANIFESTS,
            driver_of: () => null,
            reports_allowance_usage: () => false,
          },
          { available: true, writes },
        ),
      },
      {
        prefix: '/api/conversation',
        routes: createVoiceRoutes({
          writes,
          adapters: {
            async trim_surrounding_silence() {
              trims++;
              voice_entered.resolve();
              await release.promise;
              return { outcome: 'original' as const };
            },
            async http_post() {
              posts++;
              return { status_code: 200, json: () => ({ text: 'Recorded words.' }) };
            },
          },
        }),
      },
    ],
  });
  const backend_request = app
    .inject({ method: 'GET', url: '/api/conversation/backends' })
    .then((value) => value);
  const voice_request = app
    .inject({
      method: 'POST',
      url: '/api/conversation/voice-transcriptions',
      payload: { audio: 'aGVsbG8=', media_type: 'audio/webm' },
    })
    .then((value) => value);
  try {
    await Promise.all([catalog_entered.promise, voice_entered.promise]);
    writes.seal();
    let drained = false;
    const drain = writes.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    const already_started = probes;
    expect(
      (await app.inject({ method: 'GET', url: '/api/conversation/backends' })).statusCode,
    ).toBe(503);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/conversation/voice-transcriptions',
          payload: { audio: 'aGVsbG8=' },
        })
      ).statusCode,
    ).toBe(503);
    expect(probes).toBe(already_started);
    expect(trims).toBe(1);
    expect(posts).toBe(0);
    release.resolve();
    expect((await backend_request).statusCode).toBe(200);
    expect((await voice_request).statusCode).toBe(200);
    await drain;
    expect(drained).toBe(true);
    expect(posts).toBe(1);
  } finally {
    release.resolve();
    writes.seal();
    await writes.drain();
    await Promise.allSettled([backend_request, voice_request]);
    await app.close();
  }
});

// Gap: injected services can answer without a core unless every backend route
// preserves Python's shared Runtime dependency before route-level validation.
test('all eight backend routes require the conversation runtime before validated work', async () => {
  const database = fixture();
  const writes = new ConversationHttpWriteScope();
  const probe = vi.fn(async () => card());
  const snapshots = new BackendSnapshotService({
    environment: machine(),
    sources: sources_of(probe),
  });
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(
            {
              settled: () => writes.drain(),
              database,
              backend_snapshots: snapshots,
              backend_usage: new BackendUsageService(new Map()),
              backend_state: null,
              backend_ids: KNOWN_BACKEND_INSTANCE_IDS,
              sign_in: () => null,
              machine_catalog: () => null,
              drivers: BUILT_IN_MANIFESTS,
              driver_of: () => null,
              reports_allowance_usage: () => false,
            },
            { available: false, writes },
          ),
        },
      ],
    },
  );
  try {
    const requests = [
      { method: 'GET', url: '/api/conversation/backends?refresh=bad' },
      { method: 'POST', url: '/api/conversation/backends', payload: {} },
      { method: 'POST', url: '/api/conversation/backends/refresh' },
      {
        method: 'PUT',
        url: '/api/conversation/backends/unknown/models/model/enablement',
        payload: {},
      },
      { method: 'POST', url: '/api/conversation/backends/unknown/update' },
      { method: 'POST', url: '/api/conversation/backends/unknown/sign-in' },
      { method: 'GET', url: '/api/conversation/backends/unknown/sign-in' },
      { method: 'DELETE', url: '/api/conversation/backends/unknown/sign-in/session' },
    ] as const;
    for (const request of requests) {
      const response = await app.inject(request);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ detail: 'the conversation system is unavailable' });
    }
    expect(probe).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
function sources_of(
  probe: (key: BackendInstanceId, context: StatusProbeContext) => Promise<BackendSnapshot>,
): BackendCardSource[] {
  return KNOWN_BACKEND_INSTANCE_IDS.map((key) => ({
    instance_id: key,
    executable_name: key,
    status: {
      version_detects_upgrade: true,
      async probe(context) {
        const { backend_key: _key, ...draft } = await probe(key, context);
        return draft;
      },
    },
  }));
}
const card = (version = '1.0.0'): BackendSnapshot => ({
  backend_key: parse_backend_instance_id('codex'),
  installed: true,
  executable_path: '/synthetic/codex',
  version,
  identity: {
    status: 'authenticated',
    account_label: 'Synthetic',
    detail: null,
    login_command: 'codex login',
  },
  available_models: [
    {
      model_id: 'sample-primary',
      display_name: null,
      detail: null,
      reasoning_effort_options: ['high'],
      selected_variant: 'primary',
      version: [6, 1],
      resolved_model_id: 'sample-primary',
    },
  ],
  reasoning_effort_options: ['high'],
  default_model_id: 'sample-primary',
  default_reasoning_effort: 'high',
  update_advisory: null,
  diagnoses: [],
  models_complete: true,
});
function machine(): BackendProbeEnvironment & {
  calls: string[][];
  result: { exit_code: number; standard_output: string; standard_error: string };
} {
  const calls: string[][] = [];
  const environment = {
    calls,
    result: { exit_code: 0, standard_output: 'Recorded update', standard_error: '' },
    executable_path: () => '/synthetic/codex',
    real_path: (path: string) => path,
    user_local_npm_prefix: () => '/synthetic',
    prefix_is_owned_and_writable: () => true,
    async run(argv: readonly string[]) {
      calls.push([...argv]);
      return environment.result;
    },
    async latest_released_version() {
      return null;
    },
  };
  return environment;
}
test('ordinary readers keep the complete card while one forced refresh serves concurrent refreshes', async () => {
  let count = 0;
  let gate: Deferred<void> | null = null;
  const entered = new Deferred<void>();
  const service = new BackendSnapshotService({
    environment: machine(),
    sources: sources_of(async (_backend, options) => {
      count++;
      if (gate !== null) {
        entered.resolve();
        await gate.promise;
      }
      return count === 1
        ? card()
        : {
            ...card(),
            available_models: [],
            models_complete: false,
            update_advisory: {
              install_method: 'native',
              update_command: ['recorded-update'],
              latest_version: '2.0.0',
              update_available: true,
              detail: 'Recorded',
            },
          };
    }),
  });
  const initial = await service.snapshot(parse_backend_instance_id('codex'));
  gate = new Deferred<void>();
  const refresh = service.snapshot(parse_backend_instance_id('codex'), { refresh: true });
  await entered.promise;
  const shared = service.snapshot(parse_backend_instance_id('codex'), { refresh: true });
  expect(await service.snapshot(parse_backend_instance_id('codex'))).toBe(initial);
  gate.resolve();
  const updated = await refresh;
  expect(await shared).toBe(updated);
  expect(count).toBe(2);
  expect(updated.available_models).toEqual(initial.available_models);
  // A transient failure can retain a card, but auth_required must clear the old menu.
  const refused = {
    ...updated,
    models_complete: false,
    available_models: [],
    identity: {
      status: 'unauthenticated' as const,
      account_label: null,
      detail: null,
      login_command: null,
    },
  };
  expect(with_previous_catalog(refused, initial).available_models).toEqual([]);
  const changed = {
    ...refused,
    identity: initial.identity,
    available_models: [{ ...initial.available_models[0]!, model_id: 'future' }],
  };
  expect(with_previous_catalog(changed, initial).available_models).toEqual(
    changed.available_models,
  );
  expect(updated.update_advisory?.update_available).toBe(true);
});
test('an update uses only its recording environment and distinguishes changed, unchanged, and failed commands', async () => {
  const environment = machine();
  let version = '1.0.0';
  const options: StatusProbeContext[] = [];
  const guard = new BackendLaunchGuard();
  const changed = vi.fn(async () => {});
  const updates = new BackendUpdates(guard, changed);
  const service = new BackendSnapshotService({
    write_program: updates.write_program.bind(updates),
    environment,
    sources: sources_of(async (_backend, option) => {
      options.push(option);
      return {
        ...card(version),
        update_advisory: {
          install_method: 'native',
          update_command: ['synthetic-cli', 'update'],
          latest_version: null,
          update_available: false,
          detail: 'Recorded',
        },
      };
    }),
  });
  expect((await service.update_backend(parse_backend_instance_id('codex'))).outcome).toBe(
    'unchanged',
  );
  environment.run = async (argv) => {
    environment.calls.push([...argv]);
    version = environment.result.exit_code === 0 ? '2.0.0' : '3.0.0';
    return environment.result;
  };
  expect((await service.update_backend(parse_backend_instance_id('codex'))).outcome).toBe(
    'succeeded',
  );
  environment.result = { exit_code: 3, standard_output: '', standard_error: 'Recorded failure' };
  expect(await service.update_backend(parse_backend_instance_id('codex'))).toEqual({
    outcome: 'failed',
    detail: 'The update command exited with code 3.',
    output_tail: 'Recorded failure',
  });
  expect(service.retained(parse_backend_instance_id('codex'))?.version).toBe('3.0.0');
  expect(environment.calls).toEqual(Array.from({ length: 3 }, () => ['synthetic-cli', 'update']));
  const signal = AbortSignal.timeout(5000);
  const control = (
    operation: 'update_backend' | 'capabilities' | 'cancel_update' | 'install_backend',
    update_id?: string,
  ) =>
    run_backend_request(
      { operation, backend_key: 'codex', allow_queue: true, update_id },
      undefined,
      { signal, updates, snapshots: service },
    );
  const first = await guard.begin_launch('codex', signal);
  const second = await guard.begin_launch('codex', signal);
  const queued = await control('update_backend');
  expect(queued).toMatchObject({ outcome: 'queued', workers: 2 });
  await guard.pause_program_changes();
  guard.resume_program_changes();
  // A waiting update holds back no start, and counts the agent that starts meanwhile.
  const resumed = await guard.begin_launch('codex', signal);
  first();
  expect(await control('capabilities')).toMatchObject({ update: { workers: 2 } });
  expect(await control('cancel_update', String(queued.update_id))).toMatchObject({
    outcome: 'cancelled',
  });
  await updates.settled();
  expect(environment.calls).toHaveLength(3);
  resumed();
  const next = await control('update_backend', 'from-home');
  expect(next).toMatchObject({ outcome: 'queued', workers: 1 });
  expect(await control('update_backend')).toEqual(next);
  expect(await control('cancel_update', String(queued.update_id))).toMatchObject({
    error: { status: 409 },
  });
  second();
  await updates.settled();
  // The home can lose the reply and ask again after the job ends.
  expect(await control('update_backend', 'from-home')).toMatchObject({ outcome: 'failed' });
  expect(environment.calls).toHaveLength(4);
  expect(changed).toHaveBeenCalledOnce();
  expect(await control('capabilities', String(next.update_id))).toMatchObject({
    update: { outcome: 'failed' },
  });
  expect(options.every((option) => option.refresh && option.discover_update_advisory)).toBe(true);
  // One install, however often its page asks. Another page that asks meanwhile joins it.
  const agent = parse_backend_instance_id('codex');
  let runs = 0;
  let end!: (result: BackendUpdateResult) => void;
  let tell!: (progress: InstallProgress | undefined) => void;
  const ask = (id: string) =>
    updates.start(
      agent,
      signal,
      (_signal, progress) => {
        tell = progress;
        runs++;
        return new Promise<BackendUpdateResult>((resolve) => (end = resolve));
      },
      id,
    );
  const failed = { outcome: 'failed', detail: 'The disk is full.', output_tail: '' } as const;
  expect(await ask('i1')).toMatchObject({ outcome: 'queued', detail: 'Installing…' });
  const idle = guard.pause_program_changes();
  expect(guard.begin_program_change()).toBeNull();
  expect(await ask('i1')).toMatchObject({ outcome: 'queued', update_id: 'i1' });
  expect(await ask('i2')).toMatchObject({ outcome: 'queued', update_id: 'i1' });
  // The number reaches the page. A wrong one, or a machine that sends none, leaves the rest as it is.
  const progress = { installed_bytes: 230, total_bytes: 389 };
  tell(progress);
  const told = await ask('i1');
  expect(decode_machine_update(told).progress).toEqual(progress);
  for (const other of [undefined, { installed_bytes: 390, total_bytes: 389 }])
    expect(decode_machine_update({ ...told, progress: other })).not.toHaveProperty('progress');
  const believable = believable_progress(389);
  expect([0, 1, 20, 389, 390].map((bytes) => believable(bytes, 0)?.installed_bytes)).toEqual([
    ...[undefined, 1, 20, 389, undefined],
  ]);
  expect([believable(200, 9_000), believable(200, 10_000)].map(Boolean)).toEqual([true, false]);
  end(failed);
  await idle;
  guard.resume_program_changes();
  await updates.settled();
  expect([await ask('i1'), await ask('i2'), runs]).toEqual([failed, failed, 1]);
  // A page that opens later still learns why it failed. A new try does not get that old reason.
  expect(await control('capabilities')).toMatchObject({ install_failure: failed.detail });
  expect(await ask('i3')).toMatchObject({ outcome: 'queued' });
  expect(await control('capabilities')).not.toHaveProperty('install_failure');
  end(failed);
  await updates.settled();
  updates.found('codex');
  expect(await control('capabilities')).not.toHaveProperty('install_failure');
  // An error that nobody expected names the install, not an update.
  await updates.start(agent, signal, () => Promise.reject(new Error('x')), 'i4');
  await updates.settled();
  expect(updates.status('codex', 'i4')!.detail).toBe('The machine could not complete the install.');
});
// Distinct gap: successful route comparisons cannot prove cleanup after catalog failure.
test('catalog failure cancels and joins the outstanding allowance read', async () => {
  const database = fixture();
  const writes = new ConversationHttpWriteScope();
  const entered = new Deferred<void>();
  let cancelled = false;
  const usage = new BackendUsageService(
    new Map([
      [
        parse_backend_instance_id('codex'),
        {
          label: 'Codex',
          live: true,
          adapter: {
            async refresh(options = {}) {
              entered.resolve();
              await new Promise<void>((_resolve, reject) => {
                options.signal!.addEventListener(
                  'abort',
                  () => {
                    cancelled = true;
                    reject(options.signal!.reason);
                  },
                  { once: true },
                );
              });
              throw new Error('unreachable');
            },
          },
        },
      ],
    ]),
  );
  const snapshots = new BackendSnapshotService({
    environment: machine(),
    sources: sources_of(async () => {
      await entered.promise;
      throw new Error('Synthetic catalog failure');
    }),
  });
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(
            {
              settled: () => writes.drain(),
              database,
              backend_snapshots: snapshots,
              backend_usage: usage,
              backend_state: null,
              backend_ids: KNOWN_BACKEND_INSTANCE_IDS,
              sign_in: () => null,
              machine_catalog: () => null,
              drivers: BUILT_IN_MANIFESTS,
              driver_of: () => null,
              reports_allowance_usage: () => false,
            },
            { available: true, writes },
          ),
        },
      ],
    },
  );
  try {
    expect(
      (await app.inject({ method: 'POST', url: '/api/conversation/backends/refresh' })).statusCode,
    ).toBe(500);
    expect(cancelled).toBe(true);
  } finally {
    await app.close();
  }
});
// Distinct gap: a mistaken production composition must fail before process or network I/O.
test('test compositions cannot acquire production catalogs, login, updates, or usage', async () => {
  const environment = new RecordingBackendProbeEnvironment();
  for (const { manifest } of BUILT_IN_DRIVERS)
    environment.executables.set(manifest.executable.name, `/synthetic/${manifest.executable.name}`);
  const host = {
    test_mode: true,
    environment: {},
    database: {},
    child_processes: {},
    one_shot_children: {},
    worker_supervision: {},
    panels_server_url: 'http://127.0.0.1:1',
    worker_process_root: '/synthetic',
    now: () => new Date(0),
    executable_on_path: (name: string) => name,
  } as unknown as DriverHost;
  for (const driver of BUILT_IN_DRIVERS) {
    const creation = driver.create(
      { instance_id: parse_backend_instance_id(driver.driver_kind), config: null },
      host,
      new AbortController().signal,
    );
    if (driver.client.machine_named) {
      await expect(creation).rejects.toThrow('Only the execution machine');
      continue;
    }
    const instance = await creation;
    expect([instance.sign_in, instance.allowance_usage]).toEqual([undefined, undefined]);
    const card = await instance.status.probe({
      environment,
      refresh: true,
      discover_update_advisory: false,
      now: new Date(0),
    });
    expect([card.installed, card.available_models, card.models_complete]).toEqual([
      true,
      [],
      false,
    ]);
  }
  expect(() => new SubprocessBackendProbeEnvironment(new OneShotChildren())).toThrow(
    'unavailable in tests',
  );
});
// Distinct gap: recorded response injection alone cannot prove the production redirect policy.
test('production registry transport refuses redirects without another external request', async () => {
  const fetch_recording = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://redirect.invalid/never-requested' },
      }),
  );
  vi.stubGlobal('fetch', fetch_recording);
  let environment: SubprocessBackendProbeEnvironment | undefined;
  try {
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('REGULAR_STAFF_TEST_MODE', undefined);
    vi.stubEnv('PYTEST_CURRENT_TEST', undefined);
    environment = new SubprocessBackendProbeEnvironment(new OneShotChildren());
    expect(
      await environment.latest_released_version('@anthropic-ai/claude-code', {
        timeout_seconds: 1,
      }),
    ).toBeNull();
    expect(fetch_recording).toHaveBeenCalledExactlyOnceWith(
      'https://registry.npmjs.org/@anthropic-ai/claude-code/latest',
      expect.objectContaining({ redirect: 'manual' }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await environment?.shutdown();
  }
});
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';

import { readFileSync } from 'node:fs';
import { run as run_recorded_probes } from '../conversation/snapshot/testing/probe_comparison.ts';
import { snapshot_json } from '../conversation/snapshot/presentation.ts';
const card_json = (card: BackendSnapshot) => {
  const { readiness, ...legacy } = snapshot_json(
    card,
    null,
    {
      driver: built_in_driver_of(card.backend_key) ?? null,
      can_sign_in: false,
      reports_allowance_usage: false,
    },
    undefined,
    card.backend_key,
  );
  expect(readiness.selectable).toBe(
    card.installed && card.identity?.status !== 'unauthenticated' && !!card.available_models.length,
  );
  if (!readiness.selectable) expect(readiness.reason).toMatch(/\.$/);
  return legacy;
};
import { RecordingBackendProbeEnvironment } from '../conversation/snapshot/recording_environment.ts';
import type { CommandOutcome } from '../conversation/snapshot/contracts.ts';
import {
  claude_auth_paths,
  create_claude_status,
  read_claude_auth_freshness,
} from '../drivers/claude/runtime/status.ts';
import type { CodexLoginStanding, CodexModelCatalog } from '../drivers/codex/runtime/contracts.ts';
import { create_codex_status } from '../drivers/codex/runtime/status.ts';

const recorded = (standard_output: string, exit_code = 0): CommandOutcome => ({
  exit_code,
  standard_output,
  standard_error: '',
});
const recorded_codex_catalog = (complete: boolean): CodexModelCatalog => ({
  models: [
    {
      model_id: 'sample-primary',
      display_name: 'Primary',
      reasoning_effort_options: ['medium', 'high'],
      default_reasoning_effort: 'medium',
      is_default: true,
    },
    ...(complete
      ? [
          {
            model_id: 'sample-secondary',
            display_name: 'Secondary',
            reasoning_effort_options: ['medium'],
            default_reasoning_effort: 'medium',
            is_default: false,
          },
        ]
      : []),
  ],
  reasoning_effort_options: ['medium', 'high'],
  default_model_id: 'sample-primary',
  default_reasoning_effort: 'medium',
  complete,
});
function recorded_probe_cases() {
  const codex = {
    backend: parse_backend_instance_id('codex'),
    executable: '/synthetic/bin/codex',
    real_path: '/synthetic/.codex/packages/standalone/codex',
    version: recorded('codex-cli 0.145.0'),
    identity: recorded('Logged in using ChatGPT\n'),
    writable: false,
    latest: null,
    login: {
      present: true,
      readable: true,
      account_label: 'synthetic@example.invalid',
      access_token_expires_at: '2026-11-13T12:00:00Z',
      generation: { account_id: 'synthetic', last_refresh: 'refresh-one' },
      rejected: false,
    },
  };
  const claude = {
    backend: parse_backend_instance_id('claude'),
    executable: '/synthetic/.local/bin/claude',
    real_path: '/synthetic/.local/lib/node_modules/@anthropic-ai/claude-code/bin/claude',
    version: recorded('claude 2.1.0'),
    identity: recorded(
      JSON.stringify({
        loggedIn: true,
        email: ' synthetic@example.invalid ',
        subscriptionType: ' Max ',
        authMethod: ' oauth ',
      }),
    ),
    writable: true,
    latest: '2.2.0',
    login: null,
  };
  return [
    { ...codex, name: 'codex-native-saved-login', codex_catalog: recorded_codex_catalog(true) },
    { ...codex, name: 'codex-rejected-unavailable', login: { ...codex.login, rejected: true } },
    {
      ...claude,
      name: 'claude-npm-aliases',
      claude_catalog: {
        models: [
          {
            model_id: 'full',
            display_name: 'Full (1M)',
            resolved_model_id: 'provider-full[1m]',
            reasoning_effort_options: ['high', 'max'],
          },
          {
            model_id: 'compact',
            display_name: 'Compact',
            resolved_model_id: 'provider-small-20251001',
            reasoning_effort_options: [],
          },
        ],
        reasoning_effort_options: [],
        default_model_id: 'provider-full[1m]',
      },
    },
    {
      ...claude,
      name: 'claude-homebrew-unavailable',
      executable: '/opt/homebrew/bin/claude',
      real_path: '/opt/homebrew/Caskroom/claude-code/2/claude',
      writable: false,
      version: recorded('unrecognized version'),
      identity: recorded('invalid JSON'),
    },
  ];
}
function recorded_login(account_label: string, last_refresh: string): CodexLoginStanding {
  const generation = { account_id: 'synthetic', last_refresh };
  return {
    stored: {
      present: true,
      readable: true,
      account_label,
      access_token_expires_at: null,
      generation,
      access_token_has_expired: () => false,
    },
    generation,
    rejected: false,
    everything_a_card_reads: () => [generation, false, true, true, false],
  };
}
function recorded_card_service(options: {
  readonly environment: RecordingBackendProbeEnvironment;
  readonly login: () => CodexLoginStanding | null;
  readonly codex_catalog: () => Promise<CodexModelCatalog>;
  readonly machine_catalog?: boolean;
}) {
  return new BackendSnapshotService({
    environment: options.environment,
    now: () => new Date('2026-11-12T12:00:00Z'),
    machine_catalog: options.machine_catalog,
    sources: [
      {
        instance_id: parse_backend_instance_id('codex'),
        executable_name: 'codex',
        status: create_codex_status({
          catalog: options.codex_catalog,
          read_login_standing: options.login,
        }),
      },
    ],
  });
}
function recorded_machine(): RecordingBackendProbeEnvironment {
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('codex', '/synthetic/bin/codex');
  environment.outcomes.set(
    JSON.stringify(['/synthetic/bin/codex', '--version']),
    recorded('codex-cli 0.150.0'),
  );
  environment.outcomes.set(
    JSON.stringify(['/synthetic/bin/codex', 'login', 'status']),
    recorded('Logged in using ChatGPT\n'),
  );
  return environment;
}
async function codex_login_sequence() {
  const environment = recorded_machine();
  const codex = parse_backend_instance_id('codex');
  let login: CodexLoginStanding | null = recorded_login('first@example.invalid', 'one');
  let complete = true;
  let during_catalog: (() => void) | null = null;
  const service = recorded_card_service({
    environment,
    login: () => login,
    codex_catalog: async () => {
      during_catalog?.();
      during_catalog = null;
      return recorded_codex_catalog(complete);
    },
  });
  const steps: unknown[] = [];
  const step = async (name: string, refresh = false) => {
    const card = await service.snapshot(codex, { refresh });
    steps.push({
      name,
      card: card_json(card),
      kept: card_json(service.retained(codex)!),
      commands: environment.commands.length,
    });
    return card;
  };
  const first = await step('first probe');
  expect(await step('unchanged login reuses the card')).toBe(first);
  login = recorded_login('second@example.invalid', 'two');
  complete = false;
  await step('changed login re-probes without the kept complete list');
  during_catalog = () => {
    login = recorded_login('third@example.invalid', 'three');
  };
  await step('login moved during the probe blanks that card', true);
  await step('the next read re-probes the moved login');
  login = null;
  await step('signed out re-probes');
  await step('signed out stays stale');
  return steps;
}
async function codex_machine_sequence() {
  const environment = recorded_machine();
  const service = recorded_card_service({
    environment,
    login: () => null,
    codex_catalog: async () => recorded_codex_catalog(true),
    machine_catalog: true,
  });
  const steps: unknown[] = [];
  for (const name of ['first read', 'kept read']) {
    const cards = [card_json(await service.snapshot(parse_backend_instance_id('codex')))];
    steps.push({ name, cards, commands: environment.commands.map((argv) => [...argv]) });
  }
  return steps;
}
// Gap: no test records the exact card JSON, so a rebuilt card pipeline could change a card,
// the Codex login staleness rules or the machine catalog reads without any test failing.
test('backend card JSON stays the same for every recorded machine and login sequence', async () => {
  const probes = await run_recorded_probes(recorded_probe_cases());
  const actual = JSON.parse(
    JSON.stringify({
      probes: probes.cards.map((value) => ({
        name: value.name,
        card: card_json(value.card),
        commands: value.commands,
        catalog_calls: value.catalog_calls,
        registry_lookups: value.registry_lookups,
      })),
      codex_login: await codex_login_sequence(),
      codex_machine: await codex_machine_sequence(),
      // parse_version and version_is_newer, asserted directly. `GitHub Copilot CLI 1.0.125.` reads
      // as 1.0.125, while a four-part number, a four-part value ending in punctuation and an IP
      // address stay rejected.
      versions: probes.versions,
      ordering: probes.ordering,
    }),
  );
  expect(actual).toEqual(
    JSON.parse(readFileSync(new URL('./backend_card_json.json', import.meta.url), 'utf8')),
  );
});

// Distinct gap: existing refresh route tests only check 503 unavailability and failure cleanup,
// not that POST /api/conversation/backends/refresh passes refresh: true to update version and identity.
test('POST /api/conversation/backends/refresh re-probes version and identity without freshness_key movement', async () => {
  const database = fixture();
  const writes = new ConversationHttpWriteScope();
  let version = '1.5.10';
  let account_label = 'first@example.invalid';
  let probe_calls = 0;
  const snapshots = new BackendSnapshotService({
    environment: machine(),
    sources: sources_of(async (key) => {
      probe_calls++;
      return {
        ...card(version),
        backend_key: key,
        identity: {
          status: 'authenticated',
          account_label,
          detail: null,
          login_command: null,
        },
      };
    }),
  });
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(
            {
              settled: () => writes.drain(),
              database,
              backend_snapshots: snapshots,
              backend_usage: new BackendUsageService(new Map()),
              backend_state: null,
              backend_ids: KNOWN_BACKEND_INSTANCE_IDS,
              sign_in: () => null,
              machine_catalog: () => null,
              drivers: BUILT_IN_MANIFESTS,
              driver_of: () => null,
              reports_allowance_usage: () => false,
            },
            { available: true, writes },
          ),
        },
      ],
    },
  );
  try {
    const initial = await app.inject({ method: 'GET', url: '/api/conversation/backends' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().backends[0]).toMatchObject({
      version: '1.5.10',
      identity: { account_label: 'first@example.invalid' },
    });
    const probes_before_refresh = probe_calls;
    version = '1.5.11';
    account_label = 'second@example.invalid';
    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/conversation/backends/refresh',
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().backends[0]).toMatchObject({
      version: '1.5.11',
      identity: { account_label: 'second@example.invalid' },
    });
    expect(probe_calls).toBeGreaterThan(probes_before_refresh);
    const after = await app.inject({ method: 'GET', url: '/api/conversation/backends' });
    expect(after.statusCode).toBe(200);
    expect(after.json().backends[0]).toMatchObject({
      version: '1.5.11',
      identity: { account_label: 'second@example.invalid' },
    });
  } finally {
    await app.close();
  }
});

// Distinct gap: Codex freshness tests do not exercise Claude's non-secret metadata key across
// VPS (.credentials.json mtime/size + ~/.claude.json) and Mac (Keychain-backed ~/.claude.json only).
test('Claude freshness_key invalidates on credentials metadata and oauthAccount without reading secrets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-claude-freshness-'));
  try {
    const claude = parse_backend_instance_id('claude');
    const account_home = join(root, 'home');
    const claude_home = join(account_home, '.claude');
    mkdirSync(claude_home, { recursive: true });

    const configured = claude_auth_paths(
      join(root, 'isolated'),
      { CLAUDE_CONFIG_DIR: join(root, 'isolated'), HOME: account_home },
      account_home,
    );
    expect(configured.claude_json_path).toBe(join(root, 'isolated', '.claude.json'));

    const vps_paths = claude_auth_paths(claude_home, { HOME: account_home }, account_home);
    expect(vps_paths.claude_json_path).toBe(join(account_home, '.claude.json'));
    const vps_env = new RecordingBackendProbeEnvironment();
    vps_env.executables.set('claude', '/synthetic/claude');
    vps_env.outcomes.set(JSON.stringify(['/synthetic/claude', '--version']), recorded('2.1.326'));
    let vps_identity = recorded(JSON.stringify({ loggedIn: false }), 1);
    const vps_settings: NodeJS.ProcessEnv = {};
    let vps_probes = 0;
    const vps_service = new BackendSnapshotService({
      environment: vps_env,
      sources: [
        {
          instance_id: claude,
          executable_name: 'claude',
          status: {
            ...create_claude_status({
              catalog: async () => ({
                models: [],
                reasoning_effort_options: ['high'],
                default_model_id: null,
              }),
              read_freshness: () => read_claude_auth_freshness(vps_paths),
              environment: vps_settings,
            }),
            probe: async (context) => {
              vps_probes++;
              vps_env.outcomes.set(
                JSON.stringify(['/synthetic/claude', 'auth', 'status', '--json']),
                vps_identity,
              );
              return create_claude_status({
                catalog: async () => ({
                  models: [],
                  reasoning_effort_options: ['high'],
                  default_model_id: null,
                }),
                read_freshness: () => read_claude_auth_freshness(vps_paths),
                environment: vps_settings,
              }).probe(context);
            },
          },
        },
      ],
    });

    expect((await vps_service.snapshot(claude)).identity?.status).toBe('unauthenticated');
    expect(vps_probes).toBe(1);
    await vps_service.snapshot(claude);
    expect(vps_probes).toBe(1);

    writeFileSync(
      vps_paths.credentials_path,
      JSON.stringify({ claudeAiOauth: { accessToken: 'secret-token-never-in-key' } }),
    );
    writeFileSync(
      vps_paths.claude_json_path,
      JSON.stringify({
        numStartups: 1,
        oauthAccount: {
          accountUuid: 'acct-1',
          emailAddress: 'first@example.invalid',
          organizationUuid: 'org-1',
          profileFetchedAt: '2026-11-19T10:00:00Z',
        },
      }),
    );
    expect(read_claude_auth_freshness(vps_paths)).not.toContain('secret-token-never-in-key');
    vps_identity = recorded(
      JSON.stringify({
        loggedIn: true,
        email: 'first@example.invalid',
        subscriptionType: 'max',
        authMethod: 'claude.ai',
      }),
    );
    expect((await vps_service.snapshot(claude)).identity?.account_label).toBe(
      'first@example.invalid',
    );
    expect(vps_probes).toBe(2);

    writeFileSync(
      vps_paths.claude_json_path,
      JSON.stringify({
        numStartups: 42,
        oauthAccount: {
          accountUuid: 'acct-1',
          emailAddress: 'first@example.invalid',
          organizationUuid: 'org-1',
          profileFetchedAt: '2026-11-19T12:00:00Z',
        },
      }),
    );
    await vps_service.snapshot(claude);
    expect(vps_probes).toBe(2);

    vps_identity = recorded(JSON.stringify({ loggedIn: false }), 1);
    utimesSync(vps_paths.credentials_path, new Date(2_000_000), new Date(2_000_000));
    expect((await vps_service.snapshot(claude)).identity?.status).toBe('unauthenticated');
    expect(vps_probes).toBe(3);
    // Claude is asked without the API key that its agents start with. Only a clear answer takes
    // the place of "signed out" on the last card.
    vps_settings.ANTHROPIC_API_KEY = 'invented';
    utimesSync(vps_paths.credentials_path, new Date(3_000_000), new Date(3_000_000));
    expect((await vps_service.snapshot(claude)).identity).toMatchObject({
      status: 'authenticated',
      account_label: null,
      detail: 'API key',
    });
    expect(vps_probes).toBe(4);

    // Mac layout: no .credentials.json exists; Keychain login switches update ~/.claude.json.
    const mac_home = join(root, 'mac-home');
    const mac_claude_home = join(mac_home, '.claude');
    mkdirSync(mac_claude_home, { recursive: true });
    const mac_paths = claude_auth_paths(mac_claude_home, { HOME: mac_home }, mac_home);
    writeFileSync(
      mac_paths.claude_json_path,
      JSON.stringify({
        oauthAccount: { accountUuid: 'mac-1', emailAddress: 'mac-one@example.invalid' },
      }),
    );
    let mac_probes = 0;
    const mac_status = create_claude_status({
      catalog: null,
      read_freshness: () => read_claude_auth_freshness(mac_paths),
      environment: {},
    });
    const mac_service = new BackendSnapshotService({
      environment: vps_env,
      machine_catalog: true,
      sources: [
        {
          instance_id: claude,
          executable_name: 'claude',
          status: {
            ...mac_status,
            probe: async (context) => {
              mac_probes++;
              return mac_status.probe(context);
            },
          },
        },
      ],
    });
    await mac_service.snapshot(claude);
    expect(mac_probes).toBe(1);
    writeFileSync(
      mac_paths.claude_json_path,
      JSON.stringify({
        oauthAccount: { accountUuid: 'mac-2', emailAddress: 'mac-two@example.invalid' },
      }),
    );
    await mac_service.snapshot(claude);
    expect(mac_probes).toBe(2);
    writeFileSync(mac_paths.claude_json_path, JSON.stringify({ numStartups: 5 }));
    await mac_service.snapshot(claude);
    expect(mac_probes).toBe(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Distinct gap: codex_machine_sequence only exercises machine_catalog with login: () => null,
// leaving freshness_moved discard in machine_catalog: true unguarded.
test('machine catalogs notice account changes and same-timestamp upgrades before the backstop', async () => {
  const codex = parse_backend_instance_id('codex');
  const environment = recorded_machine();
  const folder = mkdtempSync(join(tmpdir(), 'watched-tool-'));
  const path = join(folder, 'tool');
  mkdirSync(join(folder, 'first'));
  mkdirSync(join(folder, 'second'));
  symlinkSync('first', join(folder, 'current'));
  symlinkSync('current/tool', path);
  const write = (value: string) => {
    writeFileSync(path, value);
    utimesSync(path, 1000, 1000);
  };
  write('old');
  let version = '0.150.0';
  environment.executables.set(codex, path);
  environment.outcomes.set(JSON.stringify([path, '--version']), recorded(version));
  const checks = new VersionWatch(async (id, signal) => {
    if (await service.version_changed(id, signal))
      await service.snapshot(id, { refresh: true, signal });
  });
  let key = 'account-one';
  let probes = 0;
  const service = new BackendSnapshotService({
    environment,
    now: () => new Date('2026-11-19T12:00:00Z'),
    machine_catalog: true,
    observed: (source, kept) => checks.observe(source, kept, realpathSync),
    sources: [
      {
        instance_id: codex,
        executable_name: 'codex',
        status: {
          version_detects_upgrade: true,
          freshness_key: () => key,
          probe: async () => {
            probes++;
            const { backend_key: _key, ...draft } = card(version);
            return {
              ...draft,
              available_models: [{ ...draft.available_models[0]!, model_id: 'choice-' + version }],
              executable_path: environment.executable_path('codex'),
              identity: {
                status: 'authenticated',
                account_label: key,
                detail: null,
                login_command: 'codex login',
              },
            };
          },
        },
      },
    ],
  });
  try {
    expect((await service.snapshot(codex)).identity?.account_label).toBe('account-one');
    expect(probes).toBe(1);
    expect((await service.snapshot(codex)).identity?.account_label).toBe('account-one');
    expect(probes).toBe(1);
    key = 'account-two';
    expect((await service.snapshot(codex)).identity?.account_label).toBe('account-two');
    expect(probes).toBe(2);
    // No picker request or scheduled scan. A single filesystem event must update the choices.
    environment.commands.length = 0;
    version = '2.0.0';
    environment.outcomes.set(JSON.stringify([path, '--version']), recorded(version));
    // A write via another hard link does not touch the watched directory entry.
    // Only the file watch can see this change.
    const alias = join(folder, 'second/alias');
    linkSync(realpathSync(path), alias);
    writeFileSync(alias, 'new');
    utimesSync(alias, 1000, 1000);
    await vi.waitFor(
      () => expect(service.retained(codex)?.available_models[0]?.model_id).toBe('choice-2.0.0'),
      { timeout: 4000 },
    );
    expect(environment.commands).toEqual([[path, '--version']]);
    version = '3.0.0';
    environment.outcomes.set(JSON.stringify([path, '--version']), recorded(version));
    writeFileSync(join(folder, 'second/tool'), 'next');
    symlinkSync('second', join(folder, 'next'));
    renameSync(join(folder, 'next'), join(folder, 'current'));
    await vi.waitFor(
      () => expect(service.retained(codex)?.available_models[0]?.model_id).toBe('choice-3.0.0'),
      { timeout: 4000 },
    );
    expect(environment.commands).toEqual([
      [path, '--version'],
      [path, '--version'],
    ]);
  } finally {
    await checks.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

// Distinct gap: version_detects_upgrade had no home-mode test proving real_path and mtimeMs
// invalidate kept cards without running `--version` on ordinary GET reads.
test('home BackendSnapshotService invalidates kept cards when executable real_path or mtimeMs changes', async () => {
  const antigravity = parse_backend_instance_id('antigravity');
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('antigravity', '/synthetic/bin/agy');
  environment.real_paths.set('/synthetic/bin/agy', '/synthetic/versions/1.5.10/agy');
  environment.modified_times.set('/synthetic/versions/1.5.10/agy', 1000);
  let version = '1.5.10';
  let probes = 0;
  const service = new BackendSnapshotService({
    environment,
    sources: [
      {
        instance_id: antigravity,
        executable_name: 'antigravity',
        status: {
          version_detects_upgrade: true,
          probe: async () => {
            probes++;
            const { backend_key: _key, ...draft } = card(version);
            return draft;
          },
        },
      },
    ],
  });

  expect((await service.snapshot(antigravity)).version).toBe('1.5.10');
  expect(probes).toBe(1);
  expect((await service.snapshot(antigravity)).version).toBe('1.5.10');
  expect(probes).toBe(1);
  expect(environment.commands).toEqual([]);

  version = '1.5.11';
  environment.modified_times.set('/synthetic/versions/1.5.10/agy', 2000);
  expect((await service.snapshot(antigravity)).version).toBe('1.5.11');
  expect(probes).toBe(2);
  expect(environment.commands).toEqual([]);

  version = '1.5.12';
  environment.real_paths.set('/synthetic/bin/agy', '/synthetic/versions/1.5.12/agy');
  environment.modified_times.set('/synthetic/versions/1.5.12/agy', 2000);
  expect((await service.snapshot(antigravity)).version).toBe('1.5.12');
  expect(probes).toBe(3);
  expect(environment.commands).toEqual([]);
});

// Ledger 10: a Ticket on a machine with no executor here answered a planner-envelope 400,
// which the composer could only show as "The server answered 400.". It is the machine's
// state, said in the transport's own `detail` sentence.
test('a Ticket whose machine is not connected gets a sentence, not a bare 400', async () => {
  const database = fixture();
  const writes = new ConversationHttpWriteScope();
  const ticket = create(database);
  database.write((tx) =>
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [ORIGINAL_MAC_MACHINE_ID, ticket.id]),
  );
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(
            {
              settled: () => writes.drain(),
              database,
              backend_snapshots: new BackendSnapshotService({
                environment: machine(),
                sources: sources_of(vi.fn(async () => card())),
              }),
              backend_usage: new BackendUsageService(new Map()),
              backend_state: null,
              backend_ids: KNOWN_BACKEND_INSTANCE_IDS,
              sign_in: () => null,
              // Every server runs its work through machine code, as production composes it.
              // This machine has no executor here.
              machine_backends: () => null,
              machine_catalog: () => null,
              drivers: BUILT_IN_MANIFESTS,
              driver_of: () => null,
              reports_allowance_usage: () => false,
            },
            { available: true, writes },
          ),
        },
      ],
    },
  );
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/conversation/backends',
      payload: { ticket_id: ticket.id },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      detail: 'This machine is not connected to Regular Staff, so its models cannot be listed.',
    });

    // A cloud computer that is not made yet is no fault, so its models come from the sign-ins.
    const offered = {
      ...{ model_id: 'offered', display_name: 'Offered' },
      ...{ reasoning_effort_options: [], default_reasoning_effort: null },
    };
    const offers = async () => [{ backend_key: 'codex', models: [offered] }];
    bind_cloud_computers(database, { offers } as never);
    database.write((tx) =>
      tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [
        insert_cloud_computer(tx, null, 0),
        ticket.id,
      ]),
    );
    const waits = await app.inject({
      method: 'POST',
      url: '/api/conversation/backends',
      payload: { ticket_id: ticket.id },
    });
    expect(waits.json()).toMatchObject({
      backends: [{ backend_key: 'codex', available_models: [{ model_id: 'offered' }] }],
    });
    // Before the computer starts, a second sign-in must not supply models to the original.
    const added = database.write((tx) => {
      add_first_accounts(tx, 0);
      return add_account(tx, { program: 'codex', name: 'Studio', now: 1 });
    });
    bind_cloud_computers(database, {
      offers: async () => [
        { backend_key: 'codex', account_id: added.account_id, models: [offered] },
      ],
    } as never);
    const named = await app.inject({
      method: 'POST',
      url: '/api/conversation/backends?versioned=true',
      payload: { ticket_id: ticket.id },
    });
    expect(named.json().body).toMatchObject({
      backends: [
        {
          backend_key: 'codex',
          accounts: [
            { account_id: 'codex', identity: { status: 'unauthenticated' } },
            { account_id: added.account_id, available_models: [{ model_id: 'offered' }] },
          ],
        },
      ],
    });
  } finally {
    await app.close();
  }
});

/** Hand every time limit to the test, so a slow provider needs no real wait. */
function held_time_limits() {
  const limits: { readonly ms: number; end(): void }[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    limits.push({
      ms,
      end: () => controller.abort(new DOMException('The time limit passed.', 'TimeoutError')),
    });
    return controller.signal;
  });
  return limits;
}
/** A provider that never answers, and stops only for its signal. */
async function never(signal: AbortSignal | undefined): Promise<never> {
  signal!.throwIfAborted();
  return new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
  });
}

// Risk: the apps stop their wait at 25 s. Without an earlier server answer, a slow provider gives
// a dead wait and its work runs on. Other cases cover only a caller that cancels.
test('a slow provider gets an answer within the server limit, and its work stops', async () => {
  const limits = held_time_limits();
  const database = fixture();
  const kept = { ...card(), backend_key: parse_backend_instance_id('codex') };
  const other = { ...kept, backend_key: parse_backend_instance_id('claude') };
  const provider = new Deferred<AbortSignal>();
  let entered = new Deferred<AbortSignal>();
  let hang: 'card' | 'capabilities' = 'card';
  let retained: typeof kept | null = kept;
  const source = {
    retained: () => retained,
    snapshot: async (key: unknown, options?: { signal?: AbortSignal }) => {
      if (key === other.backend_key) return other;
      if (hang !== 'card') return kept;
      entered.resolve(options!.signal!);
      return never(options!.signal);
    },
    identity: null,
    ready: true,
    owns_conversation: () => false,
  };
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  config.voice_transcription_base_url = 'http://127.0.0.1:9/v1';
  config.voice_transcription_api_key = 'synthetic-key';
  const writes = new ConversationHttpWriteScope();
  const app = await createApp(config, {
    database,
    areas: [
      {
        prefix: '/api/conversation',
        routes: createBackendRoutes(
          {
            settled: async () => {},
            database,
            backend_snapshots: new BackendSnapshotService({
              environment: machine(),
              sources: [],
            }),
            backend_usage: new BackendUsageService(new Map()),
            backend_state: null,
            backend_ids: [kept.backend_key, other.backend_key],
            sign_in: () => null,
            machine_catalog: () => source,
            machine_backends: () => ({
              available: true,
              request: async (_request, options) => {
                entered.resolve(options!.signal!);
                return never(options!.signal);
              },
            }),
            drivers: [],
            driver_of: () => null,
            reports_allowance_usage: () => false,
          },
          { available: true, writes },
        ),
      },
      {
        prefix: '/api/conversation',
        routes: createVoiceRoutes({
          writes,
          adapters: {
            trim_surrounding_silence: async () => ({ outcome: 'original' }),
            async http_post(request) {
              provider.resolve(request.signal!);
              return never(request.signal);
            },
          },
        }),
      },
    ],
  });
  const read = async () => {
    limits.length = 0;
    entered = new Deferred();
    const answer = app
      .inject({ method: 'GET', url: '/api/conversation/backends?refresh=true' })
      .then((value) => value);
    const signal = await entered.promise;
    expect(limits).toHaveLength(1);
    expect(limits[0]!.ms).toBeGreaterThan(19_000);
    expect(limits[0]!.ms).toBeLessThanOrEqual(20_000);
    limits[0]!.end();
    expect(signal.aborted).toBe(true);
    return answer;
  };
  try {
    // The machine never sends its card: the saved one answers.
    expect((await read()).json().backends[0].available_models).toHaveLength(
      kept.available_models.length,
    );
    // With no saved card, its empty one says what happened. The other agent still shows its models.
    retained = null;
    const [nothing, answered] = (await read()).json().backends;
    expect(nothing).toMatchObject({
      available_models: [],
      diagnoses: ['The machine did not answer in time.'],
    });
    expect(answered.available_models).toHaveLength(other.available_models.length);
    // The card came, and the second question did not: the models still answer.
    hang = 'capabilities';
    expect((await read()).json().backends[0].available_models).toHaveLength(
      kept.available_models.length,
    );

    limits.length = 0;
    const voice = app
      .inject({
        method: 'POST',
        url: '/api/conversation/voice-transcriptions',
        payload: {
          audio: Buffer.alloc(2 * 1024 * 1024).toString('base64'),
          media_type: 'audio/webm',
        },
      })
      .then((value) => value);
    const signal = await provider.promise;
    // A long clip must pass validation and still get the full transcription time.
    expect(limits[0]!.ms).toBe(20_000);
    limits[0]!.end();
    expect(signal.aborted).toBe(true);
    const answer = await voice;
    expect([answer.statusCode, answer.json().detail]).toEqual([
      504,
      'The transcription took too long. Try again.',
    ]);
  } finally {
    // A failed assertion must not leave a held request for the close to wait on.
    for (const limit of limits) limit.end();
    vi.restoreAllMocks();
    await app.close();
  }
});

/** A home whose app reads go through its real relay to this machine's real catalog. */
function home_of(
  machine_catalog: ReturnType<typeof create_machine_catalog>,
  backend: BackendInstanceId,
) {
  const body = async (reading: ReturnType<typeof machine_catalog.read_result>) => {
    const result = await reading;
    try {
      return JSON.parse(await text(await result.open()));
    } finally {
      await result.close();
    }
  };
  const database = fixture();
  let request!: ModelListRequest;
  const relay = new HomeCatalogRelay(
    database,
    { owns_conversation: () => false },
    { machine_id: HOME_MACHINE_ID, current_identity: () => null, is_present: () => true },
    {
      put_model_list_request: async (value) => {
        request = value as ModelListRequest;
        return { command_id: 'list' } as never;
      },
      wait_result: async () => body(machine_catalog.read_result('list', request)) as never,
      withdraw_waiting: async () => false,
    },
  );
  const marked = () =>
    new BackendStateStore(database).read_card(backend, HOME_MACHINE_ID, backend).refresh_failure !==
    null;
  return { body, database, relay, marked };
}

// Risk: a read that the limit cut off replaced a good card, or passed as a good read. The picker was
// then empty, and a finished sign-in read the older card. This drives the machine's real catalog and
// the home's real relay. Updates and sign-in have no such limit.
test('a cut-off app read keeps the last good card with its mark, and stops no sign-in or update', async () => {
  const limits = held_time_limits();
  const root = mkdtempSync(join(tmpdir(), 'cut-off-read-'));
  const approved = join(root, 'approved');
  // The agent's own login: it prints its link, and ends after the person approves.
  const login = join(root, 'login');
  writeFileSync(
    login,
    `#!/bin/sh\necho "Open https://example.test/device"\nwhile [ ! -e ${approved} ]; do sleep 0.05; done\n`,
    { mode: 0o755 },
  );
  const codex = parse_backend_instance_id('codex');
  const executable = '/synthetic/.local/bin/codex';
  const version = JSON.stringify([executable, '--version']);
  const standing = JSON.stringify([executable, 'login', 'status']);
  class NpmMachine extends RecordingBackendProbeEnvironment {
    override async run(argv: readonly string[]): Promise<CommandOutcome> {
      if (!argv.includes('install')) return super.run(argv);
      this.outcomes.set(version, recorded('codex-cli 9.9.11'));
      return recorded('installed');
    }
  }
  const environment = new NpmMachine();
  environment.executables.set('codex', executable);
  environment.real_paths.set(
    executable,
    '/synthetic/.local/lib/node_modules/@openai/codex/bin/codex.js',
  );
  environment.writable_prefixes.add('/synthetic/.local');
  environment.registry_versions.set('@openai/codex', '9.9.11');
  environment.outcomes.set(version, recorded('codex-cli 9.9.9'));
  environment.outcomes.set(standing, recorded('Not logged in', 1));
  const answers = async () => recorded_codex_catalog(true);
  let list: (signal?: AbortSignal) => Promise<CodexModelCatalog> = answers;
  const child_processes = new ChildProcesses();
  const failure = vi.fn();
  const machine_catalog = create_machine_catalog({
    child_processes,
    one_shot_children: new OneShotChildren(child_processes),
    environment,
    on_failure: failure,
    host: {
      drivers: [
        {
          driver_kind: codex,
          instance_id: codex,
          manifest: {
            ...BUILT_IN_MANIFESTS.find(({ driver_kind }) => driver_kind === 'codex')!.manifest,
            sign_in: { kind: 'command', arguments: [], link: /https:\/\/example\.test\/device/ },
          },
          host: { environment: process.env, home: root, executable: login },
          executor: {
            catalog: () => ({
              status: create_codex_status({
                read_login_standing: null,
                catalog: (_executable, signal) => list(signal),
              }),
            }),
          },
        },
      ],
    } as unknown as Parameters<typeof create_machine_catalog>[0]['host'],
  });
  const { body, database, relay, marked } = home_of(machine_catalog, codex);
  const control = async (operation: BackendRequest['operation']) =>
    (await body(machine_catalog.backend_result('control', { backend_key: codex, operation })))
      .backend_result;
  /** An app's read whose model list never comes. `during` runs while that read holds the card. */
  const cut_off = async (during = async () => {}) => {
    limits.length = 0;
    const asked = new Deferred<AbortSignal | undefined>();
    list = async (signal) => {
      asked.resolve(signal);
      return never(signal);
    };
    const reading = relay.snapshot(codex, { account_id: codex, refresh: true });
    const signal = await asked.promise;
    expect(limits.map(({ ms }) => ms)).toEqual([55_000]);
    const [limit] = limits;
    await during();
    list = answers;
    limit!.end();
    expect(signal!.aborted).toBe(true);
    return reading;
  };
  try {
    // An agent that hangs before its first card: the second list comes at once, still marked.
    const empty = await cut_off();
    expect(empty).toMatchObject({ available_models: [], models_complete: false });
    limits.length = 0;
    expect(await relay.snapshot(codex, { account_id: codex })).toEqual(empty);
    expect(limits).toEqual([]);
    expect(new BackendStateStore(database).read_card(codex, HOME_MACHINE_ID, codex)).toMatchObject({
      read_at: null,
      refresh_failure: { reason: expect.any(String) },
    });
    // Nobody read this agent yet, so Usage does not take it for one that is not installed.
    new BackendStateStore(database).keep_machine_capabilities(HOME_MACHINE_ID, codex, {
      can_sign_in: true,
      reports_allowance_usage: true,
    });
    expect(database.read((sql) => usage_covers_backend(sql, HOME_MACHINE_ID, codex, codex))).toBe(
      true,
    );

    // A forced refresh still asks at once.
    const good = await relay.snapshot(codex, { account_id: codex, refresh: true });
    expect(marked()).toBe(false);
    expect(good.available_models.length).toBeGreaterThan(0);
    expect(good.update_advisory).toMatchObject({ latest_version: '9.9.11' });

    // An update outside Regular Staff gave the agent a new version, and its first list is slow.
    environment.outcomes.set(version, recorded('codex-cli 9.9.10'));
    let behind!: Promise<{ model_list: { version: string } }>;
    const kept = await cut_off(async () => {
      behind = body(machine_catalog.read_result('behind', { backend_key: codex, refresh: true }));
      await vi.waitFor(() => expect(limits).toHaveLength(2));
    });
    expect(kept).toEqual(good);
    expect(marked()).toBe(true);
    // The read that waited behind it asks the agent itself. The old card is no answer.
    expect((await behind).model_list.version).toBe('9.9.10');
    expect(await cut_off()).toEqual(good);
    // The next ordinary read asks the agent again, also when its version did not change.
    const again = vi.fn(answers);
    list = again;
    const plain = { backend_key: codex, refresh: false };
    expect((await body(machine_catalog.read_result('plain', plain))).model_list.version).toBe(
      '9.9.10',
    );
    expect(again).toHaveBeenCalledOnce();

    // The person approves while a slow read holds the card, which still reads signed out.
    await control('sign_in_start');
    await cut_off(async () => {
      environment.outcomes.set(standing, recorded('Logged in using ChatGPT'));
      list = answers;
      writeFileSync(approved, '');
      // The sign-in's own 60 s starts when it asks for the card.
      await vi.waitFor(() => expect(limits.map(({ ms }) => ms)).toContain(60_000), 10_000);
    });
    await vi.waitFor(
      async () => expect((await control('sign_in_read')).sign_in.state).toBe('confirmed'),
      10_000,
    );

    // The read after the install is slow, and no app limit waits to end it.
    limits.length = 0;
    const entered = new Deferred<void>();
    const release = new Deferred<void>();
    list = async (signal) => {
      if (environment.outcomes.get(version)!.standard_output.endsWith('9.9.11')) {
        entered.resolve();
        await release.promise;
        signal?.throwIfAborted();
      }
      return answers();
    };
    const update = control('update_backend');
    await entered.promise;
    expect(limits).toEqual([]);
    release.resolve();
    expect(await update).toMatchObject({ outcome: 'succeeded', detail: 'Updated to 9.9.11.' });
    expect(failure).not.toHaveBeenCalled();
  } finally {
    for (const limit of limits) limit.end();
    const options = { deadline: performance.now() / 1000 + 5 };
    await relay.stop(options);
    await machine_catalog.stop(options);
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

const CUT_OFF_AGENTS = [
  ['grok_build', grok_build, 'grok 9.9.9 (test) [unified]'],
  ['kimi_code', kimi_code, '9.9.9'],
] as const;
async function cut_off_agent_read(...[kind, executor, banner]: (typeof CUT_OFF_AGENTS)[number]) {
  const limits = held_time_limits();
  const root = mkdtempSync(join(tmpdir(), 'cut-off-agent-'));
  const [log, held, pid] = ['log', 'held', 'pid'].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  const { manifest } = BUILT_IN_MANIFESTS.find(({ driver_kind }) => driver_kind === kind)!;
  const agent = join(root, 'agent.mjs');
  writeFileSync(
    agent,
    `${import_records}
const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] };
for await (const line of read_records(process.stdin)) {
  const { id, method } = JSON.parse(line);
  const result = method === 'initialize' ? { protocolVersion: 1 } : { sessionId: 's', configOptions: [model] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
`,
  );
  const executable = join(root, manifest.executable.name);
  /** A new file has no kept version verdict, so the next read checks the version again. */
  const install = () => {
    rmSync(executable, { force: true });
    writeFileSync(
      executable,
      `#!/bin/sh
echo "$1" >> ${log}
if [ -e ${held} ]; then echo $$ > ${pid}; exec sleep 600; fi
if [ "$1" = --version ]; then echo '${banner}'; exit; fi
exec ${process.execPath} ${agent}
`,
      { mode: 0o755 },
    );
  };
  install();
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set(manifest.executable.name, executable);
  // The card's own version read keeps no verdict, so discovery starts the check itself.
  environment.outcomes.set(JSON.stringify([executable, '--version']), recorded('build 9.9.9'));
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const backend = parse_backend_instance_id(kind);
  const machine_catalog = create_machine_catalog({
    child_processes,
    one_shot_children,
    environment,
    on_failure: vi.fn(),
    host: {
      drivers: [
        {
          driver_kind: kind,
          instance_id: backend,
          manifest,
          host: {
            environment: { PATH: process.env.PATH },
            home: root,
            executable,
            child_processes,
            one_shot_children,
          },
          executor,
        },
      ],
    } as unknown as Parameters<typeof create_machine_catalog>[0]['host'],
  });
  const { relay, marked } = home_of(machine_catalog, backend);
  const launches = () => {
    const seen = readFileSync(log, 'utf8').trim().split('\n');
    rmSync(log);
    return seen;
  };
  const cut_off = async () => {
    limits.length = 0;
    writeFileSync(held, '');
    const reading = relay.snapshot(backend, { account_id: backend, refresh: true });
    await vi.waitFor(() => expect(readFileSync(pid, 'utf8')).toMatch(/\n/), 10_000);
    const process_id = Number(readFileSync(pid, 'utf8'));
    limits.find(({ ms }) => ms === 55_000)!.end();
    const card = await reading;
    await vi.waitFor(() => expect(() => process.kill(process_id, 0)).toThrow('ESRCH'), 10_000);
    rmSync(pid);
    rmSync(held);
    return card;
  };
  const acp = manifest.executable.name === 'grok' ? 'agent' : 'acp';
  try {
    const good = await relay.snapshot(backend, { account_id: backend, refresh: true });
    expect(good.available_models.map(({ model_id }) => model_id)).toEqual(['m1']);
    expect(launches()).toEqual(['--version', acp]);

    install();
    expect(await cut_off()).toEqual(good);
    expect(marked()).toBe(true);
    expect(launches()).toEqual(['--version']);

    // The stopped check kept no verdict. The next read asks both again and clears the mark.
    expect(
      (await relay.snapshot(backend, { account_id: backend, refresh: true })).available_models,
    ).toEqual(good.available_models);
    expect(marked()).toBe(false);
    expect(launches()).toEqual(['--version', acp]);

    // The limit also stops an agent that started and never answers.
    expect((await cut_off()).available_models).toEqual(good.available_models);
    expect(marked()).toBe(true);
    expect(launches()).toEqual([acp]);
  } finally {
    for (const limit of limits) limit.end();
    const options = { deadline: performance.now() / 1000 + 5 };
    await relay.stop(options);
    await machine_catalog.stop(options);
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
}
// Risk: the version check of these two agents ran on after its card read was cut off, and an ACP
// launch could follow it. The case above has no agent process. Here a private executable blocks.
test('a cut-off Grok Build or Kimi Code read stops its process and launches no agent', async () => {
  for (const row of CUT_OFF_AGENTS)
    await cut_off_agent_read(...row).catch((cause: unknown) => {
      throw new Error(`${row[0]} failed`, { cause });
    });
});
