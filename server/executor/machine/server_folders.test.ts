/** The old server's machine code keeps its work folders after the move and starts to send files. */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { read_old_server_location } from './server_move/old_servers.ts';
import { old_server_database } from './testing/old_server.ts';
import { launch_server_folders, work_folders_are_served } from './server_folders.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('the saved server folders survive an HTTPS address, which no longer serves them', () => {
  const root = mkdtempSync(join(tmpdir(), 'server-folders-'));
  roots.push(root);
  const socket = join(root, 'server/data/executor-link/server.sock');
  const folders = launch_server_folders(root, HOME_MACHINE_ID, socket);
  expect(folders).toEqual({
    tickets: join(root, 'server/data/files/tickets'),
    chief: join(root, 'server/data/files/chief'),
    managers: join(root, 'server/data/files/managers'),
  });
  expect(work_folders_are_served(folders, socket)).toBe(true);
  // After the move the saved address is the new server's HTTPS origin.
  expect(launch_server_folders(root, HOME_MACHINE_ID, 'https://new.example')).toEqual(folders);
  expect(work_folders_are_served(folders, 'https://new.example')).toBe(false);
  expect(work_folders_are_served(folders, join(root, 'other/data/executor-link/server.sock'))).toBe(
    false,
  );
  // The server comes back to this machine in a new folder. The Tickets still live in the old one.
  const old_data = join(root, 'server/data');
  mkdirSync(folders!.tickets, { recursive: true });
  const back = join(root, 'server-2/data/executor-link/server.sock');
  const contents = () =>
    readdirSync(old_data).map((name) => [
      name,
      name === 'files'
        ? null
        : createHash('sha256')
            .update(readFileSync(join(old_data, name)))
            .digest('hex'),
    ]);
  const running = old_server_database(old_data, { state: 'moved', server_id: 'server-1' });
  // The old server still runs, with its record only in the write-ahead log.
  const log = () => contents().filter(([name]) => name !== 'planner.db-shm');
  const while_running = log();
  // A copy of the folder without the index of its log: no answer, and no new file.
  const copy = join(root, 'copy');
  mkdirSync(copy);
  for (const name of ['planner.db', 'planner.db-wal'])
    copyFileSync(join(old_data, name), join(copy, name));
  expect(read_old_server_location(old_data)).toMatchObject({ state: 'moved' });
  expect(read_old_server_location(copy)).toBeNull();
  expect(readdirSync(copy).sort()).toEqual(['planner.db', 'planner.db-wal']);
  expect(while_running.map(([name]) => name)).toContain('planner.db-wal');
  expect(launch_server_folders(root, HOME_MACHINE_ID, back)).toEqual(folders);
  expect(log()).toEqual(while_running);
  running.close();
  const stopped = contents();
  expect(stopped.map(([name]) => name)).toEqual(['files', 'planner.db']);
  expect(launch_server_folders(root, HOME_MACHINE_ID, back)).toEqual(folders);
  expect(contents()).toEqual(stopped);
  expect(work_folders_are_served(folders, back)).toBe(false);
  // An operator put a server that never moved into another folder. Its machine code follows it.
  old_server_database(old_data, { state: 'active', server_id: 'server-1' }).close();
  expect(launch_server_folders(root, HOME_MACHINE_ID, back)?.tickets).toBe(
    join(root, 'server-2/data/files/tickets'),
  );
  // Another identity in the same root keeps its own folders.
  expect(launch_server_folders(root, 'machine-b', socket)).toBeNull();
});
