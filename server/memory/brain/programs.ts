import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applicationRootFromEnvironment } from '../../core/config.ts';

/** The release holds these at a fixed version. `../release_programs.ts` puts them there. */
export interface MemoryPrograms {
  readonly gbrain: string;
  /** The skills of GBrain at the same version. */
  readonly skills: string;
  postgres(
    name:
      | 'initdb'
      | 'postgres'
      | 'pg_ctl'
      | 'pg_isready'
      | 'createdb'
      | 'dropdb'
      | 'pg_dump'
      | 'pg_restore',
  ): string;
}
export const MEMORY_PROGRAMS_DIRECTORY = 'memory_programs';

/** Null in a checkout, and in a package without the programs. */
export function memory_programs(
  environment: NodeJS.ProcessEnv = process.env,
): MemoryPrograms | null {
  const root = join(applicationRootFromEnvironment(environment), MEMORY_PROGRAMS_DIRECTORY);
  const gbrain = join(root, 'gbrain/gbrain');
  if (!existsSync(gbrain)) return null;
  return {
    gbrain,
    skills: join(root, 'gbrain/skills'),
    postgres: (name) => join(root, 'postgres/bin', name),
  };
}
export const shipped_gbrain_version = (): string =>
  gbrain_version_in(new URL('../release.json', import.meta.url));
/** Null for an app without the memory. */
export function gbrain_version_of_app(app: string): string | null {
  const release = join(app, 'server/memory/release.json');
  return existsSync(release) ? gbrain_version_in(release) : null;
}
const gbrain_version_in = (release: string | URL): string =>
  (JSON.parse(readFileSync(release, 'utf8')) as { gbrain: { version: string } }).gbrain.version;
