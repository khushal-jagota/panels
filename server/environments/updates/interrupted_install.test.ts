import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it, vi } from 'vitest';
import {
  createDatabaseFromSeed,
  createReadAccess,
  SEED_STATEMENT_QUERY,
} from '../../core/database/index.ts';
import { require_schema_revision } from '../../core/database/admission.ts';
import { BASELINE_SEED } from '../../core/database/schema_steps/testing/steps.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { restore_database_snapshot } from '../backup/restore.ts';
import { WriteAdmission, with_installer_lock } from '../write_admission.ts';
import { attempt_path, FileUpdateAttemptStore } from './attempts.ts';
import { read_home_trial } from './home_trial.ts';
import { move_served_folder, restore_served_folders } from './installer/folder_moves.ts';
import { install } from './installer/install.ts';
import { pin_existing, selected_sha } from './installer/selection.ts';
import {
  KILL_POINTS,
  KILLED_ATTEMPT,
  KILLED_FROM as FROM,
  KILLED_HEAD,
  KILLED_TO as TO,
  installed_unit,
  unit_of,
  write_memory,
} from './installer/testing/killed_install_main.ts';
import { recover_interrupted_install } from './interrupted_install.ts';
import { UpdateService } from './service.ts';
import type { UpdateServiceOptions } from './service.ts';
import { saved_attempt } from './testing/attempt.ts';

const ENTRY = fileURLToPath(new URL('./installer/testing/killed_install_main.ts', import.meta.url));
const marker = (root: string) => join(root, 'data/update-barrier.json');
const database = (root: string) => join(root, 'data/planner.db');
const record = (root: string) => JSON.parse(readFileSync(attempt_path(join(root, 'data')), 'utf8'));
const change_record = (root: string, change: object) =>
  writeFileSync(attempt_path(join(root, 'data')), JSON.stringify({ ...record(root), ...change }));

/**
 * The real installer in its own process, SIGKILLed at `point`: no abort handler, catch or
 * finally runs. It starts from what the server hands over: a pinned release, a staged
 * release, a database at the baseline, the marker and an attempt that requires a snapshot.
 */
async function killed_install(point: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'panels-killed-install-'));
  const data = join(root, 'data');
  for (const [folder, app_sha] of [
    ['app', FROM],
    ['.app-next-' + TO, TO],
  ] as const) {
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, 'manifest.json'), JSON.stringify({ app_sha }));
  }
  pin_existing(root, FROM);
  mkdirSync(join(data, 'update-installer-' + KILLED_ATTEMPT), { recursive: true });
  mkdirSync(dirname(installed_unit(root)), { recursive: true });
  writeFileSync(installed_unit(root), unit_of(root));
  createDatabaseFromSeed(database(root), BASELINE_SEED, () => {}).close();
  write_memory(data, 'live');
  const now = new Date().toISOString();
  writeFileSync(
    attempt_path(data),
    JSON.stringify(
      saved_attempt({
        attempt_id: KILLED_ATTEMPT,
        from_sha: FROM,
        to_sha: TO,
        backup: null,
        snapshot_required: true,
        steps: { installing: now, coordinator_registered: now },
      }),
    ),
  );
  new WriteAdmission(marker(root)).freeze(KILLED_ATTEMPT);
  const owner = new ChildProcesses();
  try {
    const child = owner.spawn(process.execPath, [ENTRY, root, point], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env },
    });
    await vi.waitFor(() => assert(existsSync(join(root, 'stopped')), point), {
      timeout: 20_000,
      interval: 20,
    });
    child.kill('SIGKILL');
  } finally {
    owner.seal();
    await owner.settled();
  }
  return root;
}
/** The app that the home selects has its own service file, and can open the database with its own data. */
function assert_app_fits_database(root: string, point: string): void {
  const app = selected_sha(root);
  if (app === FROM) assert.equal(readFileSync(installed_unit(root), 'utf8'), unit_of(root), point);
  require_schema_revision(
    database(root),
    app === FROM ? BASELINE_SEED.alembicRevision : KILLED_HEAD,
  );
  if (app !== FROM) return;
  const reader = createReadAccess(database(root));
  try {
    const statements = reader.read((sql) =>
      sql.all<{ sql: string }>(SEED_STATEMENT_QUERY).map((row) => row.sql),
    );
    assert.deepEqual(statements, BASELINE_SEED.statements, point);
  } finally {
    reader.close();
  }
}
const start_app = (root: string, app_sha = selected_sha(root)) =>
  recover_interrupted_install({
    database: database(root),
    app_root: join(root, 'app'),
    app_sha,
  });
/** The recovery part of the running home, with the gate that its start opened. */
function running_home(root: string) {
  const admission = new WriteAdmission(marker(root));
  const service = new UpdateService({
    write_admission: admission,
    attempts: new FileUpdateAttemptStore(attempt_path(join(root, 'data')), () => {}),
    current_root: root,
    database: database(root),
    current_app_sha: selected_sha(root),
    // It asks for the accounts that are signed in.
    runtime: { database: { read: () => [] } },
  } as unknown as UpdateServiceOptions);
  const recover = async () => {
    const released = await service.recover_orphaned_attempt(
      // As runtime.ts asks: a record that the home cannot read names no attempt.
      service.attempts.read()?.attempt_id ?? '',
      admission.generation,
    );
    if (released !== null) admission.remove(released);
  };
  return { admission, recover };
}
/** The operating system starts the home, and no installer comes back. */
async function repair_by_app_start(root: string, point: string): Promise<void> {
  for (let starts = 1; (await start_app(root)) === 'rolled_back'; starts++) assert(starts < 2);
  assert_app_fits_database(root, point);
  const { admission, recover } = running_home(root);
  // Machine contact proves a returned app. Without it, writes stay closed.
  const trial = read_home_trial(admission, selected_sha(root));
  if (trial !== null) {
    await recover();
    assert(admission.writes_closed, point);
    trial.replied('machine');
    trial.observed('machine');
  }
  await recover();
  assert(admission.writes_admitted, point);
}
/** The operating system starts the installer again. */
async function repair_by_installer(root: string, point: string, events: string[] = []) {
  const data = join(root, 'data');
  await install(
    {
      current_root: root,
      data_directory: data,
      database: database(root),
      attempt_id: KILLED_ATTEMPT,
      backup_directory: join(root, 'backups'),
      node_executable: process.execPath,
      service_unit: 'never-start.service',
      health_url: 'http://127.0.0.1:0',
      health_timeout_seconds: 1,
    },
    {
      async service(action) {
        events.push(action);
        if (action === 'start') assert_app_fits_database(root, point);
      },
      async restore(snapshot) {
        events.push('restore');
        restore_served_folders(database(root), KILLED_ATTEMPT);
        await restore_database_snapshot(snapshot, database(root), {
          live_stopped: true,
          failed_update: true,
        });
      },
      async healthy(sha) {
        return sha === selected_sha(root);
      },
      capture: () => assert.fail('a restarted installer captures nothing'),
      snapshot: () => assert.fail('a restarted installer takes no snapshot'),
      schema_steps: () => assert.fail('a restarted installer runs no schema step'),
      verify_snapshot: () => assert.fail('this attempt staged no copy'),
    },
    { stderr() {} },
    new AbortController().signal,
  );
  assert(new WriteAdmission(marker(root)).writes_admitted, point);
}
async function assert_reopens(root: string): Promise<void> {
  assert.equal(await start_app(root), 'none');
  const { admission, recover } = running_home(root);
  await recover();
  assert(admission.writes_admitted);
  assert.equal(record(root).state, 'failed');
}
async function each_of_four(items: readonly string[], work: (item: string) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

it('a kill at any step ends with an app that fits its database and with open writes', async () => {
  // Risk: a step that one repair path handles and the other does not. Real installer, real
  // SIGKILL, real schema steps, snapshot and restore. Each path repairs the same killed home.
  await each_of_four(KILL_POINTS, async (point) => {
    const root = await killed_install(point);
    const copy = root + '-copy';
    try {
      // Data goes back before the app, so the previous app never meets newer data.
      if (selected_sha(root) === FROM) assert_app_fits_database(root, point);
      cpSync(root, copy, { recursive: true, verbatimSymlinks: true });
      const kept = point === 'after:done';
      for (const repair of [repair_by_app_start, repair_by_installer]) {
        await repair(root, point);
        assert.equal(selected_sha(root), kept ? TO : FROM, point);
        assert_app_fits_database(root, point);
        assert(!existsSync(marker(root)), point);
        // Loss of power at any step leaves the live memory alone.
        const memory = join(root, 'data/memory');
        assert.equal(readFileSync(join(memory, 'copy/note.md'), 'utf8'), 'live', point);
        assert(!existsSync(join(memory, 'load-copy')), point);
        // A client reads the end of the update from its attempt.
        assert.equal(record(root).state, kept ? 'done' : 'failed', point);
        if (kept) assert.match(readFileSync(installed_unit(root), 'utf8'), /^Restart=always$/m);
        assert.equal(typeof record(root).detail, kept ? 'object' : 'string', point);
        // Neither path has more to do at the next start.
        const settled = JSON.stringify(record(root));
        assert.equal(await start_app(root), 'none', point);
        assert.equal(JSON.stringify(record(root)), settled, point);
        // The snapshot path is absolute, so the second repair runs in the same place.
        rmSync(root, { recursive: true, force: true });
        if (existsSync(copy)) renameSync(copy, root);
      }
    } finally {
      for (const path of [root, copy]) rmSync(path, { recursive: true, force: true });
    }
  });
}, 120_000);

it('a repair undoes moved folders, waits for a live installer and never repairs on facts that disagree', async () => {
  const root = await killed_install('before:service_started');
  try {
    const files = join(root, 'data/files');
    mkdirSync(join(files, 'prior-root/prior-manager'), { recursive: true });
    writeFileSync(join(files, 'prior-root/prior-manager/plan.md'), 'the prior artifact');
    const move = (from: string, to: string) =>
      move_served_folder(database(root), KILLED_ATTEMPT, from, to);
    move('prior-root', 'managers');
    move('managers/prior-manager', 'managers/m_replaced');

    await with_installer_lock(join(root, 'data'), KILLED_ATTEMPT, async () => {
      assert.equal(await start_app(root), 'none');
    });
    // The app does not start, and its backup and data stay for a manual repair.
    const { backup } = record(root);
    writeFileSync(marker(root), 'another-attempt\n');
    await assert.rejects(start_app(root), /manual repair: .* different attempt/);
    await assert.rejects(repair_by_installer(root, 'marker'), /different attempt/);
    assert.equal(readFileSync(marker(root), 'utf8').trim(), 'another-attempt');
    writeFileSync(marker(root), KILLED_ATTEMPT + '\n');
    change_record(root, { backup: null });
    await assert.rejects(start_app(root), /without a recorded database snapshot/);
    await assert.rejects(repair_by_installer(root, 'backup'), /without a recorded database/);
    change_record(root, { backup });
    // An installer from before the oldest supported release swapped plain folders.
    rmSync(join(root, 'app'));
    renameSync(join(root, '.release-' + TO), join(root, 'app'));
    await assert.rejects(start_app(root, TO), /selected release does not belong/);
    assert(existsSync(join(backup, 'database.sqlite')));
    pin_existing(root, TO);
    assert.equal(selected_sha(root), TO);
    require_schema_revision(database(root), KILLED_HEAD);
    assert.equal(record(root).state, 'installing');

    const events: string[] = [];
    await repair_by_installer(root, 'folders', events);
    assert.deepEqual(events, ['stop', 'restore', 'start']);
    assert.equal(
      readFileSync(join(files, 'prior-root/prior-manager/plan.md'), 'utf8'),
      'the prior artifact',
    );
    assert(!existsSync(join(files, 'managers')));

    // A server move holds this pause. The end of an update leaves it and its marker alone.
    writeFileSync(marker(root), KILLED_ATTEMPT + '\n');
    const { admission, recover } = running_home(root);
    admission.close('move', 'sealed', 'move-1');
    await recover();
    assert.equal(admission.reason, 'move');
    assert.equal(admission.state, 'sealed');
    assert.equal(readFileSync(marker(root), 'utf8').trim(), KILLED_ATTEMPT);

    // The record is valid JSON, but the running home cannot read it, so it can save no result.
    // Open writes here would leave an update without an end, and the next start would refuse.
    const { release } = record(root);
    change_record(root, { state: 'installing', steps: {}, release: undefined });
    const damaged = running_home(root);
    await damaged.recover();
    assert(damaged.admission.writes_closed);
    assert(existsSync(marker(root)));
    assert.equal(read_home_trial(damaged.admission, FROM), null);
    await assert.rejects(start_app(root), /update record is unreadable/);
    change_record(root, { release });
    await assert_reopens(root);
    // Damage in the record of an update that ended long ago does not stop a home.
    change_record(root, { release: undefined });
    assert.equal(await start_app(root), 'none');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
