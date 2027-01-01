import { test, expect, vi } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ScriptedChild } from '../../../conversation/testing/scripted_child.ts';
import { text_message_content } from '../../../conversation/message_content.ts';
import { load_claude_sdk } from '../../../drivers/claude/runtime/sdk.ts';
import * as compatibility from '../../../conversation/backends/cli_compatibility.ts';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervision from '../../../worker_supervision/composition.ts';
import { BackendCommands } from '../../../conversation/snapshot/commands.ts';
import { MachineHostService } from './service.ts';
import { production_bindings } from './entry.ts';
import type { MachineHostBindings, MachineHostContext, MachineInvocation } from './contracts.ts';
import { MachineHttpClient } from '../transport/http.ts';
import { executor_link_server_folders } from '../transport/executor_link.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import { ExecutorPaths } from '../configuration.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import { request } from '../ipc_client.ts';
import { decode_json, decode_value, encode_bounded, parse_identity } from '../../protocol.ts';
import { Deferred } from '../../../core/deferred.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { CanonicalReader } from '../storage/journal_contracts.ts';
import { read_canonical_body } from '../mailbox/poll.ts';
import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';
import { credential_path } from '../../credential_file.ts';
import { ShutdownDeadlineExceeded } from '../../../lifecycle/contracts.ts';
import { remove_gbrain_helper } from '../../imessage/gbrain_helper.ts';

vi.mock('../../imessage/gbrain_helper.ts', () => ({ remove_gbrain_helper: vi.fn(async () => {}) }));
vi.mock('../../imessage/machine.ts', async (original) => ({
  ...(await original<typeof import('../../imessage/machine.ts')>()),
  messages_app: () => 'Helper.app',
  clean_message_files: async () => {},
}));

async function check_probe_isolation(service: MachineHostService, root: string) {
  const reference = {
    executor_incarnation: 'fixture',
    child_id: 'worker',
    conversation_id: 'work',
  };
  const worker = await service.runner.native_children.start(
    reference,
    {
      canonical_skill_snapshot: {
        required_skill_names: ['panels', 'panels-worker'],
        sources: ['panels', 'panels-worker'].map((skill_name) => ({
          skill_name,
          source_text: `---\nname: ${skill_name}\ndescription: Test skill\n---\nTest.`,
        })),
      },
      resolved_start: {
        conversation_id: reference.conversation_id,
        backend_key: 'codex',
        model: 'sample',
        reasoning_effort: null,
        access: 'full',
        workspace_folder: root,
        workspace_path_policy: 'absolute',
        role_materials: {
          role_text: '',
          identity_environment_variables: [['PLAN_TICKET_ID', 't_one']],
        },
      },
      vendor_session_cursor: null,
    },
    () => {},
  );
  assert.ok(worker.native instanceof ScriptedChild);
  const token = { conversation_id: reference.conversation_id, turn_number: 1 };
  const prompt = text_message_content('keep working');
  await worker.native.write_prompt(token, prompt, {
    mode: 'send_now',
    sender_label: 'User',
    sender_content: prompt,
    selection_change: null,
  });

  const probe = Object.assign(new EventEmitter(), {
    pid: 424242,
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const compatible = vi.spyOn(compatibility, 'ensure_cli_compatible').mockResolvedValue(undefined);
  const spawn = vi.spyOn(service.one_shot_children, 'spawn').mockReturnValue(probe as never);
  const kill = vi
    .spyOn(process, 'kill')
    .mockReturnValueOnce(true)
    .mockImplementation(() => {
      throw Object.assign(new Error('private fixture detail'), { code: 'EPERM' });
    });
  const answer = {
    initializationResult: async () => ({ models: [{ value: 'sample' }] }),
    close() {},
  };
  const query = vi
    .spyOn(await load_claude_sdk(), 'query')
    .mockReturnValue(answer as never)
    .mockImplementationOnce((options) => {
      options.options!.spawnClaudeCodeProcess!({ command: 'claude', args: [] } as never);
      return answer as never;
    });
  const warn = vi.spyOn(console, 'warn');
  const exit = vi.spyOn(service, 'request_exit');
  async function refresh(backend_key = 'claude') {
    const result = await service.catalog.read_result('refresh', {
      backend_key,
      refresh: true,
    });
    try {
      return decode_json(await read_canonical_body(await result.open()), 'CommandResult')
        .model_list;
    } finally {
      await result.close();
    }
  }
  try {
    expect(await refresh()).toBeNull();
    expect(kill).toHaveBeenCalledWith(-probe.pid, 'SIGKILL');
    expect(warn).toHaveBeenCalledWith(
      'Model probe cleanup failed',
      'claude',
      'SIGKILL_EXIT_TIMEOUT',
    );
    // A second driver can still answer without retrying Claude's cleanup.
    expect(await refresh('letta')).toMatchObject({ backend_key: 'letta', installed: false });
    expect(kill).toHaveBeenCalledTimes(1);
    expect(await refresh()).toBeNull();
    expect(warn).toHaveBeenCalledWith('Model probe cleanup failed', 'claude', 'EPERM');
    expect(query).toHaveBeenCalledOnce();
    expect(service.runner.admission_stopped).toBe(false);
    expect((await worker.native.inspect()).token).toEqual(token);
    probe.emit('exit', null, 'SIGKILL');
    expect(await refresh()).toMatchObject({ available_models: [{ model_id: 'sample' }] });
    expect(probe.stdout.destroyed && probe.stderr.destroyed && probe.stdin.destroyed).toBe(true);
    expect(kill.mock.calls).toEqual([
      [-probe.pid, 'SIGKILL'],
      [-probe.pid, 'SIGKILL'],
    ]);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    // Even a failed assertion must retire the fake process before real signals resume.
    if (!probe.stdout.destroyed) probe.emit('exit', null, 'SIGKILL');
    compatible.mockRestore();
    kill.mockRestore();
    spawn.mockRestore();
    query.mockRestore();
    warn.mockRestore();
    exit.mockRestore();
  }
}

test('probe cleanup leaves a Worker active, then quiesce cancels discovery and joins HTTP before root reuse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-host-'));
  const environment = {
    ...process.env,
    HOME: join(root, 'home'),
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  for (const home of [environment.HOME, environment.CODEX_HOME, environment.CLAUDE_CONFIG_DIR])
    await mkdir(join(home, 'skills'), { recursive: true });
  const configuration = {
    paths: new ExecutorPaths(join(root, 'state')),
    revision: 'synthetic',
    executor_id: 'synthetic',
    panels_server_url: 'https://127.0.0.1:9',
    runtime: { child: true, ready_path: null, handoff_path: null },
  };
  const drivers = await load_executor_drivers();
  const production = production_bindings(configuration, environment, drivers);
  const poll_reply = decode_value(
    {
      commands: [
        {
          command_sequence: 1,
          command_id: 'catalog',
          created_at_vps_ms: 1700000000000,
          child_command: null,
          model_list_request: { backend_key: 'codex', refresh: true },
        },
      ],
    },
    'MailboxPollReply',
  );
  const reported = new Deferred<void>(),
    catalog_entered = new Deferred<void>(),
    credential_entered = new Deferred<void>(),
    credential_release = new Deferred<void>();
  const manager_questions: (readonly string[])[] = [];
  const own_folder = join(configuration.paths.managers, 'm_gone');
  await mkdir(own_folder, { recursive: true });
  let catalog_outcome: unknown;
  let http_closed = false,
    catalog_cancelled = false,
    probes = 0;
  let invocation!: MachineInvocation, context!: MachineHostContext;
  class ScriptedClient extends MachineHttpClient {
    private polled = false;
    override async use_saved_credential(path: string) {
      expect(path).toBe(credential_path(configuration.paths.root));
      credential_entered.resolve();
      await credential_release.promise;
    }
    override async report_worker_setup() {}
    async lease() {
      assert.equal(http_closed, false);
      return decode_value(
        {
          accepted_at_vps_ms: 1700000000000,
          away_after_seconds: 25,
          mailbox_high_sequence: 1,
          update: { schema_version: 1, target: null, prefetch: null },
        },
        'LeaseReply',
      );
    }
    override async deleted_manager_ids(ids: readonly string[]) {
      manager_questions.push(ids);
      return ids;
    }
    override async workspace_states() {
      assert.equal(http_closed, false);
      return { states: [], at_vps_ms: 1700000000000 };
    }
    async poll_commands(_after: number, _hold: number, signal: AbortSignal) {
      assert.equal(http_closed, false);
      signal.throwIfAborted();
      if (!this.polled) {
        this.polled = true;
        return encode_bounded(poll_reply, 'MailboxPollReply');
      }
      return await new Promise<Uint8Array>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    }
    async report_outcomes(body: CanonicalReader) {
      assert.equal(http_closed, false);
      const report = decode_json(await read_canonical_body(body), 'CommandOutcomeReport');
      assert.equal(report.outcomes.length, 1);
      assert.equal(report.outcomes[0]!.command_id, 'catalog');
      catalog_outcome = report.outcomes[0]!.model_list;
      reported.resolve();
      return { recorded: ['catalog'], rejected: [] };
    }
    async stop(options: { deadline: number }) {
      try {
        await super.stop(options);
      } finally {
        await super.settled();
        http_closed = true;
      }
    }
  }
  const exiting = vi.fn();
  const bindings: MachineHostBindings = {
    exiting,
    client: (url, executor, who, options) =>
      new ScriptedClient(url, executor, parse_identity(who), options),
    adapters(owners) {
      invocation = owners;
      const adapters = create_machine_adapter_host({
        ...owners,
        executor_root: configuration.paths.root,
        drivers,
        panels_server_url: configuration.panels_server_url,
        environment,
        executable_path: () => null,
      });
      return {
        ...adapters,
        factory:
          () =>
          ({ event_sink }) =>
            new ScriptedChild(event_sink),
      };
    },
    catalog(adapters, owners, on_failure) {
      assert.equal(owners.child_processes, invocation.child_processes);
      assert.equal(owners.one_shot_children, invocation.one_shot_children);
      return create_machine_catalog({
        host: adapters,
        ...owners,
        on_failure,
        environment: {
          executable_path: (name) => (name === 'letta' ? null : '/synthetic/' + name),
          real_path: (path) => path,
          user_local_npm_prefix: () => join(root, 'npm'),
          prefix_is_owned_and_writable: () => false,
          latest_released_version: async () => null,
          async run(argv, options) {
            if (argv[0] === '/synthetic/claude')
              return { exit_code: 0, standard_output: '2.1.326', standard_error: '' };
            if (argv[1] === '--version')
              return { exit_code: 0, standard_output: 'codex 1.0.0', standard_error: '' };
            assert.deepEqual(argv, ['/synthetic/codex', 'login', 'status']);
            probes++;
            const signal = options!.signal!;
            signal.throwIfAborted();
            catalog_entered.resolve();
            return new Promise((resolve) =>
              signal.addEventListener(
                'abort',
                () => {
                  catalog_cancelled = true;
                  resolve({ exit_code: 0, standard_output: '', standard_error: '' });
                },
                { once: true },
              ),
            );
          },
        },
      });
    },
    updates(value) {
      context = value;
      return production.updates(value);
    },
  };
  const runtime = vi.spyOn(supervision, 'create_worker_supervision_runtime');
  let service: MachineHostService | undefined;
  const options = () => ({ deadline: performance.now() / 1000 + 10 });
  try {
    service = await MachineHostService.open(configuration, bindings, options());
    expect(context.identity.protocol_version).toBe(PROTOCOL_VERSION);
    const client_identity = context.client.headers['X-Regular-Staff-Client'];
    expect(JSON.parse(client_identity!)).toEqual({
      kind: 'machine',
      device_id: configuration.executor_id,
      failure_records_version: 1,
      version: context.identity.application_revision,
      protocol_version: context.identity.protocol_version,
      outbox_format: context.identity.spool_format_version,
    });
    expect(context.client.authentication_headers()['X-Regular-Staff-Client']).toBe(client_identity);
    expect(context.identity.supports_work_moves).toBe(true);
    expect(invocation.child_processes).toBe(service.child_processes);
    expect(invocation.one_shot_children).toBe(service.one_shot_children);
    expect(context.outbox).toBe(service.outbox);
    expect(context.update_files).not.toBe(service.files);
    const native_probe = vi.spyOn(service.child_processes, 'spawn');
    const gateway_start = vi.spyOn(service.gateway, 'start'),
      mailbox_start = vi.spyOn(service.mailbox, 'start'),
      update_start = vi.spyOn(service.updates, 'start').mockImplementationOnce(() => {}),
      sender_start = vi.spyOn(service.sender, 'start'),
      lease_start = vi.spyOn(service.lease, 'start');
    const starting = service.start();
    await credential_entered.promise;
    expect([
      gateway_start.mock.calls.length,
      mailbox_start.mock.calls.length,
      update_start.mock.calls.length,
      sender_start.mock.calls.length,
      lease_start.mock.calls.length,
    ]).toEqual([0, 0, 0, 0, 0]);
    credential_release.resolve();
    await starting;
    // The version before reads with GBrain Helper. Until the update holds, that version can come back.
    expect(remove_gbrain_helper).not.toHaveBeenCalled();
    update_start.mock.calls[0]![0]!();
    expect(remove_gbrain_helper).toHaveBeenCalledOnce();
    await observe_shutdown(
      catalog_entered.promise,
      options(),
      'Catalog login probe did not start.',
    );
    // The home is on another machine here, so this machine removes its own folder.
    await vi.waitFor(() => expect(existsSync(own_folder)).toBe(false));
    expect(manager_questions).toEqual([['m_gone'], ['m_gone']]);
    await check_probe_isolation(service, root);
    expect(catalog_cancelled).toBe(false);
    const quiescence = await request(
      'quiesce',
      { exit_when_ready: false },
      { ...environment, REGULAR_STAFF_EXECUTOR_ROOT: service.configuration.paths.root },
    );
    expect(quiescence.error).toBeNull();
    await observe_shutdown(
      reported.promise,
      options(),
      'Cancelled catalog result was not reported.',
    );
    expect(catalog_outcome).toBeNull();
    expect(catalog_cancelled).toBe(true);
    expect(probes).toBe(1);
    const commands = runtime.mock.calls[0]![0].one_shot_children;
    const cleanup = service.worker_supervision.operation(() =>
      new BackendCommands(commands).run([process.execPath, '--version'], { timeout_seconds: 5 }),
    );
    const stop = service.stop({ deadline: performance.now() / 1000 });
    expect(service.one_shot_children.signal.aborted).toBe(true);
    // The program learns of its end at once. It must not depend on a cleanup that hangs.
    service.request_exit(4);
    expect(exiting).toHaveBeenCalledExactlyOnceWith(4);
    await Promise.all([
      expect(stop).rejects.toBeInstanceOf(ShutdownDeadlineExceeded),
      expect(cleanup).resolves.toMatchObject({ exit_code: 0 }),
    ]);
    await service.settled();
    expect(commands.signal.aborted).toBe(true);
    expect(native_probe).not.toHaveBeenCalled();
    expect(http_closed).toBe(true);
    const replacement = await MachineHostService.open(service.configuration, bindings, options());
    await replacement.stop(options());
    await replacement.settled();

    // On the local link of the home, the same folders are the home's own.
    const link = join(root, 'server/data/executor-link/server.sock');
    const served = new ExecutorPaths(configuration.paths.root, executor_link_server_folders(link));
    const served_folder = join(served.managers, 'm_gone');
    await mkdir(served_folder, { recursive: true });
    const on_link = await MachineHostService.open(
      { ...configuration, paths: served, panels_server_url: link },
      bindings,
      options(),
    );
    try {
      await on_link.lease['options'].deleted_manager_folders.cleanup(new AbortController().signal);
      expect(manager_questions).toHaveLength(2);
      expect(existsSync(served_folder)).toBe(true);
    } finally {
      await on_link.stop(options());
      await on_link.settled();
    }
  } finally {
    runtime.mockRestore();
    credential_release.resolve();
    if (service) {
      await service.stop(options()).catch(() => {});
      await service.settled().catch(() => {});
    }
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
