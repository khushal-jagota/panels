import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { OWNER, type Principal } from '../core/contracts.ts';
import { createDatabase } from '../core/database/index.ts';
import { startServer, type StartedServer } from '../core/start.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { create_manager } from '../managers/data.ts';
import { create_source, submit_script } from '../measure_sources/actions.ts';
import { request_run } from '../measure_sources/run_actions.ts';
import * as watches from '../watches/data.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';

const STANDARD_PORT = 8767;
/** The command as a script runs it: with the environment that the script itself has. */
const command = resolve(import.meta.dirname, '../cli/main.ts');
const commands = `import { spawnSync } from 'node:child_process';
function check() {
  const cli = (...args) => spawnSync(process.execPath,[${JSON.stringify(command)}, ...args], {encoding:'utf8'});
  const list = cli('manager','list');
  const own = cli('recap','--message','Checking the home');
  // A role in the environment cannot give a Manager the permissions of The Boss.
  process.env.REGULAR_STAFF_ACTOR = process.env.PLAN_ACTOR = 'chief';
  const other = cli('recap','--message','This must fail');
  return list.stdout + list.stderr + own.stdout + own.stderr + (other.status === 1 ? 'refused' : 'unexpected');
}`;
const SCRIPT = `${commands}
export default async ({ wake }) => { await wake(check()); };`;

const servers = new Set<StartedServer>();
const folders: string[] = [];
const close = async (server: StartedServer) => {
  servers.delete(server);
  await server.close({ deadline: monotonic_seconds() + 5 });
};
afterEach(async () => {
  for (const server of servers) await close(server);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** An invented home with its own folder and one Manager that only it has. */
function invented_home(title: string) {
  const seeded = fixture();
  const clock = new TestClock('2026-10-14T12:00:00Z');
  seeded.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model) VALUES(1,'codex','sample-primary')",
    ),
  );
  const manager: Principal = {
    kind: 'manager',
    id: seeded.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id,
  };
  const folder = mkdtempSync(join(tmpdir(), 'home-'));
  folders.push(folder);
  const path = join(folder, 'planner.db');
  seeded.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'old-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'old-runtime')");
  });
  seeded.close(); // This puts all rows in the one file.
  copyFileSync(fixture_path(seeded), path);
  return { folder, path, manager, clock };
}
async function start(home: ReturnType<typeof invented_home>, port: number) {
  for (const [key, value] of Object.entries({
    REGULAR_STAFF_DB_PATH: home.path,
    REGULAR_STAFF_WORKSPACE_ROOT: home.folder,
    REGULAR_STAFF_PORT: String(port),
    REGULAR_STAFF_TEST_MODE: '0',
    REGULAR_STAFF_TICK_SECONDS: '1',
    REGULAR_STAFF_DISPATCH_ENABLED: 'true',
    REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(home.folder, 'dispatcher.lock'),
    REGULAR_STAFF_LOGS_DIR: join(home.folder, 'logs'),
    REGULAR_STAFF_BACKUP_DIR: join(home.folder, 'backups'),
    REGULAR_STAFF_CREDENTIAL_KEY_PATH: home.path + '.credential-key',
    REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(home.folder, 'control.sock'),
    REGULAR_STAFF_APP_ROOT: resolve(import.meta.dirname, '../..'),
  }))
    vi.stubEnv(key, value);
  const server = await startServer({ areaLoops: { measureSources: true } });
  servers.add(server);
  return server;
}
/** What the home's own timer makes of a test of this script. */
async function tested(home: ReturnType<typeof invented_home>) {
  const database = createDatabase(home.path);
  try {
    const now = () => Math.trunc(Date.now() / 1000);
    database.write((tx) => {
      watches.save(tx, home.manager, 'where', { text: SCRIPT, every_minutes: 1 }, now());
      watches.ask_for_test(tx, home.manager, 'where', null, now());
    });
    return await vi.waitFor(
      () => {
        const result = database.read((sql) => watches.show(sql, home.manager, 'where')).test!;
        expect(result.state).not.toBe('waiting');
        expect(result.state).not.toBe('running');
        return result;
      },
      { timeout: 30_000, interval: 200 },
    );
  } finally {
    database.close();
  }
}
/** Runs a chart update in the home, and gives what the command printed in its script. */
async function chart_printed(home: ReturnType<typeof invented_home>) {
  const database = createDatabase(home.path);
  const file = join(home.folder, 'chart.txt');
  rmSync(file, { force: true });
  const text = `${commands}
import { writeFileSync } from 'node:fs';
export default async () => { writeFileSync(${JSON.stringify(file)},check()); };`;
  try {
    const actor = { principal: OWNER, now: Math.trunc(Date.now() / 1000) };
    database.write((tx) => {
      const source = create_source(
        tx,
        {
          name: 'Invented chart',
          scope: { project_id: 'project_vylo', account: 'invented' },
          responsible: home.manager,
        },
        actor,
      );
      const saved = submit_script(
        tx,
        source.id,
        { text, expected_revision: source.source_revision },
        actor,
      );
      request_run(tx, source.id, {
        ...actor,
        mode: 'test',
        history: null,
        expected_script_revision: saved.active_script!.revision,
      });
    });
    return await vi.waitFor(() => readFileSync(file, 'utf8'), { timeout: 30_000, interval: 200 });
  } finally {
    database.close();
  }
}
const taken = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = createServer()
      .once('error', () => done(true))
      .listen(port, '127.0.0.1', () => probe.close(() => done(false)));
  });

// Risk: a script of one home reads or changes another home on the same computer. Only two real
// servers prove that the running home gives its address to the scripts that it starts.
// A computer with a home of its own has the standard address taken. CI does not.
test(
  'a script reaches its own home, also when another home has the standard address',
  { timeout: 90_000 },
  async () => {
    const standard = invented_home('Standard home store');
    const second = invented_home('Second home store');
    if (process.env.CI || !(await taken(STANDARD_PORT))) await start(standard, STANDARD_PORT);
    const reads_its_own = async () => {
      const result = await tested(second);
      expect(result).toMatchObject({
        state: 'passed',
        would: { note: expect.stringContaining('Second home store') },
      });
      expect(result).toMatchObject({
        would: { note: expect.stringMatching(/recap written\s*refused/) },
      });
      expect(JSON.stringify(result)).not.toContain('Standard home store');
    };
    const server = await start(second, 0);
    await reads_its_own();
    expect(await chart_printed(second)).toMatch(/Second home store[\s\S]*recap written\s*refused/);
    // The next start has another port, and the script is the same.
    await close(server);
    vi.stubEnv('REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER', 'tailscale');
    vi.stubEnv('REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN', 'user@example.test');
    vi.stubEnv('REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN', 'https://home.example.test');
    await start(second, 0);
    await reads_its_own();
    expect(await chart_printed(second)).toMatch(/Second home store[\s\S]*recap written\s*refused/);
  },
);
