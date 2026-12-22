import { dirname, resolve } from 'node:path';
import type { Config } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import { write_skill_home } from '../skills/sources.ts';
import { seed_chief_settings, seed_shared_skills } from '../worker_types/shipped.ts';
import { load_worker_runtime_definitions } from '../worker_types/configuration.ts';
export function initialize_worker_settings(database: Database, config: Config): void {
  database.write((tx) => {
    seed_shared_skills(tx);
    seed_chief_settings(tx);
  });
  database.read(load_worker_runtime_definitions);
  const parent = dirname(resolve(config.db_path));
  write_skill_home(database, parent);
}
