import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory_backup } from '../../../memory/backup.ts';
import { it } from 'vitest';
import { memory_copy_fits, require_snapshot_space } from './snapshot_space.ts';

it('charges the copy, the way back, the WAL and managed skills before stopping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-space-'));
  try {
    const database = join(root, 'planner.db'),
      backups = join(root, 'other-filesystem');
    const free = { [backups]: 1n, [root]: 1n };
    const measure = async (path: string) => ({ bavail: free[path]!, bsize: 1n });
    const missing = (staged = false) =>
      require_snapshot_space(database, backups, { read_space: measure, staged }).then(
        () => 0,
        (error: Error) =>
          Number(/needs ([0-9.]+) GB more, so nothing changed/.exec(error.message)![1]),
      );
    // A file with a size and no content, so that the numbers are those of a real home.
    await writeFile(database, '');
    await truncate(database, 8e9);
    await writeFile(database + '-wal', '');
    await truncate(database + '-wal', 1e9);
    // On one disk, the copy and the way back need 9 GB each, because the original stays.
    free[backups] = free[root] = 10_000_000_000n;
    assert.equal(await missing(), 8.1);
    free[backups] = free[root] = 18_100_000_000n;
    assert.equal(await missing(), 0);
    // With the copy in place, only its log and the way back are left.
    free[backups] = free[root] = 9_000_000_000n;
    assert.equal(await missing(true), 1.1);
    free[backups] = free[root] = 10_100_000_000n;
    assert.equal(await missing(true), 0);
    await rm(database + '-wal');
    await mkdir(join(root, 'skills'));
    await writeFile(join(root, 'skills/managed'), Buffer.alloc(32000));
    await truncate(join(root, 'skills/managed'), 2e9);
    free[backups] = free[root] = 18_100_000_000n;
    assert.equal(await missing(), 2);

    // Risk: a new GBrain finds no room for its copy after the update, and the memory stays off.
    const app = join(root, 'app');
    await mkdir(join(app, 'server/memory'), { recursive: true });
    await mkdir(join(root, 'memory/brain/.gbrain/clones/gmail-1'), { recursive: true });
    await writeFile(join(root, 'memory/brain/.gbrain/clones/gmail-1/mail.md'), Buffer.alloc(64000));
    await writeFile(join(root, 'memory/state.json'), '{"gbrain_version":"1"}');
    const fits = (version: string) =>
      writeFile(
        join(app, 'server/memory/release.json'),
        JSON.stringify({ gbrain: { version } }),
      ).then(() =>
        memory_copy_fits(database, memory_backup(database).copied_by_update(app), async (path) => {
          assert.equal(path, root);
          return { bavail: 16n, bsize: 4096n };
        }),
      );
    assert.equal(await fits('1'), true);
    assert.equal(await fits('2'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
