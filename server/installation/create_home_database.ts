import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createDatabaseFromSeed, checkpointDatabase } from '../core/database/index.ts';
import type { ApplicationSchemaSeed } from '../core/database/contracts.ts';
import { issue_home_machine_credential } from '../machines/executor_credentials.ts';
import { credential_path, write_credential } from '../executor/credential_file.ts';
import { begin_home_setup } from '../home_setup/data.ts';
import { bootstrap_application } from '../environments/bootstrap.ts';
import { timezone } from '../measures/logic/dates.ts';

/** Creates the database of a new home. An existing path is refused. */
export async function create_home_database(path: string, machine_root?: string): Promise<void> {
  const seed = JSON.parse(
    readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
  ) as ApplicationSchemaSeed;
  const zone = process.env.REGULAR_STAFF_INSTALL_OWNER_TIME_ZONE;
  const owner_time_zone = zone === undefined ? undefined : timezone(zone);
  const database = createDatabaseFromSeed(path, seed, (tx) =>
    bootstrap_application(tx, Math.floor(Date.now() / 1000), owner_time_zone),
  );
  try {
    if (machine_root) {
      if (!isAbsolute(machine_root) || machine_root.includes('\0'))
        throw new Error('Expected an absolute machine state path');
      const grant = database.write((tx) => issue_home_machine_credential(tx, process.platform));
      await write_credential(credential_path(machine_root), grant.credential);
      writeFileSync(
        join(machine_root, 'identity.json'),
        JSON.stringify({ machine_id: grant.machine_id }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
    }
    begin_home_setup(path);
    checkpointDatabase(database, 'TRUNCATE');
  } finally {
    database.close();
  }
}
