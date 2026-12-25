/**
 * The pause's child process: the database copy, its integrity check, and the complete checksum
 * list. The first two block their thread, so the server can end them only with their process.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONNECTIONS_DATABASE_FILE } from '../connections/configuration.ts';
import { onlineBackup, verifyDatabaseIntegrity } from '../core/database/index.ts';
import { server_state_manifest } from '../environments/server_state/inventory.ts';
import { refresh_memory_copy } from '../memory/copy.ts';
import { MemoryFolder } from '../memory/folder.ts';
import { left_out_list } from './logic/run.ts';
import type { StateCopyRequest, StateCopyResponse } from './state_copy.ts';

const { paths, copy } = JSON.parse(process.argv[2]!) as StateCopyRequest;
let response: StateCopyResponse;
try {
  await onlineBackup(paths.database_path, copy);
  verifyDatabaseIntegrity(copy);
  const logins = join(paths.server_root, CONNECTIONS_DATABASE_FILE);
  if (existsSync(logins)) {
    const logins_copy = join(dirname(copy), CONNECTIONS_DATABASE_FILE);
    mkdirSync(dirname(logins_copy), { mode: 0o700 });
    await onlineBackup(logins, logins_copy);
  }
  await refresh_memory_copy(new MemoryFolder(paths.database_path));
  const left_out: string[] = [];
  const manifest = await server_state_manifest(paths, {
    database_copy: copy,
    leave_out: (path) => left_out.push(path),
  });
  response = { manifest, ...left_out_list(left_out) };
} catch (error) {
  response = { error: error instanceof Error ? error.message : String(error) };
}
process.send!(response, undefined, undefined, () => process.disconnect());
