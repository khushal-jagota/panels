/** A person says "this is my home now". Machines then accept this home and refuse every other copy. */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { checkpointDatabase, createDatabase } from '../core/database/index.ts';
import { executor_link_socket_path, is_executor_link_of } from '../core/http/executor_link.ts';
import { refuse_unfinished_restore } from '../environments/backup/unfinished_restore.ts';
import { linux_machine_root, unit_directory } from '../installation/service_definition.ts';
import { every_form, INSTALLED_NAMES } from '../installation/names.ts';
import { valid_uuid } from '../execution_identity.ts';
import { credential_path, read_credential } from '../executor/credential_file.ts';
import { executor_paths } from '../executor/machine/configuration.ts';
import { mac_installation_paths } from '../executor/machine/platform.ts';
import { usual_server_roots } from '../executor/machine/server_move/logic.ts';
import { issue_home_machine_credential } from '../machines/executor_credentials.ts';
import { SERVER_MOVE_ATTEMPT_FILE, SERVER_MOVE_HELD_FILE } from '../server_move/contracts.ts';
import type { MachineServerRecord } from './contracts.ts';
import { read_server_location } from './data.ts';
import { MachineServerLink } from './machine.ts';

interface LocalMachine {
  readonly machine_id: string;
  readonly credential: string;
  readonly link: MachineServerLink;
  readonly saved: MachineServerRecord;
}

/** Machine code that came with a home has its identity in a file. Joined code has it in its start file. */
function saved_machine_id(root: string, joined_root: string, account_home: string): string | null {
  const identity = join(root, 'identity.json');
  if (existsSync(identity))
    return (JSON.parse(readFileSync(identity, 'utf8')) as { machine_id: string }).machine_id;
  if (root !== joined_root) return null;
  const mac = process.platform === 'darwin';
  const files = mac
    ? [mac_installation_paths(account_home, root).plist]
    : every_form(INSTALLED_NAMES.linux_joined_machine_service).map((name) =>
        join(unit_directory(account_home), name),
      );
  for (const file of files) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (!mac && linux_machine_root(text, account_home) !== root) continue;
    return /--executor-id(?:<\/string>\s*<string>|"?\s+"?)([0-9a-f-]{36})/.exec(text)?.[1] ?? null;
  }
  return null;
}

/** The machine code on this computer that belongs to this home. */
async function find_local_machine(
  database_path: string,
  server_id: string,
  account_home: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<LocalMachine> {
  const socket = executor_link_socket_path(database_path);
  const installed_with_home = join(dirname(dirname(database_path)), 'machine/data');
  const joined_root = executor_paths({ ...environment, HOME: account_home }).root;
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const first_homes = usual_server_roots(platform, account_home).map((folder) =>
    join(folder, 'machine/data'),
  );
  const found: (LocalMachine & { readonly root: string })[] = [];
  for (const root of new Set([installed_with_home, joined_root, ...first_homes])) {
    const credential = await read_credential(credential_path(root));
    const machine_id = saved_machine_id(root, joined_root, account_home);
    if (credential === null || machine_id === null || !valid_uuid(machine_id)) continue;
    const link = new MachineServerLink(root, socket);
    found.push({ root, machine_id, credential, link, saved: link.current() });
  }
  const machine =
    found.find(
      ({ saved }) =>
        saved.server_id !== null && is_executor_link_of(saved.server_url, database_path),
    ) ??
    found.find(({ root }) => root === installed_with_home) ??
    found.find(({ saved }) => saved.server_id === server_id);
  if (machine === undefined)
    throw new Error(
      'Nothing changed. The machine code of this home was not found on this computer. Run this command in the account that runs Regular Staff. If the data of the machine code is in another folder, set REGULAR_STAFF_EXECUTOR_ROOT to that folder first.',
    );
  return machine;
}

/** The home and its machine code must be stopped. */
export async function take_over_machines(
  database_path: string,
  account_home: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<{ readonly move_number: number; readonly machine_name: string }> {
  refuse_unfinished_restore(database_path);
  const database = createDatabase(database_path);
  try {
    const location = database.read(read_server_location);
    if (location === null) throw new Error('The database has no server identity.');
    const { server_id } = location;
    const local = await find_local_machine(database_path, server_id, account_home, environment);
    const { machine_id } = local;
    const move_number = Math.max(
      Math.floor(Date.now() / 1000),
      location.move_number + 1,
      local.saved.server_id === server_id ? local.saved.highest_move_number + 1 : 0,
    );
    const machine_name = database.write((tx) => {
      tx.run("UPDATE server_link SET move_number=?,server_url=NULL,state='active'", [move_number]);
      tx.run(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,?,'server','jade',0) ON CONFLICT(machine_id) DO NOTHING",
        [machine_id, hostname()],
      );
      tx.run('UPDATE machines SET is_home=(machine_id=?)', [machine_id]);
      issue_home_machine_credential(tx, process.platform, local.credential);
      return tx.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [machine_id])!
        .name;
    });
    checkpointDatabase(database, 'TRUNCATE');
    local.link.take_over({
      server_id,
      highest_move_number: move_number,
      server_url: executor_link_socket_path(database_path),
    });
    // An unfinished move would hold this home at its next start.
    for (const name of [SERVER_MOVE_HELD_FILE, SERVER_MOVE_ATTEMPT_FILE])
      rmSync(join(dirname(database_path), name), { force: true });
    return { move_number, machine_name };
  } finally {
    database.close();
  }
}
