import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDatabase } from '../../../server/core/database/index.ts';
import { seed_shipped_worker_types } from '../../../server/worker_types/shipped.ts';
import { remove_home_setup } from '../../../server/home_setup/data.ts';

export const REPO_ROOT = resolve(import.meta.dirname, '../../..');
export const FAKE_NOW = '2026-07-04T12:00:00';
export const WAIT_MS = 10_000;

export type JsonObject = Record<string, any>;

export type ServerHost = 'main' | 'test_host';

export interface ServerOptions {
  host?: ServerHost;
  fakeNow?: string;
  databaseName?: string;
  appRoot?: string;
  /** Settings of this server, such as a home that already trusts Tailscale. */
  environment?: Record<string, string>;
}

export interface ServerHandle {
  readonly entry: string;
  base: string;
  port: number;
  root: string;
  dbPath: string;
  logPath: string;
  environment: Record<string, string>;
  process: ChildProcess;
}

export function syntheticHomes(storage: string): Record<string, string> {
  const home = join(mkdtempSync(join(storage, 'synthetic-homes-')), 'home');
  const homes = {
    HOME: home,
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
  };
  for (const path of Object.values(homes)) mkdirSync(path, { recursive: true });
  return homes;
}

/** The folders of real logins. server/tests/test_paths.test.ts fails if an agent program is missing. */
const LOGIN_FOLDERS = new Set([
  'CLINE_DIR',
  'COPILOT_HOME',
  'FACTORY_HOME_OVERRIDE',
  'FX_HOME',
  'GEMINI_HOME',
  'GROK_HOME',
  'HERMES_HOME',
  'KILO_CONFIG_DIR',
  'KIMI_CODE_HOME',
  'LETTA_CONFIG_DIR',
  'MASTRA_APP_DATA_DIR',
  'OPENCODE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'QODER_CONFIG_DIR',
  'VIBE_HOME',
]);

/**
 * The CLI runs with this environment, so inherited settings would send test commands to a
 * live server.
 */
export function privateEnvironment(root: string): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !/^(PLAN_|PANELS_|REGULAR_STAFF_)/.test(entry[0]) &&
        !LOGIN_FOLDERS.has(entry[0]),
    ),
  );
  const directories = {
    REGULAR_STAFF_LOGS_DIR: join(root, 'logs'),
    REGULAR_STAFF_BACKUP_DIR: join(root, 'backups'),
    REGULAR_STAFF_WORKSPACE_ROOT: join(root, 'workspace'),
    REGULAR_STAFF_TICKET_SCRATCH_ROOT: join(root, 'tickets'),
  };
  for (const path of Object.values(directories)) mkdirSync(path, { recursive: true });
  writeFileSync(join(root, 'test-config.yaml'), '{}\n');
  return {
    ...inherited,
    ...directories,
    REGULAR_STAFF_CONFIG_PATH: join(root, 'test-config.yaml'),
    REGULAR_STAFF_DB_PATH: join(root, 'planning.db'),
    REGULAR_STAFF_CREDENTIAL_KEY_PATH: join(root, 'credential-key'),
    REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
    REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH: join(root, 'lifecycle-lease.json'),
    REGULAR_STAFF_TICKET_SCRATCH_DATABASE: join(root, 'planning.db'),
    REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:0',
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DISPATCH_ENABLED: 'false',
    REGULAR_STAFF_PORT: '0',
    ...syntheticHomes(root),
  };
}

async function loopbackListener(port = 0): Promise<Server> {
  const listener = createServer();
  await new Promise<void>((done, fail) => {
    listener.once('error', fail);
    listener.listen(port, '127.0.0.1', done);
  });
  return listener;
}

function listenerDescriptor(listener: Server): number {
  // Node exposes no public descriptor for a listening server. The child inherits this one
  // as fd 3, so the port is held from bind to the server's first accept.
  const fd = (listener as unknown as { _handle?: { fd?: number } })._handle?.fd;
  if (typeof fd !== 'number' || fd < 0) throw new Error('The test listener has no descriptor');
  return fd;
}

function logTail(path: string, lines = 40): string {
  try {
    return readFileSync(path, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '(no server log)';
  }
}

function spawnServer(entry: string, environment: Record<string, string>, logPath: string, listener: Server): ChildProcess {
  const log = openSync(logPath, 'a');
  try {
    return spawn(process.execPath, ['--import', './tests/e2e/support/parent.ts', entry], {
      cwd: REPO_ROOT,
      env: { ...environment, REGULAR_STAFF_SERVER_SUPERVISOR_PIPE_FD: '4' },
      stdio: ['ignore', log, log, listenerDescriptor(listener), 'pipe'],
    });
  } finally {
    closeSync(log);
    // The server holds the only other copy, so its exit closes the listener.
    listener.close();
  }
}

export async function startServer(options: ServerOptions = {}, compileCache?: string): Promise<ServerHandle> {
  const started = performance.now();
  // The server refuses test databases outside the OS temporary folder.
  const root = mkdtempSync(join(tmpdir(), 'panels-browser-'));
  const dbPath = join(root, options.databaseName ?? 'planning.db');
  const logPath = join(root, 'server.log');
  const environment = privateEnvironment(root);
  if (options.appRoot) environment.REGULAR_STAFF_APP_ROOT = options.appRoot;
  const childEnvironment = () => compileCache ? { ...environment, NODE_COMPILE_CACHE: compileCache } : environment;
  const created = spawnSync(
    process.execPath,
    [join(REPO_ROOT, 'server/installation/database_main.ts'), dbPath],
    { cwd: REPO_ROOT, env: childEnvironment(), encoding: 'utf8' },
  );
  if (created.status !== 0)
    throw new Error(`database_main.ts failed (${created.status}): ${created.stderr}`);
  // Each test starts in the open app. A home that trusts Tailscale refuses the request that ends the setup.
  remove_home_setup(dbPath);
  // A new home has no Worker types. The tests create Workers of the shipped ones.
  const database = createDatabase(dbPath);
  try {
    database.write((tx) => seed_shipped_worker_types(tx));
  } finally {
    database.close();
  }

  const socketDirectory = mkdtempSync(join(tmpdir(), 'ps-'));
  const listener = await loopbackListener();
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  const port = address.port;
  const base = `http://127.0.0.1:${port}`;
  Object.assign(environment, {
    REGULAR_STAFF_DB_PATH: dbPath,
    REGULAR_STAFF_PORT: String(port),
    REGULAR_STAFF_SERVER_URL: base,
    REGULAR_STAFF_SERVER_LISTENER_FD: '3',
    REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(socketDirectory, 'control.sock'),
    REGULAR_STAFF_FAKE_NOW: options.fakeNow ?? FAKE_NOW,
    ...options.environment,
  });
  const entry = join(REPO_ROOT, options.host === 'test_host' ? 'server/test_host.ts' : 'server/main.ts');
  const child = spawnServer(entry, childEnvironment(), logPath, listener);
  // The listener descriptor belongs to this child alone.
  const { REGULAR_STAFF_SERVER_LISTENER_FD: _listener, ...shared } = environment;
  const handle: ServerHandle = { entry, base, port, root, dbPath, logPath, environment: shared, process: child };
  try {
    // The request waits in the listener queue until the server accepts it, however long
    // boot takes. If the server exits first, the queued connection fails at once.
    let meta: Response;
    try {
      meta = await fetch(`${base}/api/meta`);
    } catch (error) {
      throw new Error(
        `The server (exit ${child.exitCode ?? child.signalCode}) closed its listener without answering /api/meta: ${error}\n--- server log tail ---\n${logTail(logPath)}`,
      );
    }
    if (meta.status !== 200) throw new Error(`/api/meta -> ${meta.status}: ${await meta.text()}`);
    if ((await meta.json()).test_mode !== true) throw new Error('The server is not in test mode');
    const page = await fetch(`${base}/`);
    if (page.status !== 200 || !(await page.text()).includes('data-svelte-app'))
      throw new Error('The server does not serve the built web app. Build web/ first.');
  } catch (error) {
    await stopServer(handle);
    throw error;
  }
  console.log(`E2E_SERVER_START ${root} seconds=${((performance.now() - started) / 1000).toFixed(3)}`);
  return handle;
}

export async function stopServer(handle: ServerHandle): Promise<void> {
  const child = handle.process;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(timer);
}

/** The same home at the same address, with a new server process, as after an update. */
export async function restartServer(handle: ServerHandle): Promise<void> {
  await stopServer(handle);
  const environment = { ...handle.environment, REGULAR_STAFF_SERVER_LISTENER_FD: '3' };
  handle.process = spawnServer(handle.entry, environment, handle.logPath, await loopbackListener(handle.port));
  const meta = await fetch(`${handle.base}/api/meta`);
  if (meta.status !== 200) throw new Error(`/api/meta after the restart -> ${meta.status}`);
}

export function serverLogTail(handle: ServerHandle, lines = 200): string {
  return logTail(handle.logPath, lines);
}
