import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory_backup } from '../../../memory/backup.ts';
import { it } from 'vitest';
import { memory_copy_fits, require_snapshot_space } from './snapshot_space.ts';

it('charges the WAL and managed skills against the backup filesystem before stopping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-space-'));
  try {
    const database = join(root, 'planner.db'),
      backups = join(root, 'other-filesystem');
    const measure = async (path: string) => {
      assert.equal(path, backups);
      return { bavail: 16n, bsize: 4096n };
    };
    await writeFile(database, 'db');
    await require_snapshot_space(database, backups, { read_space: measure });
    await mkdir(join(root, 'skills'));
    await writeFile(join(root, 'skills/managed'), Buffer.alloc(32000));
    await writeFile(database + '-wal', Buffer.alloc(32000));
    await assert.rejects(
      require_snapshot_space(database, backups, { read_space: measure }),
      /cannot fit/,
    );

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
