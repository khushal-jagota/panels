import { update_home_command } from '../../../installation/commands.ts';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import BetterSqlite3 from 'better-sqlite3';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it, vi } from 'vitest';
import {
  applySchemaSteps,
  createDatabase,
  createDatabaseFromSeed,
  createReadAccess,
  SEED_STATEMENT_QUERY,
} from '../../../core/database/index.ts';
import { SCHEMA_STEPS } from '../../../core/database/schema_steps/contracts.ts';
import { require_upgrade_assertions } from './testing/upgrade_assertions.ts';
import {
  check_upgraded_home,
  manager_preparation,
  check_saved_files,
  prepare_legacy_home,
  populate_home,
  release_seeds,
} from './testing/release_homes.ts';
import {
  application_schema_seed,
  require_schema_revision,
} from '../../../core/database/admission.ts';
import {
  BASELINE_SEED,
  TEST_SCHEMA_STEPS,
  rebuild_step,
} from '../../../core/database/schema_steps/testing/steps.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { register_test_root } from '../../../core/test_paths.ts';
import { create_database_backup, stage_database_copy } from '../../backup/capture.ts';
import { restore_database_snapshot } from '../../backup/restore.ts';
import { WriteAdmission } from '../../write_admission.ts';
import { BACKUP_ALARM_INTENT, raise_backup_integrity_alarm } from '../../backup/integrity_alarm.ts';
import type { NotificationIntent } from '../../../notifications/contracts.ts';
import { resolve } from '../logic/experience.ts';
import type { UpdateAttempt } from '../contracts.ts';
import { create_installer_effects, InstallFailed } from './commands.ts';
import { SERVICE_COMMAND_TIMEOUT_SECONDS } from './configuration.ts';
import { install } from './install.ts';
import { correct_service_files, restore_service_files } from './service_files.ts';
import { unit_of } from './testing/killed_install_main.ts';
import {
  home_jobs,
  unit_directory,
  unit_environment,
} from '../../../installation/service_definition.ts';
import { InstallationRecord } from './record.ts';
import { saved_attempt } from '../testing/attempt.ts';
import { move_served_folder } from './folder_moves.ts';
import { pin_existing, release_path } from './selection.ts';
import type { InstallerEffects, InstallerRequest } from './contracts.ts';

const SNAPSHOT_INTEGRITY_FAILURE_REASON = 'The previous release rejected its snapshot';
const FROM = 'a'.repeat(40),
  TO = 'b'.repeat(40);

/** The safety tests' layout: an installed app, a staged app, and an attempt waiting to install. */
function installation(prefix: string, backup: string | null, pinned = true) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const data = join(root, 'data');
  mkdirSync(data);
  mkdirSync(join(root, 'app'));
  mkdirSync(join(root, '.app-next-' + TO));
  writeFileSync(join(root, 'app/manifest.json'), JSON.stringify({ app_sha: FROM }));
  writeFileSync(join(root, '.app-next-' + TO, 'manifest.json'), JSON.stringify({ app_sha: TO }));
  const request: InstallerRequest = {
    current_root: root,
    database: join(data, 'planner.db'),
    data_directory: data,
    backup_directory: join(root, 'backups'),
    attempt_id: 'schema-steps',
    node_executable: process.execPath,
    service_unit: 'never-start.service',
    health_url: 'http://127.0.0.1:0',
    health_timeout_seconds: 1,
  };
  const attempt = (snapshot: string | null, snapshot_required = false) =>
    writeFileSync(
      join(data, 'update-attempt.json'),
      JSON.stringify(
        saved_attempt({
          attempt_id: 'schema-steps',
          from_sha: FROM,
          to_sha: TO,
          backup: snapshot,
          snapshot_required,
        }),
      ),
    );
  attempt(backup);
  // The serving home pins its release and writes the marker before it launches the installer.
  if (pinned) pin_existing(root, FROM);
  new WriteAdmission(join(data, 'update-barrier.json')).freeze('schema-steps');
  return { root, request, attempt };
}
function installed_sha(root: string): unknown {
  return JSON.parse(readFileSync(join(root, 'app/manifest.json'), 'utf8')).app_sha;
}
/** One push device, and an index whose stored definition no longer matches its entries. */
function damage_with_push_device(path: string): void {
  const connection = new BetterSqlite3(path);
  try {
    connection.exec(`
      INSERT INTO notification_web_push_identity VALUES (1, 'private', 'public', 0);
      INSERT INTO notification_push_subscriptions (subscription_id, endpoint, p256dh, auth, created_at, updated_at, disabled_at)
        VALUES ('device', 'https://push.invalid/device', 'key', 'auth', 0, 0, NULL);
      CREATE TABLE damaged (x TEXT, y TEXT);
      CREATE INDEX damaged_x ON damaged(x);
      INSERT INTO damaged VALUES ('x1', 'y1'), ('x2', 'y2');`);
    connection.unsafeMode(true);
    connection.pragma('writable_schema = ON');
    connection
      .prepare(
        "UPDATE sqlite_schema SET sql = 'CREATE INDEX damaged_x ON damaged(y)' WHERE name = 'damaged_x'",
      )
      .run();
  } finally {
    connection.close();
  }
}
function record(root: string) {
  return JSON.parse(readFileSync(join(root, 'data/update-attempt.json'), 'utf8'));
}

it('steps run after the swap and before start', async () => {
  // The wrong order would step a database under a running app. Scripted effects only.
  for (const backup of [null, '/scripted/snapshot']) {
    const { root, request } = installation('panels-schema-step-order-', backup);
    const events: unknown[] = [];
    try {
      const code = await install(
        request,
        {
          async service(action) {
            events.push(action);
          },
          async capture() {
            events.push('capture');
            return { kind: 'returned', returncode: 0 };
          },
          async snapshot() {
            assert.fail('this attempt requires no snapshot');
          },
          async schema_steps(descriptor, backup_taken) {
            events.push(['schema_steps', installed_sha(root), typeof descriptor, backup_taken]);
          },
          async verify_snapshot() {
            throw new Error('this attempt staged no copy');
          },
          async restore() {
            assert.fail('a healthy install restores nothing');
          },
          async healthy(sha) {
            events.push(['healthy', sha]);
            return true;
          },
        },
        { stderr() {} },
        new AbortController().signal,
      );
      assert.equal(code, 0);
      assert.deepEqual(events, [
        'stop',
        'capture',
        ['schema_steps', TO, 'number', backup !== null],
        'start',
        ['healthy', TO],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it('a staged copy is caught up in the window and retention runs after health', async () => {
  // Retention must not delay the start or turn a healthy update into a failure.
  const { root, request } = installation('panels-schema-step-staged-', null);
  createDatabaseFromSeed(request.database, BASELINE_SEED, () => {}).close();
  const staged = await stage_database_copy(request.database, request.backup_directory);
  const raw = JSON.parse(readFileSync(join(root, 'data/update-attempt.json'), 'utf8'));
  writeFileSync(
    join(root, 'data/update-attempt.json'),
    JSON.stringify({ ...raw, snapshot_required: true, staged_snapshot: staged }),
  );
  const events: unknown[] = [];
  try {
    const code = await install(
      request,
      {
        async service(action) {
          events.push(action);
        },
        async capture() {
          return { kind: 'returned', returncode: 0 };
        },
        async snapshot(deployed_revision, _descriptor, staged_copy) {
          events.push(['snapshot', deployed_revision, staged_copy]);
          new InstallationRecord(request).snapshot_taken('/scripted/snapshot');
        },
        async verify_snapshot(snapshot, deployed_revision) {
          events.push(['verify_snapshot', snapshot, deployed_revision, record(root).state]);
          throw new Error('the retention child did not finish');
        },
        async schema_steps() {
          events.push('schema_steps');
        },
        async restore() {
          assert.fail('a healthy install restores nothing');
        },
        async healthy(sha) {
          events.push(['healthy', sha]);
          return true;
        },
      },
      { stderr() {} },
      new AbortController().signal,
    );
    assert.equal(code, 0);
    assert.deepEqual(events, [
      'stop',
      ['snapshot', FROM, staged],
      'schema_steps',
      'start',
      ['healthy', TO],
      ['verify_snapshot', '/scripted/snapshot', FROM, 'done'],
    ]);
    assert.equal(record(root).state, 'done');
    assert.equal(typeof record(root).steps.snapshot_late_work_failed, 'string');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('a failing step restores the backup before the previous app starts', async () => {
  // A step failure must reach roll_back with no start of either app before the restore.
  const { root, request } = installation('panels-schema-step-failure-', '/scripted/snapshot');
  const events: unknown[] = [];
  try {
    const code = await install(
      request,
      {
        async service(action) {
          events.push(action);
        },
        async capture() {
          return { kind: 'returned', returncode: 0 };
        },
        async snapshot() {
          assert.fail('this attempt requires no snapshot');
        },
        async schema_steps() {
          events.push('schema_steps');
          throw new Error('scripted schema step failure');
        },
        async verify_snapshot() {
          throw new Error('this attempt staged no copy');
        },
        async restore(snapshot) {
          events.push(['restore', snapshot, installed_sha(root)]);
        },
        async healthy(sha) {
          events.push(['healthy', sha]);
          return true;
        },
      },
      { stderr() {} },
      new AbortController().signal,
    );
    assert.equal(code, 1);
    assert.deepEqual(events, [
      'stop',
      'schema_steps',
      'stop',
      // Still the new app: a kill before the renames leaves it for its startup recovery.
      ['restore', '/scripted/snapshot', TO],
      'start',
      ['healthy', FROM],
    ]);
    assert.match(record(root).detail, /scripted schema step failure/);
    assert.match(record(root).detail, /went back to the previous version and its data/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('a failed snapshot leaves the app unchanged and starts it again', async () => {
  // The service is already stopped when the snapshot runs. A failure there must not
  // leave Regular Staff down, swap the app, or restore anything.
  const { root, request, attempt } = installation('panels-snapshot-failure-', null);
  try {
    createDatabaseFromSeed(request.database, BASELINE_SEED, () => {}).close();
    // The space can shrink after the press. The installer looks again while the home still runs.
    attempt(null, true);
    const never = async () => assert.fail('too little space changes nothing');
    const low = vi
      .spyOn(fs, 'statfs')
      .mockImplementation((async () => ({ bsize: 4096n, bavail: 100n })) as never);
    syncBuiltinESMExports();
    try {
      const effects = { service: never, capture: never, snapshot: never, schema_steps: never };
      assert.equal(
        await install(
          request,
          { ...effects, verify_snapshot: never, restore: never, healthy: never },
          { stderr() {} },
          new AbortController().signal,
        ),
        1,
      );
    } finally {
      low.mockRestore();
      syncBuiltinESMExports();
    }
    assert.match(record(root).detail, /way back.*GB more, so nothing changed/);
    const marker = join(root, 'data/update-barrier.json');
    assert.equal(existsSync(marker), false, 'the home accepts messages again');
    new WriteAdmission(marker).freeze(request.attempt_id);
    for (const gap of [false, true]) {
      attempt(null, true);
      let staged: string | undefined;
      if (gap) {
        new WriteAdmission(join(root, 'data/update-barrier.json')).freeze(request.attempt_id);
        staged = await stage_database_copy(request.database, request.backup_directory);
        writeFileSync(
          join(root, 'data/update-attempt.json'),
          JSON.stringify({ ...record(root), staged_snapshot: staged }),
        );
      }
      const original = gap ? readFileSync(request.database) : undefined;
      const events: unknown[] = [];
      const code = await install(
        request,
        {
          async service(action) {
            events.push(action);
            if (staged && action === 'stop') rmSync(join(staged, 'stage.json'));
          },
          async capture() {
            return { kind: 'returned', returncode: 0 };
          },
          async snapshot(revision, _descriptor, staged_copy) {
            if (gap) {
              assert.equal(staged_copy, staged);
              await create_database_backup(request.database, request.backup_directory, revision, {
                staged_copy,
              });
              assert.fail('an incomplete copy was published');
            }
            throw new InstallFailed('scripted snapshot failure');
          },
          async schema_steps() {
            assert.fail('no step runs without its snapshot');
          },
          async verify_snapshot() {
            throw new Error('this attempt staged no copy');
          },
          async restore() {
            assert.fail('nothing changed, so nothing is restored');
          },
          async healthy(sha) {
            events.push(['healthy', sha]);
            return true;
          },
        },
        { stderr() {} },
        new AbortController().signal,
      );
      assert.equal(code, 1);
      assert.deepEqual(events, ['stop', 'start', ['healthy', FROM]]);
      assert.equal(installed_sha(root), FROM);
      if (gap) {
        assert.match(record(root).detail, /Nothing changed.*Press Update again/);
        assert.deepEqual(readFileSync(request.database), original);
        assert.deepEqual(readdirSync(request.backup_directory), []);
      } else assert.match(record(root).detail, /scripted snapshot failure/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('step applied, health fails, old app runs on the restored database', async () => {
  // Rollback must restore the data before the old app starts, or the old app meets a
  // database it refuses. The installer takes the snapshot itself, after the stop and
  // before the swap, and the rollback restores that one. Real backup, steps and restore.
  const { root, request, attempt } = installation('panels-schema-step-rollback-', null);
  try {
    createDatabaseFromSeed(request.database, BASELINE_SEED, () => {}).close();
    attempt(null, true);
    const events: unknown[] = [];
    const effects: InstallerEffects = {
      async service(action) {
        events.push(action);
      },
      async capture() {
        return { kind: 'returned', returncode: 0 };
      },
      async snapshot(deployed_revision, descriptor) {
        assert.equal(typeof descriptor, 'number');
        events.push(['snapshot', installed_sha(root)]);
        new InstallationRecord(request).snapshot_taken(
          await create_database_backup(
            request.database,
            request.backup_directory,
            deployed_revision,
          ),
        );
      },
      async schema_steps(_descriptor, backup_taken) {
        events.push('schema_steps');
        applySchemaSteps(request.database, TEST_SCHEMA_STEPS, {
          head_revision: rebuild_step.revision,
          expected_statements: null,
          refuse_pending: !backup_taken,
          baseline: BASELINE_SEED,
        });
      },
      async verify_snapshot() {
        throw new Error('this attempt staged no copy');
      },
      async restore(snapshot, descriptor) {
        assert.equal(typeof descriptor, 'number');
        events.push('restore');
        await restore_database_snapshot(snapshot, request.database, { live_stopped: true });
      },
      async healthy(sha) {
        events.push(['healthy', sha]);
        if (sha === TO) {
          // The new app writes before its health check fails.
          const database = createDatabase(request.database);
          try {
            database.write((tx) =>
              tx.run(
                "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('after_step', 'After the step', 0, 0)",
              ),
            );
          } finally {
            database.close();
          }
          return false;
        }
        // The previous app's revision, its schema, and no row from after the step.
        const reader = createReadAccess(request.database);
        try {
          return reader.read(
            (sql) =>
              sql.get<{ version_num: string }>('SELECT version_num FROM alembic_version')
                ?.version_num === BASELINE_SEED.alembicRevision &&
              JSON.stringify(
                sql.all<{ sql: string }>(SEED_STATEMENT_QUERY).map((row) => row.sql),
              ) === JSON.stringify(BASELINE_SEED.statements) &&
              sql.get("SELECT 1 FROM projects WHERE id = 'after_step'") === undefined,
          );
        } finally {
          reader.close();
        }
      },
    };
    const code = await install(request, effects, { stderr() {} }, new AbortController().signal);
    assert.equal(code, 1);
    assert.deepEqual(events, [
      'stop',
      ['snapshot', FROM],
      'schema_steps',
      'start',
      ['healthy', TO],
      'stop',
      'restore',
      'start',
      ['healthy', FROM],
    ]);
    assert.equal(installed_sha(root), FROM);
    assert.equal(record(root).state, 'failed');
    assert.match(record(root).detail, /went back to the previous version and its data/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function with_installer_children(
  test: (fixture: {
    root: string;
    request: InstallerRequest;
    owner: ChildProcesses;
    lock: number;
    effects: InstallerEffects;
    account: string;
  }) => Promise<void>,
  seed = application_schema_seed,
): Promise<void> {
  const { root, request } = installation('panels-schema-step-child-', null, false);
  const owner = new ChildProcesses();
  const controller = new AbortController();
  const lock = openSync(join(root, 'lifetime.lock'), 'w');
  const account = join(root, 'account');
  mkdirSync(account);
  // The fixture uses the real installer entries from this source directory.
  const unregister = register_test_root(fileURLToPath(new URL('../', import.meta.url)));
  try {
    mkdirSync(join(root, 'app/server/environments/updates'), { recursive: true });
    createDatabaseFromSeed(request.database, seed, () => {}).close();
    const effects = create_installer_effects(request, {
      child_processes: owner,
      signal: controller.signal,
      environment: { ...process.env, HOME: account },
    });
    await test({ root, request, owner, lock, effects, account });
  } finally {
    unregister();
    closeSync(lock);
    owner.seal();
    controller.abort();
    await owner.settled();
    rmSync(root, { recursive: true, force: true });
  }
}

it('node-v2 launches the schema child with the lock fd and refuses pending steps without a backup', () =>
  with_installer_children(async ({ root, request, owner, lock, effects }) => {
    const main = join(root, 'app/server/environments/updates/schema_step_main.ts');
    symlinkSync(fileURLToPath(new URL('../schema_step_main.ts', import.meta.url)), main);
    const original = owner.spawn.bind(owner);
    const launched: { argv: string[]; descriptor: unknown }[] = [];
    owner.spawn = ((command: string, args: readonly string[], options) => {
      if (args.some((arg) => arg.endsWith('schema_step_main.ts')))
        launched.push({
          argv: [command, ...args],
          descriptor: Array.isArray(options.stdio) ? options.stdio[3] : undefined,
        });
      return original(command, args, options);
    }) as ChildProcesses['spawn'];

    await effects.schema_steps(lock, false);
    assert.deepEqual(launched, [
      { argv: [process.execPath, main, request.database, 'no-backup'], descriptor: lock },
    ]);

    // Pending steps without a backup refuse before the first write.
    const stepped = join(root, 'baseline.sqlite');
    createDatabaseFromSeed(stepped, BASELINE_SEED, () => {}).close();
    const digest = () => createHash('sha256').update(readFileSync(stepped)).digest('hex');
    const before = digest();
    assert.throws(
      () =>
        applySchemaSteps(stepped, TEST_SCHEMA_STEPS, {
          head_revision: rebuild_step.revision,
          expected_statements: null,
          refuse_pending: true,
          baseline: BASELINE_SEED,
        }),
      /no backup was taken, so none ran/,
    );
    assert.equal(digest(), before);
  }));

it('an update corrects the installed service files, keeps the settings of the VPS home, and puts the old files back', () =>
  with_installer_children(async ({ root, request, effects, account }) => {
    const units = unit_directory(account),
      unit = join(units, request.service_unit),
      operator_file = join(unit + '.d', 'delegate.conf'),
      other = unit.replace('.service', '.backup.service'),
      main = join(root, 'app/server/environments/updates/service_files_main.ts');
    mkdirSync(join(request.data_directory, 'update-installer-' + request.attempt_id));
    mkdirSync(dirname(operator_file), { recursive: true });
    // The operator can add keys to the environment of the unit, with spaces and on two lines.
    const installed = unit_of(root).replace(
      'ExecStart=',
      'Environment="PLAN_APNS_KEY_ID=fictional" \\\n  "PLAN_EXTRA=100%%"\n  Environment = PLAN_SPACED=1\nExecStart=',
    );
    const operator =
      '[Service]\nDelegate=yes\nMemoryHigh=6G\nEnvironment=PLAN_PORT=9000 "PLAN_LOGS_DIR=%h/my logs"\n';
    const foreign = '[Service]\nWorkingDirectory=/another/home\nExecStart=/bin/true\n';
    for (const [path, text] of [
      [unit, installed],
      [operator_file, operator],
      [other, foreign],
    ] as const)
      writeFileSync(path, text);

    const bin = join(account, '.local/bin');
    const vps = join(account, 'Deployments/Panels/current');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(vps, 'app/bin'), { recursive: true });
    const panels = join(bin, 'panels'),
      staff = join(bin, 'staff');
    writeFileSync(
      panels,
      readFileSync(new URL('../../../../ops/panels-environments/panels', import.meta.url)),
      { mode: 0o755 },
    );
    const run = (path: string) =>
      execFileSync(path, ['--help'], { env: { HOME: account }, encoding: 'utf8' });
    const version = (name: string) =>
      writeFileSync(join(vps, 'app/bin/panels'), '#!/bin/sh\necho ' + name + ' "$@"\n', {
        mode: 0o755,
      });
    version('old');
    assert.equal(run(panels), 'old --help\n');
    update_home_command(account, root);
    assert(!existsSync(staff));
    version('new');
    update_home_command(account, vps);
    assert.equal(run(staff), 'new --help\n');
    version('old');
    assert.equal(run(staff), run(panels));
    version('new');
    update_home_command(account, vps);
    assert.equal(run(staff), 'new --help\n');
    // A release without this entry, such as a revert, installs and leaves the files alone.
    await effects.correct_services!();
    assert.equal(readFileSync(unit, 'utf8'), installed);
    symlinkSync(fileURLToPath(new URL('../service_files_main.ts', import.meta.url)), main);
    await effects.correct_services!();
    const lines = readFileSync(unit, 'utf8').split('\n');
    const settings = (text: string) =>
      text
        .split('\n')
        .filter((line) => /^(NoNew|Private|OOM|Memory|CPU|Delegate|TimeoutStop)/.test(line));
    assert.equal(settings(installed).length, 9);
    for (const line of settings(installed)) assert(lines.includes(line), line);
    // The installer waits longer for a stop than systemd lets the home take.
    const limit = Number(lines.find((line) => line.startsWith('TimeoutStopSec='))!.split('=')[1]);
    assert.equal(limit, 90);
    assert(limit < SERVICE_COMMAND_TIMEOUT_SECONDS);
    assert(lines.includes('Restart=always') && lines.includes('RestartSec=5'));
    assert(lines.includes(`ExecStart="${root}/app/bin/panels-launcher" "serve"`));
    const environment = (text: string) => text.match(/^ *Environment *=(?:.*\\\n)*.*$/gm);
    // Each setting keeps its old line, which the previous version reads, and gets its new name.
    const kept = environment(installed)!;
    assert.deepEqual(environment(lines.join('\n'))!.slice(0, kept.length), kept);
    const now = unit_environment(lines.join('\n'), account);
    for (const [name, value] of Object.entries({
      APNS_KEY_ID: 'fictional',
      EXTRA: '100%',
      SPACED: '1',
      PORT: '8767',
      DB_PATH: join(root, 'data/planner.db'),
    }))
      assert.deepEqual([now['PLAN_' + name], now['REGULAR_STAFF_' + name]], [value, value]);
    assert.equal(
      readFileSync(operator_file, 'utf8'),
      operator +
        'Environment="REGULAR_STAFF_PORT=9000"\nEnvironment="REGULAR_STAFF_LOGS_DIR=%h/my logs"\n',
    );
    assert.equal(readFileSync(other, 'utf8'), foreign);
    // A second pass finds nothing to correct, so it keeps the saved old file.
    await effects.correct_services!();
    assert.equal(readFileSync(unit, 'utf8'), lines.join('\n'));
    restore_service_files(request.data_directory, request.attempt_id);
    assert.equal(readFileSync(unit, 'utf8'), installed);
    assert.equal(readFileSync(operator_file, 'utf8'), operator);

    // A Mac home: the same correction in its launchd jobs. `plutil` exists only on a Mac.
    const label = 'com.panels.test',
      job = join(root, 'agents', label + '.plist'),
      environment_variables = { PLAN_PORT: '1', PLAN_KEPT: 'yes' };
    mkdirSync(dirname(job));
    for (const names_app of [false, true]) {
      writeFileSync(job, 'the old job');
      const old_job = {
        ...home_jobs(root, label, environment_variables, names_app)[label]!,
        ExitTimeOut: 20,
      };
      await correct_service_files({
        system: 'darwin',
        account_home: account,
        root,
        service_unit: 'gui/501/' + label,
        data_directory: request.data_directory,
        attempt_id: request.attempt_id,
        read_job: async () => old_job,
      });
      assert.deepEqual(readdirSync(dirname(job)), [label + '.plist']);
      const corrected = readFileSync(job, 'utf8');
      assert(corrected.includes('<key>ExitTimeOut</key><integer>90</integer>'));
      for (const name of ['PLAN_KEPT', 'REGULAR_STAFF_KEPT'])
        assert(corrected.includes(`<key>${name}</key><string>yes</string>`));
      // The home keeps the form that it was installed with.
      assert.equal(corrected.includes('com.khushaljagota.panels.desktop'), names_app);
      assert.equal(corrected.includes('--panels-worker-spawn-v2'), names_app);
      restore_service_files(request.data_directory, request.attempt_id);
      assert.equal(readFileSync(job, 'utf8'), 'the old job');
    }
  }));

// The in-process step tests cannot catch a missed export, move or cleanup in the actual update.
it(
  'upgrades used release databases and files through startup and reverses the Manager move on rollback',
  async () => {
    const seeds = release_seeds();
    const preparation = seeds.find((seed) => seed.alembicRevision === manager_preparation)!;
    const oldest = seeds.at(-1)!;
    // Also cover a direct upgrade with goals but no Manager folders, where the candidate owns the export.
    const upgrades = [
      ...seeds.map((seed) => ({ seed, with_folders: true })),
      { seed: oldest, with_folders: false },
    ];
    require_upgrade_assertions(seeds[0].alembicRevision);
    const failures: string[] = [];
    for (const { seed, with_folders } of upgrades) {
      const revision = seed.alembicRevision;
      try {
        await with_installer_children(async ({ root, request, lock, effects }) => {
          const { database, data_directory: data, attempt_id } = request;
          const before = populate_home(database, revision, with_folders);
          const installed = with_folders
            ? prepare_legacy_home(database, revision, preparation)
            : revision;
          const entry = join(root, 'app/server/environments/updates/schema_step_main.ts');
          symlinkSync(fileURLToPath(new URL('../schema_step_main.ts', import.meta.url)), entry);
          mkdirSync(join(data, 'update-installer-' + attempt_id));
          if (seed === preparation)
            assert.throws(
              () => move_served_folder(database, attempt_id, 'sprint-items', 'managers'),
              /require a recorded rollback snapshot/,
            );
          const snapshot =
            installed === application_schema_seed.alembicRevision
              ? null
              : await create_database_backup(database, request.backup_directory, FROM);
          if (snapshot) new InstallationRecord(request).snapshot_taken(snapshot);
          await effects.schema_steps(lock, snapshot !== null);
          await check_upgraded_home(database, before);

          // Roll back both an already prepared home and one that archived goals during preparation.
          if (!with_folders || (seed !== preparation && seed !== oldest)) return;
          assert(snapshot);
          pin_existing(root, FROM);
          const main = join(
            release_path(root, FROM),
            'server/environments/updates/restore_main.ts',
          );
          symlinkSync(fileURLToPath(new URL('../restore_main.ts', import.meta.url)), main);
          await effects.restore(snapshot, lock);
          require_schema_revision(database, installed);
          const restored = createReadAccess(database);
          try {
            restored.read((sql) => {
              assert.deepEqual(
                sql.all("SELECT name FROM sqlite_schema WHERE name GLOB 'conversation_fact_*'"),
                [],
              );
              assert.deepEqual(
                sql.get(
                  "SELECT sequence,kind,payload FROM conversation_events WHERE conversation_id='seedling'",
                ),
                { sequence: 1, kind: 'agent_turn_started', payload: '{"reason":"Grow"}' },
              );
            });
          } finally {
            restored.close();
          }
          check_saved_files(database, before.goals, true);
        }, seed);
      } catch (cause) {
        failures.push(
          revision + (with_folders ? '' : ' (direct)') + ': ' + String((cause as Error).stack),
        );
      }
    }
    if (failures.length) throw new Error('Failed release upgrades\n' + failures.join('\n'));
  },
  // Vitest needs the timeout at collection, before this test reads Git history.
  // Allow for every possible release seed (baseline plus each step) and one direct upgrade.
  (SCHEMA_STEPS.length + 2) * 5_000,
);

it(
  'the installer snapshot children restore a backup, catch up a staged copy, and skip database health checks',
  () =>
    with_installer_children(async ({ root, request, lock, effects }) => {
      // The real snapshot_main.ts child, after the stop: a wrong argument or record write
      // would fail every update that has schema steps. Its snapshot must restore.
      symlinkSync(
        fileURLToPath(new URL('../snapshot_main.ts', import.meta.url)),
        join(root, 'app/server/environments/updates/snapshot_main.ts'),
      );
      await effects.snapshot(
        FROM,
        lock,
        await stage_database_copy(request.database, request.backup_directory),
      );
      const taken = record(root);
      assert.equal(typeof taken.steps.backup, 'string');
      assert.equal(dirname(taken.backup), request.backup_directory);
      await restore_database_snapshot(taken.backup, join(root, 'restored.sqlite'), {
        live_stopped: true,
      });

      // The staged route through the same children: rows written after the online copy reach
      // the snapshot, which equals the stopped file byte for byte.
      const staged = await stage_database_copy(request.database, request.backup_directory);
      const writer = new BetterSqlite3(request.database);
      writer.exec('CREATE TABLE after_staging (id INTEGER PRIMARY KEY, body BLOB)');
      writer
        .prepare(
          'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) ' +
            'INSERT INTO after_staging (body) SELECT randomblob(3000) FROM n',
        )
        .run();
      writer.prepare('INSERT INTO after_staging (body) VALUES (randomblob(200000))').run();
      // An open idle connection keeps those frames in the WAL until the capture checkpoints.
      assert.ok(statSync(request.database + '-wal').size > 0);
      await effects.snapshot(FROM, lock, staged);
      writer.close();
      const caught_up = record(root).backup as string;
      const bytes = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
      assert.equal(bytes(join(caught_up, 'database.sqlite')), bytes(request.database));
      assert.equal(record(root).snapshot_sha256, undefined);
      assert.equal(existsSync(staged), false);
      const release = join(root, '.release-' + FROM, 'server/environments/updates');
      mkdirSync(release, { recursive: true });
      symlinkSync(
        fileURLToPath(new URL('../snapshot_verify_main.ts', import.meta.url)),
        join(release, 'snapshot_verify_main.ts'),
      );
      await effects.verify_snapshot(caught_up, FROM);
      assert.equal(existsSync(taken.backup), false);
      assert.equal(existsSync(caught_up), true);
      // The record shows the cost of each part, for the real window of later updates.
      const seconds = record(root).snapshot_seconds;
      for (const part of ['catch_up', 'retention'])
        assert.equal(typeof seconds[part], 'number', part);

      assert.equal(seconds.late_check, undefined);
      damage_with_push_device(request.database);
      await effects.snapshot(
        FROM,
        lock,
        await stage_database_copy(request.database, request.backup_directory),
      );
      assert.notEqual(record(root).backup, caught_up);
    }),
  // Its child processes each start Node and copy a database, which takes seconds on a busy runner.
  30_000,
);

// The previous release can still reject its own snapshot and raise the backup alarm.
it('a legacy snapshot failure alerts the owner and rolls back without the Chief', async () => {
  const { root, request, attempt } = installation('panels-snapshot-integrity-', null);
  attempt(null, true);
  try {
    createDatabaseFromSeed(request.database, application_schema_seed, () => {}).close();
    damage_with_push_device(request.database);
    const pushes: NotificationIntent[] = [];
    const chief: string[] = [];
    const outcomes: unknown[] = [];
    const events: unknown[] = [];
    const code = await install(
      request,
      {
        async service(action) {
          events.push(action);
        },
        async capture() {
          return { kind: 'returned', returncode: 0 };
        },
        async snapshot(deployed_revision) {
          events.push('snapshot');
          let integrity_failed = false;
          try {
            await create_database_backup(
              request.database,
              request.backup_directory,
              deployed_revision,
              {
                integrity_alarm: async (source) => {
                  integrity_failed = true;
                  outcomes.push(
                    await raise_backup_integrity_alarm(
                      source,
                      {
                        web_push: {
                          async send(_subscription, intent) {
                            pushes.push(intent);
                            return { delivered: true };
                          },
                        },
                        apns: null,
                        push_origin: null,
                        async message_chief(text) {
                          chief.push(text);
                          throw new Error('connect ECONNREFUSED');
                        },
                      },
                      Date.now(),
                    ),
                  );
                },
              },
            );
          } catch (error) {
            // As the installer's snapshot effect maps the child's exit code.
            if (integrity_failed) throw new InstallFailed(SNAPSHOT_INTEGRITY_FAILURE_REASON);
            throw error;
          }
          assert.fail('a damaged database must not snapshot');
        },
        async schema_steps() {
          assert.fail('no step runs after a failed snapshot');
        },
        async verify_snapshot() {
          throw new Error('this attempt staged no copy');
        },
        async restore() {
          assert.fail('nothing changed, so nothing is restored');
        },
        async healthy(sha) {
          events.push(['healthy', sha]);
          return true;
        },
      },
      { stderr() {} },
      new AbortController().signal,
    );
    assert.equal(code, 1);
    assert.deepEqual(events, ['stop', 'snapshot', 'start', ['healthy', FROM]]);
    assert.equal(installed_sha(root), FROM);
    assert.deepEqual(pushes, [BACKUP_ALARM_INTENT]);
    assert.equal(chief.length, 1);
    assert.deepEqual(outcomes, [{ pushes_delivered: 1, chief_accepted: false }]);
    // The update card shows the attempt's recorded detail.
    const [state, , detail] = resolve(record(root) as UpdateAttempt, null);
    assert.equal(state, 'failed');
    assert.equal(
      detail,
      `${SNAPSHOT_INTEGRITY_FAILURE_REASON}, so Regular Staff went back to the previous version.`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
