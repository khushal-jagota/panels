import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
  truncateSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';
import { create_database_backup, stage_database_copy } from './capture.ts';
import { stage_matches } from './stopped_check.ts';
import { holdDatabaseSnapshot } from '../../core/database/index.ts';
import { ConnectorClient } from '../../connections/connector/client.ts';
import { ConnectorProcess } from '../../connections/connector/process.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import {
  retain_update_snapshot,
  apply_retention,
  check_snapshot,
  verified_snapshots,
} from './evidence.ts';
import { restore_database_snapshot } from './restore.ts';
import { refuse_unfinished_restore } from './unfinished_restore.ts';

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
  // A checkpoint cannot discard a write made between staging and the last server close.
  const writer = new BetterSqlite3(database, { timeout: 0 });
  writer.exec("UPDATE rows SET tag='initial' WHERE id=1");
  const homeReader = holdDatabaseSnapshot(database);
  const online = await stage_database_copy(database, backups);
  writer.exec("UPDATE rows SET tag='last' WHERE id=1");
  expect(writer.pragma('wal_checkpoint(TRUNCATE)', { simple: true })).toBe(1);
  const installer = holdDatabaseSnapshot(database);
  homeReader.close();
  writer.close();
  installer.release();
  expect(statSync(database + '-wal').size).toBeGreaterThan(0);
  const copied = vi.spyOn(fs, 'copyFile');
  try {
    const caught = await create_database_backup(database, backups, 'f'.repeat(40), {
      staged_copy: online,
    });
    expect(copied.mock.calls.some(([path]) => path === database + '-wal')).toBe(true);
    expect(bytes(join(caught, 'database.sqlite'))).toBe(bytes(database));
  } finally {
    copied.mockRestore();
    installer.close();
  }
  // The next commit can recycle a fully checkpointed WAL even under a reader of the main file.
  const late = new BetterSqlite3(database);
  late.exec("UPDATE rows SET tag='offered' WHERE id=1");
  const stale = await stage_database_copy(database, backups);
  late.exec("UPDATE rows SET tag='committed' WHERE id=2");
  late.pragma('wal_checkpoint(FULL)');
  const reader = holdDatabaseSnapshot(database);
  expect(await stage_matches(database, join(stale, 'database.sqlite'))).toBe(false);
  reader.release();
  const open = fs.open;
  const opening = vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
    const file = await open(path, flags, mode);
    if (path === database + '-wal') {
      opening.mockRestore();
      const close = file.close.bind(file);
      file.close = async () => {
        await close();
        late.exec("UPDATE rows SET tag='restarted' WHERE id=1");
      };
    }
    return file;
  });
  try {
    await expect(
      create_database_backup(database, backups, 'f'.repeat(40), { staged_copy: stale }),
    ).rejects.toThrow('account for all');
    expect(existsSync(stale)).toBe(false);
    expect(late.prepare('SELECT tag FROM rows ORDER BY id LIMIT 2').pluck().all()).toEqual([
      'restarted',
      'committed',
    ]);
  } finally {
    opening.mockRestore();
    reader.close();
    late.close();
  }
  // SQLite accepts a valid prefix of a torn WAL. It must include the last commit.
  const active = new BetterSqlite3(database);
  const incomplete = await stage_database_copy(database, backups);
  active.exec("UPDATE rows SET tag='latest' WHERE id=2");
  const originalCopy = fs.copyFile;
  const shorten = vi.spyOn(fs, 'copyFile').mockImplementation(async (from, to, mode) => {
    await originalCopy(from, to, mode);
    if (from === database + '-wal') truncateSync(to, statSync(to).size - 128);
  });
  try {
    await expect(
      create_database_backup(database, backups, 'f'.repeat(40), {
        staged_copy: incomplete,
      }),
    ).rejects.toThrow('account for all');
    expect(existsSync(incomplete)).toBe(false);
    expect(active.prepare('SELECT tag FROM rows WHERE id=2').pluck().get()).toBe('latest');
  } finally {
    shorten.mockRestore();
    active.close();
  }
  const folder = dirname(database);
  mkdirSync(join(folder, 'memory/copy'), { recursive: true });
  writeFileSync(join(folder, 'memory/copy/database.dump'), 'saved');
  writeFileSync(join(folder, 'memory/state.json'), JSON.stringify({ database_password: 'secret' }));
  const db = new BetterSqlite3(database);
  // A copy made on an empty log follows the log that starts after it, so a checkpoint during
  // shutdown is no gap.
  const serving = new BetterSqlite3(database);
  serving.pragma('wal_checkpoint(TRUNCATE)');
  const quiet = await stage_database_copy(database, backups);
  serving.exec("UPDATE rows SET tag='after the copy' WHERE id=2");
  const held = holdDatabaseSnapshot(database);
  expect(await stage_matches(database, join(quiet, 'database.sqlite'))).toBe(true);
  serving.pragma('wal_checkpoint(PASSIVE)');
  serving.exec("UPDATE rows SET tag='in the shutdown' WHERE id=2");
  serving.close();
  held.release();
  const followed = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: quiet,
  });
  held.close();
  expect(bytes(join(followed, 'database.sqlite'))).toBe(bytes(database));
  const hold = holdDatabaseSnapshot(database);
  const staged = await stage_database_copy(database, backups);
  const previousSize = statSync(join(staged, 'database.sqlite')).size;
  db.exec('DELETE FROM rows WHERE id > 200; VACUUM');
  db.close();
  hold.release();
  const snapshot = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: staged,
  });
  hold.close();
  expect(statSync(database).size).toBeLessThan(previousSize);
  expect(bytes(join(snapshot, 'database.sqlite'))).toBe(bytes(database));
  expect(await check_snapshot(snapshot)).toBeDefined();
  expect(readdirSync(join(snapshot, 'files/memory'))).toEqual(['database.dump']);
  writeFileSync(join(folder, 'memory/copy/database.dump'), 'later');
  // The database of the failed update stays, with a log that the new release did not write back. A
  // return that stops halfway and starts again keeps that one, not its own copy.
  const failed = new BetterSqlite3(database);
  failed.exec("UPDATE rows SET tag='by the failed update' WHERE id=2");
  const left = ['', '-wal'].map((suffix) => readFileSync(database + suffix));
  failed.close();
  ['', '-wal'].forEach((suffix, index) => writeFileSync(database + suffix, left[index]!));
  const aside = database + '.before-' + basename(snapshot);
  const move = fs.rename;
  const stopping = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === database) throw new Error('stopped halfway');
    await move(from, to);
  });
  try {
    await expect(
      restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true }),
    ).rejects.toThrow('stopped halfway');
  } finally {
    stopping.mockRestore();
  }
  expect(readFileSync(database + '-wal').equals(left[1]!)).toBe(true);
  await restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true });
  expect(readFileSync(join(folder, 'memory/copy/database.dump'), 'utf8')).toBe('later');
  expect(readdirSync(join(folder, 'memory'))).not.toContain('load-copy');
  await restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true });
  expect(bytes(database)).toBe(bytes(join(snapshot, 'database.sqlite')));
  const original = new BetterSqlite3(aside);
  expect(original.prepare('SELECT tag FROM rows WHERE id=2').pluck().get()).toBe(
    'by the failed update',
  );
  original.close();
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

/** Risk: the paths of a damaged record choose what an undo removes. */
async function a_wrong_record_changes_nothing(home: { path: string; restore(): Promise<void> }) {
  const root = dirname(home.path);
  const path = join(root, 'unfinished-restore.json');
  const text = readFileSync(path, 'utf8');
  const good = JSON.parse(text);
  const outside = mkdtempSync(join(tmpdir(), 'panels-outside-'));
  roots.push(outside);
  writeFileSync(join(outside, 'note'), 'keep');
  mkdirSync(join(root, 'files'));
  writeFileSync(join(root, 'files/note'), 'keep');
  const state = () =>
    [root, outside].flatMap((folder) =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((file) => [file, bytes(file)]),
    );
  const [item, ...others] = good.replacements.toReversed();
  const change = (values: object) => ({
    ...good,
    replacements: [...others, { ...item, ...values }],
  });
  const away = join('..', basename(outside));
  const wrong: unknown[] = [
    null,
    [],
    {},
    { ...good, snapshot: 7 },
    { ...good, replacements: null },
    { ...good, replacements: [] },
    { ...good, replacements: [null] },
    { ...good, replacements: [...good.replacements, item] },
    { ...good, created: ['files'] },
    { ...good, created: [away] },
    change({ target: away, old: null }),
    change({ target: outside, old: null }),
    change({ target: '.', old: null }),
    change({ target: 'backups', old: null }),
    change({ target: item.target + '/../files', old: null }),
    change({ staged: 'files' }),
    change({ staged: item.staged + '/../files' }),
    change({ staged: null }),
    change({ old: 'files' }),
    change({ old: undefined }),
  ];
  for (const body of ['', '{', ...wrong.map((value) => JSON.stringify(value))]) {
    writeFileSync(path, body);
    const before = state();
    expect(() => refuse_unfinished_restore(home.path), body).toThrow('is not valid');
    await expect(home.restore(), body).rejects.toThrow('is not valid');
    expect(state(), body).toEqual(before);
  }
  writeFileSync(path, text);
}

/** Risk: a failure or a stop between two replacements leaves the files of two different times. */
async function a_restore_by_hand_replaces_everything_or_nothing() {
  const { database } = home();
  const template = dirname(database);
  const folders = ['skills', 'worker-settings', 'memory/copy'];
  const write = (value: string) => {
    for (const folder of folders) {
      mkdirSync(join(template, folder), { recursive: true });
      writeFileSync(join(template, folder, 'note'), value + ' ' + folder);
    }
  };
  const tag = (path: string, value: string) => {
    const db = new BetterSqlite3(path);
    db.prepare('UPDATE rows SET tag=? WHERE id=1').run(value);
    return db;
  };
  tag(database, 'backup').close();
  write('backup');
  const taken = await create_database_backup(database, join(template, 'backups'), 'f'.repeat(40));
  // The last change of the present home is only in its log.
  tag(database, 'older').close();
  const open = tag(database, 'present');
  const left = ['', '-wal'].map((suffix) => readFileSync(database + suffix));
  open.close();
  ['', '-wal'].forEach((suffix, index) => writeFileSync(database + suffix, left[index]!));
  expect(left[1]!.length).toBeGreaterThan(0);
  write('present');

  const copy = () => {
    const root = mkdtempSync(join(tmpdir(), 'panels-whole-restore-'));
    roots.push(root);
    cpSync(template, root, { recursive: true });
    const path = join(root, 'planner.db');
    return {
      path,
      snapshot: join(root, 'backups', basename(taken)),
      restore: () =>
        restore_database_snapshot(join(root, 'backups', basename(taken)), path, {
          live_stopped: true,
        }),
      is(value: string) {
        expect(() => refuse_unfinished_restore(path)).not.toThrow();
        expect(existsSync(path + '-wal')).toBe(value === 'present');
        expect(readdirSync(root, { recursive: true }).join()).not.toMatch(/restore-/);
        expect(existsSync(join(root, 'memory/load-copy'))).toBe(value === 'backup');
        expect(existsSync(join(root, 'connections/restored'))).toBe(value === 'backup');
        for (const folder of folders)
          expect(readFileSync(join(root, folder, 'note'), 'utf8')).toBe(value + ' ' + folder);
        const reader = new BetterSqlite3(path);
        expect(reader.prepare('SELECT tag FROM rows WHERE id=1').pluck().get()).toBe(value);
        reader.close();
      },
    };
  };
  const { rename, link } = fs;
  /** Runs `at` after or in place of one replacement. */
  const intercept = (step: number, at: (go: () => Promise<void>) => Promise<void>) => {
    let steps = 0;
    const count = (go: () => Promise<void>) => (++steps >= step ? at(go) : go());
    const spies = [
      vi.spyOn(fs, 'rename').mockImplementation((from, to) => count(() => rename(from, to))),
      vi.spyOn(fs, 'link').mockImplementation((from, to) => count(() => link(from, to))),
    ];
    return { restore: () => spies.forEach((spy) => spy.mockRestore()), steps: () => steps };
  };

  const whole = copy();
  const all = intercept(Infinity, (go) => go());
  await whole.restore();
  all.restore();
  whole.is('backup');
  // The log goes away, and the database and each folder give their place and take a new one.
  expect(all.steps()).toBeGreaterThanOrEqual(1 + 2 * (1 + folders.length));

  for (let step = 1; step <= all.steps(); step++) {
    const failing = copy();
    let failed = false;
    const once = intercept(step, (go) => {
      if (failed) return go();
      failed = true;
      return Promise.reject(new Error('invented fault'));
    });
    // The database moves when a disk refuses a link, so that one fault is no failure.
    const result = await failing.restore().catch((error: Error) => error.message);
    once.restore();
    failing.is(result === undefined ? 'backup' : 'present');

    const without_undo = copy();
    const always = intercept(step, () => Promise.reject(new Error('invented fault')));
    await expect(without_undo.restore()).rejects.toThrow('invented fault');
    always.restore();
    await without_undo.restore();
    without_undo.is('backup');

    for (const retry of ['fails', 'succeeds']) {
      const stopped = copy();
      const { promise, resolve } = Promise.withResolvers<void>();
      const stop = intercept(step, async (go) => {
        await go();
        resolve();
        await new Promise(() => undefined);
      });
      void stopped.restore();
      await promise;
      stop.restore();
      expect(() => refuse_unfinished_restore(stopped.path)).toThrow(stopped.snapshot);
      if (step === all.steps() && retry === 'succeeds')
        await a_wrong_record_changes_nothing(stopped);
      const image = join(stopped.snapshot, 'database.sqlite');
      if (retry === 'fails') truncateSync(image, statSync(image).size - 4096);
      if (retry === 'fails') await expect(stopped.restore()).rejects.toThrow('not verified');
      else await stopped.restore();
      if (retry === 'fails') stopped.is('present');
      else stopped.is('backup');
    }
  }
}

test('a changed update image cannot be restored or displace verified backups', async () => {
  await a_restore_by_hand_replaces_everything_or_nothing();
  const { database, backups } = home();
  const older = await create_database_backup(database, backups, 'f'.repeat(40));
  const snapshot = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: await stage_database_copy(database, backups),
  });
  const image = join(snapshot, 'database.sqlite');
  truncateSync(image, statSync(image).size - 4096);
  const metadata = JSON.parse(readFileSync(join(snapshot, 'metadata.json'), 'utf8'));
  expect(metadata.sha256).toBeUndefined();
  expect(metadata.verified).toBeUndefined();
  expect(await check_snapshot(snapshot)).toBeUndefined();
  await expect(
    restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true }),
  ).rejects.toThrow('not verified');
  await expect(retain_update_snapshot(backups, snapshot)).rejects.toThrow('changed');
  expect((await verified_snapshots(backups)).map((item) => item.path)).toEqual([older]);
  writeFileSync(join(snapshot, 'metadata.json'), '{}');
  expect(await check_snapshot(snapshot)).toBeUndefined();
  rmSync(snapshot, { recursive: true });
  symlinkSync(older, snapshot);
  expect(await check_snapshot(snapshot)).toBeUndefined();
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
  const inventory = [(await check_snapshot(newest))!, ...(await verified_snapshots(backups))];
  writeFileSync(join(newest, 'database.sqlite'), 'changed after verification');
  await expect(apply_retention(backups, inventory)).rejects.toThrow('backup changed');
  expect(await kept()).toEqual([fifth, fourth, second]);

  // Nightly cleanup must leave even an older rollback copy until recovery ends.
  const update = async () =>
    create_database_backup(database, backups, 'f'.repeat(40), {
      staged_copy: await stage_database_copy(database, backups),
    });
  const pending = await update();
  const latest = await update();
  const attempt = join(dirname(database), 'update-attempt.json');
  const barrier = join(dirname(database), 'update-barrier.json');
  writeFileSync(attempt, JSON.stringify({ state: 'installing', backup: pending }));
  const asides = [pending, latest].map((copy) => database + '.before-' + basename(copy));
  for (const path of asides) writeFileSync(path, 'invented');
  writeFileSync(asides[0] + '-wal', 'invented');
  await capture();
  expect(existsSync(pending)).toBe(true);
  writeFileSync(barrier, 'pending');
  writeFileSync(
    attempt,
    JSON.stringify({ state: 'failed', backup: pending, steps: { rollback_failed: true } }),
  );
  await capture();
  expect(existsSync(pending)).toBe(true);
  expect(existsSync(asides[0]!)).toBe(true);
  rmSync(barrier);
  writeFileSync(attempt, JSON.stringify({ state: 'failed', backup: pending }));
  await capture();
  expect(existsSync(pending)).toBe(false);
  expect(existsSync(latest)).toBe(true);
  expect(asides.map((path) => existsSync(path))).toEqual([false, true]);
  expect(existsSync(asides[0] + '-wal')).toBe(false);
}, 30_000);

test('only the nightly backup checks database integrity and alarms', async () => {
  const { database, backups } = home();
  const db = new BetterSqlite3(database);
  const staged = await stage_database_copy(database, backups);
  db.unsafeMode(true);
  db.pragma('writable_schema = ON');
  db.prepare(
    "UPDATE sqlite_schema SET sql = 'CREATE INDEX rows_tag ON rows(body)' WHERE name = 'rows_tag'",
  ).run();
  const alarms: string[] = [];
  const snapshot = await create_database_backup(database, backups, 'f'.repeat(40), {
    staged_copy: staged,
    integrity_alarm: async (source) => {
      alarms.push(source);
    },
  });
  db.close();
  expect(alarms).toEqual([]);
  expect(bytes(join(snapshot, 'database.sqlite'))).toBe(bytes(database));
  await restore_database_snapshot(snapshot, database, { live_stopped: true, failed_update: true });
  await expect(
    create_database_backup(database, backups, 'f'.repeat(40), {
      integrity_alarm: async (source) => {
        alarms.push(source);
      },
    }),
  ).rejects.toThrow(/integrity check failed/);
  expect(alarms).toEqual([database]);
  expect(readdirSync(backups)).toEqual([basename(snapshot)]);
});
