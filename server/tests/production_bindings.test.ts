import { afterEach, expect, test, vi } from 'vitest';
import { dirname, join, resolve } from 'node:path';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, fixture_path } from './ticket_fixture.ts';
import type { StartedServer } from '../core/start.ts';
import { acquireRuntimeOwnership } from '../core/locks/index.ts';
import * as snapshot from '../conversation/snapshot/composition.ts';
import { default_production_dependencies } from '../lifecycle/production_bindings.ts';
import { start_production_server } from '../lifecycle/production.ts';
import * as installation from '../environments/updates/installation.ts';
import * as mac_composition from '../environments/updates/machine/composition.ts';
import { MemoryFolder } from '../memory/folder.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

function private_production_environment(
  database: ReturnType<typeof fixture>,
  root = dirname(fixture_path(database)),
  app_root = resolve(import.meta.dirname, '../..'),
) {
  const path = fixture_path(database),
    bin = join(root, 'private-agent-bin');
  mkdirSync(bin, { recursive: true });
  const claude_path = join(root, 'external-claude');
  for (const home of ['home', 'codex', 'claude']) mkdirSync(join(root, home), { recursive: true });
  for (const [key, value] of Object.entries({
    HOME: join(root, 'home'),
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    PLAN_DB_PATH: path,
    PLAN_CONFIG_PATH: join(root, 'absent-config.yaml'),
    PLAN_WORKSPACE_ROOT: root,
    PLAN_PORT: '0',
    PLAN_SERVER_URL: 'http://127.0.0.1:0',
    PLAN_TEST_MODE: '1',
    PLAN_DISPATCH_ENABLED: 'false',
    PLAN_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
    PLAN_LOGS_DIR: join(root, 'logs'),
    PLAN_BACKUP_DIR: join(root, 'backups'),
    PLAN_CREDENTIAL_KEY_PATH: join(root, 'credential.key'),
    PLAN_SERVER_CONTROL_SOCKET: join(root, 'control.sock'),
    PLAN_SERVER_LIFECYCLE_LEASE_PATH: join(root, 'lifecycle.lock'),
    PLAN_CLAUDE_EXECUTABLE: claude_path,
    PATH: bin,
    PLAN_APP_ROOT: app_root,
  }))
    vi.stubEnv(key, value);
  vi.stubEnv('PLAN_SERVER_LISTENER_FD', undefined);
  vi.stubEnv('PLAN_TICKET_SCRATCH_ROOT', undefined);
  vi.stubEnv('PLAN_TICKET_SCRATCH_DATABASE', undefined);
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'old-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'old-runtime')");
  });
  return { path, root, claude_path };
}

test('default production startup binds the real installer and environment runtime to its invocation', async () => {
  const began = performance.now(),
    database = fixture(),
    path = fixture_path(database);
  const root = join(dirname(path), 'default-production'),
    application_root = join(root, 'app');
  mkdirSync(application_root, { recursive: true });
  private_production_environment(database, root, application_root);
  // Hidden means off, also in a home where all of the memory is saved as "on".
  vi.stubEnv('PLAN_SHOW_SELF_IMPROVING_STAFF', undefined);
  const memory = new MemoryFolder(path);
  const model = { backend_key: 'claude', model_id: null } as never;
  memory.write_choices({
    ...{
      enabled: true,
      only_my_taste: false,
      suggests_claims: true,
      publish_skills: false,
      publish_advisor: false,
      setup_step: null,
    },
    ...{ notes_model: model, memory_model: model, days_between_nights: 1, time_zone: 'UTC' },
    ...{ brings_at_start: true, brings_with_messages: true },
  });
  memory.change_state({ on_since: 1, next_night: '2026-01-01' });
  // A package that names its programs. A download would leave them in the folder of the memory.
  mkdirSync(join(application_root, 'server/memory'), { recursive: true });
  copyFileSync(
    new URL('../memory/release.json', import.meta.url),
    join(application_root, 'server/memory/release.json'),
  );
  writeFileSync(join(application_root, 'manifest.json'), '{}');
  const saved = () =>
    readdirSync(memory.root, { recursive: true, encoding: 'utf8' }).map((name) => {
      const { mtimeMs, ino } = statSync(join(memory.root, name));
      return [name, mtimeMs, ino];
    });
  const saved_before = saved();
  vi.stubEnv('PLAN_APP_SHA', undefined);
  vi.stubEnv('PLAN_UPDATE_REPOSITORY', undefined);
  vi.stubEnv('PLAN_UPDATE_TOKEN_FILE', undefined);
  const installer = vi.spyOn(installation, 'create_installer_operations');
  const mac = vi.spyOn(mac_composition, 'create_machine_update_composition');
  const backend = vi.spyOn(snapshot, 'create_backend_runtime');
  const stop: StopOptions = { deadline: performance.now() / 1000 + 30 };
  let server: StartedServer | undefined;
  try {
    server = await start_production_server(default_production_dependencies());
    expect(server.address).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
    const health = await fetch(`${server.address}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ready: true, app_sha: null });
    for (const part of ['', '/commands', '/sources', '/tokens'])
      expect((await fetch(`${server.address}/api/memory${part}`)).status).toBe(404);
    const updates = await fetch(server.address + '/api/updates');
    expect(updates.status).toBe(200);
    expect(await updates.json()).not.toHaveProperty('mac_details');
    const machine_health = await fetch(server.address + '/api/executor/health');
    expect(machine_health.status).toBe(200);
    expect(await machine_health.json()).toMatchObject({ connection_state: 'disconnected' });
    expect(installer).toHaveBeenCalledTimes(1);
    expect(mac).toHaveBeenCalledTimes(1);
    expect(backend).not.toHaveBeenCalled();
    const inputs = installer.mock.calls[0]![0];
    const [mac_context] = mac.mock.calls[0]!;
    expect(inputs).toMatchObject({
      application_root: realpathSync(application_root),
    });
    expect(inputs.child_processes).toBe(mac_context.child_processes);
    expect(inputs.signal).toBe(mac_context.signal);
    expect(inputs.signal.aborted).toBe(false);
    expect(() => acquireRuntimeOwnership(path)).toThrow('ConversationRuntimeAlreadyOwned');
    await server.close(stop);
    await server.shutdown_settled;
    expect(inputs.signal.aborted).toBe(true);
    expect(server.shutdown_state.kind).toBe('closed');
    const successor = acquireRuntimeOwnership(path);
    successor.close();
    expect(saved()).toEqual(saved_before);
  } finally {
    await server?.close(stop).catch(() => {});
    rmSync(memory.root, { recursive: true });
    console.info(
      'DEFAULT_PRODUCTION_COMPOSITION',
      JSON.stringify({ milliseconds: performance.now() - began }),
    );
  }
});
