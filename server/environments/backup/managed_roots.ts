import { dirname, join } from 'node:path';
import { CONNECTIONS_DIRECTORY } from '../../connections/configuration.ts';
import { restored_mark } from '../../connections/home_files.ts';
import { memory_backup } from '../../memory/backup.ts';
import type { ManagedRootName } from './contracts.ts';

/** The folders beside a database that a backup or a restore can hold. The path has no links. */
export function managed_roots(database: string): Record<ManagedRootName, string> {
  const parent = dirname(database);
  return {
    files: join(parent, 'files'),
    'worker-settings': join(parent, 'worker-settings'),
    skills: join(parent, 'skills'),
    connections: join(parent, CONNECTIONS_DIRECTORY),
    memory: memory_backup(database).folder,
  };
}
/** What a restore by hand leaves for the next start. A new folder comes before its mark. */
export function restore_marks(database: string): string[] {
  const { connections } = managed_roots(database);
  return [connections, restored_mark(connections), memory_backup(database).load_copy_mark];
}
