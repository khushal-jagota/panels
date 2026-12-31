// Start one private test-host server from a checkout on a fresh database, run the iPhone
// probe against it, then stop that exact server process by its PID.
// Mirrors tests/e2e/support/server.ts (private homes, inherited loopback listener, test mode).
// Usage: node run_probe_server.mjs <checkout_root> <probe.mjs> <out.json> [seed.mjs]
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { finish_home_setup } from '../../server/environments/release/testing/finish_home_setup.ts';

const [checkout, probe, out, seed] = process.argv.slice(2).map((p) => resolve(p));
const root = mkdtempSync(join(tmpdir(), 'panels-ios-probe-'));
const home = join(root, 'home');
const dirs = {
  REGULAR_STAFF_LOGS_DIR: join(root, 'logs'),
  REGULAR_STAFF_BACKUP_DIR: join(root, 'backups'),
  REGULAR_STAFF_WORKSPACE_ROOT: join(root, 'workspace'),
  REGULAR_STAFF_TICKET_SCRATCH_ROOT: join(root, 'tickets'),
};
for (const p of [...Object.values(dirs), home, join(home, '.codex'), join(home, '.claude')])
  mkdirSync(p, { recursive: true });
writeFileSync(join(root, 'test-config.yaml'), '{}\n');
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^(PLAN_|PANELS_|REGULAR_STAFF_)/.test(k)),
);
const dbPath = join(root, 'planning.db');
const env = {
  ...inherited,
  ...dirs,
  HOME: home,
  CODEX_HOME: join(home, '.codex'),
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  REGULAR_STAFF_CONFIG_PATH: join(root, 'test-config.yaml'),
  REGULAR_STAFF_DB_PATH: dbPath,
  REGULAR_STAFF_CREDENTIAL_KEY_PATH: join(root, 'credential-key'),
  REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
  REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH: join(root, 'lifecycle-lease.json'),
  REGULAR_STAFF_TICKET_SCRATCH_DATABASE: dbPath,
  REGULAR_STAFF_TEST_MODE: '1',
  REGULAR_STAFF_DISPATCH_ENABLED: 'false',
};
const created = spawnSync(process.execPath, [join(checkout, 'server/installation/database_main.ts'), dbPath], {
  cwd: checkout,
  env,
  encoding: 'utf8',
});
if (created.status !== 0) {
  rmSync(root, { recursive: true });
  throw new Error(`database_main.ts failed: ${created.stderr}`);
}
// The probes create Tickets of the shipped types. A new home has none, but an older checkout still brings them.
const typed = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const [checkout, dbPath] = process.argv.slice(1);
  const { createDatabase } = await import(checkout + '/server/core/database/index.ts');
  const { seed_shipped_worker_types } = await import(checkout + '/server/worker_types/shipped.ts');
  const db = createDatabase(dbPath);
  try {
    db.write((tx) => { if (!tx.get('SELECT 1 FROM worker_types LIMIT 1')) seed_shipped_worker_types(tx); });
  } finally { db.close(); }
`, resolve(checkout), dbPath], { cwd: checkout, env, encoding: 'utf8' });
if (typed.status !== 0) {
  rmSync(root, { recursive: true });
  throw new Error(`the shipped types failed: ${typed.stderr}`);
}
if (seed) {
  const seeded = spawnSync(process.execPath, [seed, checkout, dbPath], { cwd: checkout, env, encoding: 'utf8' });
  if (seeded.status !== 0) {
    rmSync(root, { recursive: true });
    throw new Error(`probe fixture failed: ${seeded.stderr}`);
  }
}

const listener = createServer();
await new Promise((ok, fail) => (listener.once('error', fail), listener.listen(0, '127.0.0.1', ok)));
const port = listener.address().port;
const base = `http://127.0.0.1:${port}`;
const socketDir = mkdtempSync(join(tmpdir(), 'ps-'));
Object.assign(env, {
  REGULAR_STAFF_PORT: String(port),
  REGULAR_STAFF_SERVER_URL: base,
  REGULAR_STAFF_SERVER_LISTENER_FD: '3',
  REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(socketDir, 'control.sock'),
});
const logPath = join(root, 'server.log');
const log = openSync(logPath, 'w');
const child = spawn(process.execPath, [join(checkout, 'server/test_host.ts')], {
  cwd: checkout,
  env,
  stdio: ['ignore', log, log, listener._handle.fd],
});
closeSync(log);
listener.close();
console.log(`SERVER_START pid=${child.pid} port=${port} root=${root} checkout=${checkout}`);
let exit = 0;
try {
  const meta = await fetch(`${base}/api/meta`, { signal: AbortSignal.timeout(15000) });
  const body = await meta.json();
  if (meta.status !== 200 || body.test_mode !== true) throw new Error('The server is not in test mode');
  await finish_home_setup(base);
  const run = spawnSync(process.execPath, [probe, base, out], { encoding: 'utf8' });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  exit = run.status ?? 1;
} catch (error) {
  console.error(error, '\n--- server log ---\n', readFileSync(logPath, 'utf8').split('\n').slice(-40).join('\n'));
  exit = 1;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((ok) => child.once('exit', ok));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
  }
  rmSync(root, { recursive: true });
  rmSync(socketDir, { recursive: true });
  console.log(`SERVER_STOP pid=${child.pid} code=${child.exitCode} signal=${child.signalCode} temporary_state_removed=true`);
}
process.exit(exit);
