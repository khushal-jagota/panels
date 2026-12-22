/** Boot-only cleanup. The caller holds runtime ownership and admits no transfers yet. */
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolve_path_sync } from './path_resolution.ts';

/** Runs at every start. Delete only what no row or reader points at. */
export async function clear_abandoned_server_state(database_path: string): Promise<void> {
  const server_root = dirname(resolve_path_sync(database_path));
  for (const path of [
    // Before the first route starts, every upload from an earlier run is abandoned.
    join(server_root, 'executor-uploads'),
    join(server_root, 'executor-upload-archive'),
    join(server_root, 'cache', 'git-mirrors'),
  ])
    await rm(path, { recursive: true, force: true });
}
