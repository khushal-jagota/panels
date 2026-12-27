import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';
import {
  create_database_backup,
  stage_database_copy,
  UpdateSnapshotCheckFailure,
  verify_update_snapshot,
} from './capture.ts';
import { ConnectorClient } from '../../connections/connector/client.ts';
import { ConnectorProcess } from '../../connections/connector/process.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { apply_retention, check_snapshot, verified_snapshots } from './evidence.ts';
import { restore_database_snapshot } from './restore.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function home() {
  const root = mkdtempSync(join(tmpdir(), 'panels-staged-snapshot-'));
  roots.push(root);
  const database = join(root, 'planner.db');
  const db = new BetterSqlite3(database);
  db.pragma('journal_mode = WAL');
  db.exec(
    'CREATE TABLE rows (id INTEGER PRIMARY KEY, body BLOB, tag TEXT); CREATE INDEX rows_tag ON rows(tag)',
  );
  db.prepare(
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) ' +
      'INSERT INTO rows (body, tag) SELECT randomblob(500), hex(randomblob(8)) FROM n',
  ).run();
  db.close();
  return { database, backups: join(root, 'backups') };
}
const bytes = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

test('a staged copy shrinks to the stopped database, and logins and the memory come back', async () => {
  // A VACUUM or a freed tail after the staged check leaves a shorter file to match.
  const { database, backups } = home();
  const folder = dirname(database);
  mkdirSync(join(folder, 'memory/copy'), { recursive: true });
  writeFileSync(join(folder, 'memory/copy/database.dump'), 'saved');
  writeFileSync(join(folder, 'memory/state.json'), JSON.stringify({ database_password: 'secret' }));
  const staged = await stage_database_copy(database, backups);
  const db = new BetterSqlite3(database);
  db.exec('DELETE FROM rows WHERE id > 200; VACUUM');
  db.close();
  expect(statSync(database).size).toBeLessThan(statSync(join(staged, 'database.sqlite')).size);
  const snapshot = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: staged,
  });
  expect(bytes(join(snapshot, 'database.sqlite'))).toBe(bytes(database));
  expect(await check_snapshot(snapshot)).toBeDefined();
  expect(readdirSync(join(snapshot, 'files/memory'))).toEqual(['database.dump']);
  writeFileSync(join(folder, 'memory/copy/database.dump'), 'later');
  await restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true });
  expect(readFileSync(join(folder, 'memory/copy/database.dump'), 'utf8')).toBe('later');
  expect(readdirSync(join(folder, 'memory'))).not.toContain('load-copy');
  await restore_database_snapshot(snapshot, database, { live_stopped: true });
  expect(readFileSync(join(folder, 'memory/copy/database.dump'), 'utf8')).toBe('saved');
  expect(readdirSync(join(folder, 'memory'))).toContain('load-copy');

  // Risk: the connector writes during a backup, and a snapshot with the key opens each login.
  const root = dirname(database);
  for (const name of ['connections', 'connection-secrets'])
    mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, 'connection-secrets/key'), 'invented key');
  mkdirSync(join(root, 'agent-sign-ins/pi_coding_agent/agent'), { recursive: true });
  writeFileSync(join(root, 'agent-sign-ins/pi_coding_agent/agent/auth.json'), 'invented sign-in');
  const logins = new BetterSqlite3(join(root, 'connections/connect.sqlite'));
  logins.pragma('journal_mode = WAL');
  logins.exec("CREATE TABLE logins (sealed TEXT); INSERT INTO logins VALUES ('at the backup')");
  const with_logins = await create_database_backup(database, backups, 'f'.repeat(40));
  logins.exec("UPDATE logins SET sealed='later'");
  logins.close();
  expect(readdirSync(join(with_logins, 'files'))).toEqual([
    'connections',
    'manifest.json',
    'memory',
  ]);
  rmSync(join(root, 'connection-secrets'), { recursive: true });
  await restore_database_snapshot(with_logins, database, { live_stopped: true });
  const restored = new BetterSqlite3(join(root, 'connections/connect.sqlite'));
  expect(restored.prepare('SELECT sealed FROM logins').pluck().get()).toBe('at the backup');
  restored.close();
  expect(existsSync(join(root, 'connection-secrets'))).toBe(false);

  // Risk: a restore by hand brings back a login that its service replaced after the backup. An
  // update that goes back must take the copy, because the older connector wrote it.
  rmSync(join(root, 'connections'), { recursive: true });
  const child_processes = new ChildProcesses();
  const connect = async (clientId: string) => {
    const connector = new ConnectorProcess(child_processes, () => ({
      directory: join(root, 'connections'),
      encryption_key: Buffer.alloc(32, 7).toString('base64'),
    }));
    await new ConnectorClient(connector).save_client('gmail', { clientId, clientSecret: 'x' });
    await connector.stop();
  };
  const live = join(root, 'connections/connect.sqlite');
  const count = () => {
    const opened = new BetterSqlite3(live);
    const found = opened.prepare('SELECT count(*) FROM oauth_client_configs').pluck().get();
    opened.close();
    return found;
  };
  mkdirSync(join(root, 'connections'));
  await connect('at-the-backup');
  const before = new BetterSqlite3(live);
  before.exec('DELETE FROM oauth_client_configs');
  before.close();
  const real = await create_database_backup(database, backups, 'f'.repeat(40));
  await connect('later');
  mkdirSync(join(root, 'connection-secrets'));
  writeFileSync(join(root, 'connection-secrets/key'), Buffer.alloc(32, 7));
  const by_hand = { live_stopped: true, keep_live_logins: true };
  await restore_database_snapshot(real, database, by_hand);
  const mark = join(root, 'connections/restored');
  expect([count(), existsSync(mark)]).toEqual([1, true]);

  // Risk: a stop after the new database is in place loses the mark, and an answered card asks again.
  const rows = () => {
    const opened = new BetterSqlite3(database);
    const found = opened.prepare('SELECT count(*) FROM rows').pluck().get();
    opened.close();
    return found;
  };
  const in_backup = rows();
  const change = () => {
    rmSync(mark, { force: true });
    const opened = new BetterSqlite3(database);
    opened.exec('DELETE FROM rows');
    opened.close();
  };
  const rename = fs.rename;
  const renamed = vi.spyOn(fs, 'rename');
  change();
  renamed.mockImplementation(async (from, to) => {
    if (to === database) throw new Error('invented fault');
    await rename(from, to);
  });
  await expect(restore_database_snapshot(real, database, by_hand)).rejects.toThrow('invented');
  expect([rows(), existsSync(mark)]).toEqual([0, false]);
  const stopped = new Promise<void>((resolve) => {
    renamed.mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to !== database) return;
      resolve();
      await new Promise(() => undefined);
    });
  });
  // A new computer has no folder yet.
  const connections = join(root, 'connections');
  renameSync(connections, connections + '.away');
  void restore_database_snapshot(real, database, by_hand);
  await stopped;
  expect([rows(), existsSync(mark)]).toEqual([in_backup, true]);
  expect(statSync(connections).mode & 0o777).toBe(0o700);
  rmSync(connections, { recursive: true });
  renamed.mockRejectedValue(new Error('invented fault'));
  await expect(restore_database_snapshot(real, database, by_hand)).rejects.toThrow('invented');
  expect(existsSync(connections)).toBe(false);
  renamed.mockRestore();
  renameSync(connections + '.away', connections);
  writeFileSync(join(root, 'connection-secrets/key'), Buffer.alloc(32, 8));
  await restore_database_snapshot(real, database, by_hand);
  expect(count()).toBe(0);
  await connect('later');
  writeFileSync(join(root, 'connection-secrets/key'), Buffer.alloc(32, 7));
  await restore_database_snapshot(real, database, { live_stopped: true });
  expect(count()).toBe(0);
}, 30_000);

test('a damaged image fails the late check and leaves retention and restore', async () => {
  const { database, backups } = home();
  const older = await create_database_backup(database, backups, 'f'.repeat(40));
  const snapshot = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: await stage_database_copy(database, backups),
  });
  const image = join(snapshot, 'database.sqlite');
  const page = 4096,
    last = statSync(image).size / page - 1;
  const handle = openSync(image, 'r+');
  writeSync(handle, Buffer.alloc(page, 0xa5), 0, page, last * page);
  closeSync(handle);
  const metadata = JSON.parse(readFileSync(join(snapshot, 'metadata.json'), 'utf8'));
  writeFileSync(
    join(snapshot, 'metadata.json'),
    JSON.stringify({ ...metadata, sha256: bytes(image) }),
  );
  const timed: string[] = [],
    alarms: unknown[] = [];
  await expect(
    verify_update_snapshot(snapshot, backups, {
      database,
      expected_sha256: metadata.sha256,
      timed: (part) => timed.push(part),
      integrity_alarm: async (...args) => {
        alarms.push(args);
      },
    }),
  ).rejects.toBeInstanceOf(UpdateSnapshotCheckFailure);
  expect(timed).toEqual(['late_check']);
  expect(alarms).toEqual([[database, basename(older)]]);
  expect(JSON.parse(readFileSync(join(snapshot, 'metadata.json'), 'utf8')).verified).toBe(false);
  expect((await verified_snapshots(backups)).map((item) => item.path)).toEqual([older]);

  const check = () =>
    verify_update_snapshot(snapshot, backups, {
      database,
      expected_sha256: '0'.repeat(64),
      integrity_alarm: async (...args) => {
        alarms.push(args);
      },
    });
  writeFileSync(join(snapshot, 'metadata.json'), Buffer.from([255]));
  await expect(check()).rejects.toBeInstanceOf(UpdateSnapshotCheckFailure);
  expect(alarms.at(-1)).toEqual([database, basename(older)]);
  const hidden = join(backups, 'outside-inventory');
  renameSync(older, hidden);
  await expect(check()).rejects.toBeInstanceOf(UpdateSnapshotCheckFailure);
  expect(alarms.at(-1)).toEqual([database, null]);
  renameSync(hidden, older);
  rmSync(snapshot, { recursive: true });
  symlinkSync(older, snapshot);
  await expect(check()).rejects.toBeInstanceOf(UpdateSnapshotCheckFailure);
  expect(alarms.at(-1)).toEqual([database, basename(older)]);
  expect(await check_snapshot(older)).toBeDefined();

  rmSync(snapshot);
  const capture = () => create_database_backup(database, backups, 'f'.repeat(40));
  const second = await capture();
  const damaged = await capture();
  writeFileSync(join(damaged, 'database.sqlite'), 'damaged');
  const fourth = await capture();
  const kept = async () => (await verified_snapshots(backups)).map((item) => item.path);
  expect(await kept()).toEqual([fourth, second, older]);
  const fifth = await capture();
  expect(await kept()).toEqual([fifth, fourth, second]);
  expect(readdirSync(backups)).not.toContain(basename(older));

  // A file can change between the cleanup inventory and deletion.
  const newest = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: await stage_database_copy(database, backups),
  });
  const inventory = await verified_snapshots(backups);
  writeFileSync(join(newest, 'database.sqlite'), 'changed after verification');
  await expect(apply_retention(backups, inventory)).rejects.toThrow('backup changed');
  expect(await kept()).toEqual([fifth, fourth, second]);
});

test('a damaged source alarms before migration and still fails the independent nightly check', async () => {
  const { database, backups } = home();
  const db = new BetterSqlite3(database);
  const staged = await stage_database_copy(database, backups);
  db.unsafeMode(true);
  db.pragma('writable_schema = ON');
  db.prepare(
    "UPDATE sqlite_schema SET sql = 'CREATE INDEX rows_tag ON rows(body)' WHERE name = 'rows_tag'",
  ).run();
  db.close();
  const alarms: string[] = [];
  await expect(
    create_database_backup(database, backups, 'f'.repeat(40), {
      staged_copy: staged,
      integrity_alarm: async (source) => {
        alarms.push(source);
      },
    }),
  ).rejects.toThrow(/integrity check failed/);
  expect(alarms.splice(0)).toEqual([database]);
  expect(readdirSync(backups)).toEqual([]);
  await expect(
    create_database_backup(database, backups, 'f'.repeat(40), {
      integrity_alarm: async (source) => {
        alarms.push(source);
      },
    }),
  ).rejects.toThrow(/integrity check failed/);
  expect(alarms).toEqual([database]);
  expect(readdirSync(backups)).toEqual([]);
});
