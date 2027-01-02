import { claude_cloud_driver } from '../../drivers/claude_cloud/driver.ts';
import { AgentProgramUpdates, program_targets } from './agent_programs.ts';
import type { BackendHttpRuntime } from '../../conversation/snapshot/contracts.ts';
import type { BackendRequest } from '../../executor/wire.generated.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ConversationSystem } from '../../conversation/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { FileUpdateAttemptStore } from './attempts.ts';
import { SUPPORTED_UPDATE_SCHEMA_FLOOR } from './configuration.ts';
import { UpdateProviderUnavailable } from './contracts.ts';
import type { MachineUpdateState, PublishedUpdate } from './contracts.ts';
import { GitHubUpdateProvider } from './provider.ts';
import { RESTARTED_DETAIL, UpdateService, staged_app_path } from './service.ts';
import { create_release_staging } from './staging.ts';
import { UntrustedRelease } from '../release/source.ts';
import { press_deadline_seconds } from './logic/install_deadline.ts';
import { attempt_body } from './routes.ts';
import { release_page_view } from './release_page.ts';
import { WriteAdmission, with_installer_lock } from '../write_admission.ts';

test('a newer offer retains machine failure and recomputes interruption at the press', async () => {
  const root = mkdtempSync(join(tmpdir(), 'update-impact-'));
  const machine: MachineUpdateState = {
    attempt_id: 'retained-machine-attempt',
    machine_id: '11111111-1111-4111-8111-111111111111',
    name: 'Linux',
    platform: 'linux',
    present: false,
    build_id: 'a'.repeat(64),
    target_build_id: 'b'.repeat(64),
    changed: true,
    state: 'failed',
    request_id: 'old-machine-request',
    detail: 'Failed',
    can_retry: true,
  };
  const release: PublishedUpdate = {
    artifact_source: 'github-release',
    publication_run_id: 1,
    artifact_id: 1,
    proof_artifact_id: 2,
    manifest: {
      app_sha: 'b'.repeat(40),
      source_digest: 'c'.repeat(64),
      artifact_digest: 'd'.repeat(64),
      runtime_contract: null,
    },
    archive_sha256: 'e'.repeat(64),
    schema_floor: '',
    expires_at: null,
    mac: null,
  };
  const interrupted = vi.fn().mockReturnValue(['First agent']);
  const attempts = new FileUpdateAttemptStore(join(root, 'attempt.json'), () => {});
  let now = 10_000;
  const provider = new GitHubUpdateProvider('owner/repo', null);
  const available = vi
    .spyOn(provider, 'available')
    .mockRejectedValueOnce(new UpdateProviderUnavailable('catalog unavailable'))
    .mockRejectedValueOnce(new UntrustedRelease('The release failed its trust check.'))
    .mockResolvedValue(null);
  const admission = new WriteAdmission(join(root, 'barrier'));
  const emit = vi.fn();
  const prepare = vi.fn(() => []);
  const stage = vi.fn().mockResolvedValue(root);
  const first_snapshot = join(root, '.backup-staged-first');
  const stage_snapshot = vi.fn(async () => {
    mkdirSync(first_snapshot);
    return first_snapshot;
  });
  const service = new UpdateService({
    write_admission: admission,
    provider,
    now: () => now,
    attempts,
    runtime: {
      database: {
        read: (work: (sql: unknown) => unknown) =>
          work({
            get: (sql: string) =>
              sql.includes('is_home=1') ? { machine_id: HOME_MACHINE_ID } : undefined,
          }),
        write: () => {},
      } as unknown as Database,
      conversation: () =>
        ({
          write_admission: admission,
          workspace_activity: () => 'busy',
          update_interrupted_work: interrupted,
        }) as unknown as ConversationSystem,
      assert_database_owned: () => {},
    },
    changes: { emit },
    current_root: root,
    database: join(root, 'db'),
    backup_directory: root,
    current_app_sha: 'a'.repeat(40),
    health_url: '',
    service_unit: '',
    staging: { stage },
    installer: {
      node_schema_steps_pending: () => false,
      stage_snapshot,
      prepare,
      launch: async () => {},
      has_ended: async () => false,
    },
    machine_updates: {
      machine_states: (offer) => [
        {
          ...machine,
          attempt_id: offer ? null : machine.attempt_id,
          request_id: offer ? null : machine.request_id,
          state: offer ? 'available' : 'failed',
          can_retry: !offer,
        },
      ],
      retry_machine: () => {},
      prepare: async () => {},
    },
  });
  vi.spyOn(service as unknown as { launch(): void }, 'launch').mockImplementation(() => {});
  try {
    service.start();
    expect(service.status()).toMatchObject({ writes_admitted: true, write_pause_reason: null });
    admission.close('update', 'sends_closed');
    expect(service.status()).toMatchObject({
      writes_admitted: false,
      write_pause_reason: 'update',
    });
    admission.reopen('update');
    admission.close('move', 'sealed', 'move');
    expect(service.status()).toMatchObject({ writes_admitted: false, write_pause_reason: 'move' });
    admission.reopen('move', 'move');
    expect(service.status()).toMatchObject({ writes_admitted: true, write_pause_reason: null });
    expect(service.status()).toMatchObject({
      state: 'not_checked',
      allowed_actions: [],
    });
    await expect(service.prefetch()).rejects.toThrow('catalog unavailable');
    // Risk: one missed answer of GitHub shows as a problem, or a lasting one never shows.
    expect(service.status()).toMatchObject({ state: 'not_checked', detail: null });
    now += 899;
    service.status();
    await Promise.resolve();
    expect(available).toHaveBeenCalledTimes(1);
    now += 1;
    service.status();
    await Promise.resolve();
    expect(available).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(service.status()).toMatchObject({
        state: 'check_unavailable',
        detail: 'The release failed its trust check. No update installs until this is corrected.',
      }),
    );
    // An owner whose last update failed must also see why no newer release comes.
    const read = vi.spyOn(attempts, 'read').mockReturnValue({
      state: 'failed',
      detail: 'The previous version is back.',
    } as ReturnType<typeof attempts.read>);
    expect(service.status()).toMatchObject({
      state: 'failed',
      detail:
        'The previous version is back. The release failed its trust check. No update installs until this is corrected.',
    });
    read.mockRestore();
    await service.prefetch();
    expect(service.status().state).toBe('up_to_date');
    available.mockRejectedValue(new UpdateProviderUnavailable('GitHub refused'));
    for (const [seconds, state] of [
      [0, 'up_to_date'],
      [3 * 60 * 60 - 1, 'up_to_date'],
      [1, 'check_unavailable'],
    ] as const) {
      now += seconds;
      await expect(service.prefetch()).rejects.toThrow('GitHub refused');
      expect(service.status().state).toBe(state);
    }
    // Risk: the offer stays after staging deleted its files for a newer release that fails.
    const waiting = {
      ...release,
      manifest: {
        ...release.manifest,
        runtime_contract: {} as PublishedUpdate['manifest']['runtime_contract'],
      },
    };
    writeFileSync(join(root, 'db'), '');
    available.mockResolvedValue(waiting);
    await service.prefetch();
    expect(service.status().available?.manifest.app_sha).toBe('b'.repeat(40));
    await vi.waitFor(() => expect(existsSync(first_snapshot)).toBe(true));
    available.mockResolvedValue({
      ...waiting,
      manifest: { ...waiting.manifest, app_sha: 'f'.repeat(40) },
    });
    emit.mockClear();
    stage.mockImplementationOnce(async () => {
      expect(service.status().available).toBeNull();
      expect(emit).toHaveBeenCalledOnce();
      throw new UpdateProviderUnavailable('download failed');
    });
    await expect(service.prefetch()).rejects.toThrow('download failed');
    expect(service.status()).toMatchObject({ state: 'up_to_date', available: null });
    await vi.waitFor(() => expect(existsSync(first_snapshot)).toBe(false));
    available.mockResolvedValue(null);
    await service.prefetch();
    vi.spyOn(service, 'ready_release').mockReturnValue(release);
    const offered = service.status();
    expect(offered).toMatchObject({
      state: 'available',
      allowed_actions: ['update'],
    });
    expect(offered.machines[0]).toMatchObject({
      state: 'failed',
      can_retry: true,
      request_id: 'old-machine-request',
    });
    expect(offered.available_machines[0]?.state).toBe('available');
    expect(offered.detail).toBe('You have 1 agent working.');
    expect(offered.interruption.agents).toEqual(['First agent']);
    expect(interrupted).toHaveBeenLastCalledWith([HOME_MACHINE_ID, machine.machine_id]);
    interrupted.mockReturnValue(['Agent that started after the offer']);
    const iphone = {
      kind: 'ios' as const,
      device_id: 'owner-iphone',
      version: '0.0.3816',
      build: 9,
    };
    const pressed = service.install(release.manifest.app_sha, iphone);
    // A page that loses the server during preparation shows Updating only while the status
    // carries a deadline, so the press sets one.
    expect(Date.parse(pressed.deadline_at!)).toBe((now + press_deadline_seconds(0)) * 1000);
    expect(pressed.extra.agent_programs).toEqual([{ machine_id: machine.machine_id }]);
    expect(attempt_body(pressed).interruption).toEqual({
      stops_agents: true,
      agents: ['Agent that started after the offer'],
      machine_ids: [HOME_MACHINE_ID, machine.machine_id],
    });
    // Risk: the take-over names the wrong step or counts from the wrong time.
    expect(attempt_body(pressed)).toMatchObject({ started_at: pressed.created_at, step: 'backup' });
    const installing = { ...pressed, state: 'installing' as const };
    expect(attempt_body(installing).step).toBe('starting');
    const stopped = {
      ...installing,
      steps: {
        ...pressed.steps,
        installer_started: pressed.created_at,
        service_stopped: pressed.created_at,
      },
    };
    expect(attempt_body(stopped).step).toBe('restarting');
    expect(attempt_body({ ...stopped, state: 'done' }).step).toBeNull();
    // Risk: a Mac app cannot act on a press from another device.
    expect(attempt_body(pressed).confirmation).toEqual({
      client: { kind: 'ios', device_id: 'owner-iphone', version: '0.0.3816' },
      mac: true,
      expires_at: new Date((now + 24 * 60 * 60) * 1000).toISOString().replace('.000Z', '+00:00'),
      machines: [{ machine_id: machine.machine_id, target_build_id: machine.target_build_id }],
      minimum_bridge_version: null,
    });
    const browser = { kind: 'browser' as const, device_id: 'owner-browser', version: 'web' };
    expect(attempt_body(service.install(release.manifest.app_sha, browser))).toMatchObject({
      attempt_id: pressed.attempt_id,
      confirmation: { client: { kind: 'ios', device_id: 'owner-iphone' } },
    });
    expect(attempt_body({ ...pressed, extra: {} }).confirmation).toBeNull();
    attempts.change(pressed.attempt_id, new Set(['preparing']), (current) => ({
      ...current,
      state: 'failed',
    }));
    admission.reopen('update');
    // A restart can admit writes while the old installer still needs this journal.
    await with_installer_lock(root, pressed.attempt_id, async () => {
      expect(() => service.retry(pressed.attempt_id, browser)).toThrow('previous installer');
      expect(attempts.read()?.attempt_id).toBe(pressed.attempt_id);
    });
    const retried = service.retry(pressed.attempt_id, browser);
    expect(retried.attempt_id).not.toBe(pressed.attempt_id);
    expect(attempt_body(retried).confirmation?.client).toEqual({
      kind: 'browser',
      device_id: 'owner-browser',
      version: 'web',
    });

    // Risk: a press while GitHub answers loses its files, because the real staging deletes every
    // other release than the one that it gets.
    attempts.change(retried.attempt_id, new Set(['preparing']), (current) => ({
      ...current,
      state: 'failed',
    }));
    admission.reopen('update');
    vi.mocked(service.ready_release).mockRestore();
    const files = staged_app_path(root, 'b'.repeat(40));
    stage.mockImplementationOnce(async () => {
      mkdirSync(files);
      return files;
    });
    // The saved attempt is read back, so its release needs a full runtime contract.
    const pressed_release = {
      ...release,
      schema_floor: SUPPORTED_UPDATE_SCHEMA_FLOOR,
      manifest: {
        ...release.manifest,
        runtime_contract: {
          version: 2 as const,
          system: 'linux' as const,
          architecture: 'x86_64' as const,
          node_major: 22,
          minimum_node_version: '22.18.0',
          inventory_sha256: 'c'.repeat(64),
          platforms: [],
          cpu_features: [],
          external_libraries: [],
          external_executables: [],
        },
      },
    } as unknown as PublishedUpdate;
    available.mockResolvedValue(pressed_release);
    await service.prefetch();
    const real = create_release_staging(
      new ChildProcesses(),
      new AbortController().signal,
      async () => {},
    );
    stage.mockImplementation(real.stage);
    vi.spyOn(provider, 'download_artifact').mockRejectedValue(new Error('no download'));
    let answer!: (release: PublishedUpdate) => void;
    available.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const check = service.prefetch().catch(() => {});
    await vi.waitFor(() => expect(answer).toBeDefined());
    const second = service.install('b'.repeat(40), browser);
    answer({
      ...pressed_release,
      manifest: { ...pressed_release.manifest, app_sha: 'f'.repeat(40) },
    });
    await check;
    expect(existsSync(files)).toBe(true);
    expect(attempts.read()).toMatchObject({ attempt_id: second.attempt_id, state: 'preparing' });
    expect(admission.admits('send')).toBe(true);
    await service.stop({ deadline: performance.now() + 30_000 });
    service.start();
    expect(attempts.read()).toMatchObject({ state: 'failed', detail: RESTARTED_DETAIL });
    expect(admission.admits('send')).toBe(true);

    // Risk: the old app stops although the memory has no programs for the new one, a press holds
    // back messages for a whole download, or choices that nobody can read count as "off".
    const whole = Buffer.from('programs');
    let answers = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => answers.promise);
    vi.stubGlobal('fetch', fetch);
    mkdirSync(join(files, 'server/memory'), { recursive: true });
    const system = `${process.platform}-${process.arch}`;
    const sha256 = createHash('sha256').update(whole).digest('hex');
    const programs = {
      address: 'https://files.test',
      files: { [system]: { name: 'programs', sha256, bytes: whole.length } },
    };
    writeFileSync(
      join(files, 'server/memory/release.json'),
      JSON.stringify({ programs, gbrain: { version: 'new' } }),
    );
    mkdirSync(join(root, 'memory'));
    const choose = (choices: string) => writeFileSync(join(root, 'memory/choices.json'), choices);
    const refuses = (words: string | RegExp) => {
      expect(() => service.retry(second.attempt_id, browser)).toThrow(words);
      expect(admission.writes_admitted).toBe(true);
      expect(attempts.read()).toMatchObject({ attempt_id: second.attempt_id, state: 'failed' });
    };
    /** The next answers of the public address, and the end of this download. */
    const answer_with = async (settle: (one: typeof answers) => void) => {
      settle(answers);
      const { work } = service as unknown as { work: Set<Promise<void>> };
      await Promise.all(work);
      answers = Promise.withResolvers();
    };
    choose('{');
    refuses('nothing changed');
    choose('{"enabled":true}');
    available.mockResolvedValue(pressed_release);
    await service.prefetch();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    refuses(/still downloading.*changed. Update again/);
    refuses('still downloading');
    await answer_with((one) => one.reject(new TypeError('fetch failed')));
    for (const wait of [60, 120, 240]) {
      fetch.mockClear();
      now += wait - 1;
      await service.prefetch();
      expect(fetch).not.toHaveBeenCalled();
      now += 1;
      await service.prefetch();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      await answer_with((one) => one.reject(new TypeError('fetch failed')));
    }
    // A press does not wait for the next try. After a damaged file only a press tries again.
    refuses('The last try failed');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await answer_with((one) => one.resolve(new Response('Programs')));
    now += 24 * 60 * 60;
    await service.prefetch();
    expect(fetch).toHaveBeenCalledTimes(2);
    refuses(/damaged.*downloads it again/);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    await answer_with((one) => one.resolve(new Response(whole)));
    await service.prefetch();
    const { incarnation, launch_installer } = service as unknown as {
      incarnation: number;
      launch_installer(incarnation: number): Promise<void>;
    };
    const third = service.retry(second.attempt_id, browser);
    writeFileSync(join(root, 'memory/packed-programs', `${sha256}.tar.zst`), 'Programs');
    await launch_installer.call(service, incarnation);
    expect(attempts.read()).toMatchObject({
      attempt_id: third.attempt_id,
      state: 'failed',
      detail: expect.stringMatching(/^The programs that the memory needs.*nothing changed/),
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(prepare).not.toHaveBeenCalled();
    // Risk: the card of the release comes back after a restart, or a new update keeps the old mark.
    const page = { release: '2', line: 'Calmer reviews.' };
    const waits = (app_sha = third.to_sha) =>
      release_page_view(page, new FileUpdateAttemptStore(attempts.path, () => {}).read(), app_sha)!
        .waits;
    expect(() => service.release_page_seen(third.attempt_id)).toThrow();
    expect(waits()).toBe(false);
    attempts.change(third.attempt_id, new Set(['failed']), (current) => ({
      ...current,
      state: 'done',
    }));
    expect([waits(), waits('f'.repeat(40))]).toEqual([true, false]);
    service.release_page_seen(third.attempt_id);
    expect(waits()).toBe(false);
    const current = { ...machine, state: 'current' as const, changed: false, present: true };
    const away = { ...current, machine_id: 'away', present: false };
    const machines = [current, away];
    attempts.create({
      ...third,
      attempt_id: 'next',
      state: 'done',
      extra: { agent_programs: program_targets(machines) },
    });
    expect(waits()).toBe(true);
    await check_programs(attempts, machines);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await service.stop({ deadline: performance.now() + 30_000 });
    rmSync(root, { recursive: true, force: true });
  }
});

// A single-tool update cannot prove that a repeat, a restart or one failure leaves other computers alone.
async function check_programs(attempts: FileUpdateAttemptStore, machines: MachineUpdateState[]) {
  const calls: string[] = [],
    refreshed: string[] = [];
  const runtime = {
    database: { read: () => [] },
    backend_ids: ['first', 'second', 'missing', 'claude_cloud'],
    driver_of: (key: string) => (key === 'claude_cloud' ? claude_cloud_driver : null),
    machine_catalog: (id: string) => ({
      async snapshot(key: string, options: { after_change?: boolean }) {
        if (options.after_change) refreshed.push(id + key);
        return {
          installed: key !== 'missing',
          update_advisory: {
            update_command: ['stand-in'],
            latest_version: null,
            update_available: false,
          },
        };
      },
    }),
    machine_backends: (id: string) => ({
      available: true,
      async request(request: BackendRequest) {
        const name = id + request.backend_key;
        const fail = calls.length === 0;
        calls.push(name);
        return {
          outcome: fail ? 'failed' : 'succeeded',
          detail: 'The disk is full.',
          ...(fail ? {} : { person_copy: 'The terminal copy is old.' }),
          output_tail: 'private output',
        };
      },
    }),
  } as unknown as BackendHttpRuntime;
  const accepted = attempts.read()!;
  const signal = new AbortController().signal;
  const work: Promise<void>[] = [];
  let updates = new AgentProgramUpdates(attempts, runtime);
  const check = (attempt = attempts.read()!, sha = accepted.to_sha) =>
    updates.advance(
      attempt,
      sha,
      () => machines,
      signal,
      (task) => work.push(task),
    );
  check({ ...accepted, state: 'installing' });
  check(accepted, accepted.from_sha);
  machines[0].state = 'updating';
  check();
  expect(work).toHaveLength(0);
  machines[0].state = 'current';
  check();
  check();
  await Promise.all(work);
  const report = updates.report(attempts.read(), machines);
  expect(report.map((m) => m.state)).toEqual(['done', 'away']);
  // Risk: the reason is lost, or an agent without its own program looks like a program to update.
  expect(report[0].programs.map((p) => [p.backend_key, p.state, p.step])).toEqual([
    ['first', 'failed', 'The disk is full.'],
    ['second', 'updated', 'The terminal copy is old.'],
  ]);
  expect(JSON.stringify(report)).not.toContain('private output');
  const id = machines[0].machine_id;
  expect(refreshed).toEqual([id + 'second']);
  const retry = report[0].programs[0].retry_id!;
  updates.retry(accepted.attempt_id, retry);
  expect(JSON.stringify(attempts.read())).not.toContain('The disk is full.');
  expect(() => updates.retry(accepted.attempt_id, retry)).toThrow();
  check();
  await Promise.all(work);
  expect(calls).toEqual([id + 'first', id + 'second', id + 'first']);
  updates = new AgentProgramUpdates(new FileUpdateAttemptStore(attempts.path, () => {}), runtime);
  machines[1].present = true;
  check();
  await Promise.all(work);
  expect(calls.slice(3)).toEqual(['awayfirst', 'awaysecond']);
  expect(attempts.read()?.state).toBe('done');
  expect(check()).toBe(false);
}
