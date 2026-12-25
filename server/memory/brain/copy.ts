import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import type { MemoryFolder } from '../folder.ts';
import { MemoryPostgres } from './postgres.ts';
import { memory_programs } from './programs.ts';

/** GBrain ties these to one folder on one machine, so they are false in a copy. */
const OWNER_MARKS: ReadonlySet<string> = new Set(['.gbrain-owner.json', '.gbrain-managed']);

/** `gbrain backup create` refuses on Postgres. GBrain names pg_dump and the page files. */
export async function write_memory_copy(
  folder: MemoryFolder,
  postgres: Pick<MemoryPostgres, 'dump'>,
  destination = folder.copy,
): Promise<void> {
  const next = `${destination}.new`;
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { recursive: true, mode: 0o700 });
  await postgres.dump(join(next, 'database.dump'));
  await cp(folder.pages, join(next, 'pages'), {
    recursive: true,
    preserveTimestamps: true,
    filter: (path) => !OWNER_MARKS.has(relative(folder.pages, path)),
  });
  await cp(folder.files, join(next, 'files'), { recursive: true, preserveTimestamps: true });
  await cp(folder.choices_file, join(next, 'choices.json'));
  await writeFile(
    join(next, 'version.json'),
    JSON.stringify({ gbrain_version: folder.read_state()?.gbrain_version ?? null }) + '\n',
  );
  await rm(destination, { recursive: true, force: true });
  await rename(next, destination);
}
export function copy_version(copy: string): string | null {
  const path = join(copy, 'version.json');
  if (!existsSync(path)) return null;
  return (JSON.parse(readFileSync(path, 'utf8')) as { gbrain_version: string | null })
    .gbrain_version;
}

/**
 * Only `memory_backup` uses this, from another process. While the memory is off, its
 * last copy is still the present state.
 */
export async function copy_running_brain(folder: MemoryFolder): Promise<void> {
  const state = folder.read_state();
  const port = MemoryPostgres.running_port(folder);
  const programs = memory_programs();
  if (state === null || port === null || programs === null) return;
  await write_memory_copy(
    folder,
    new MemoryPostgres(
      folder,
      programs,
      new ChildProcesses(),
      state.database_password,
      undefined,
      port,
    ),
  );
}
