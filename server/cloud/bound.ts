/** The cloud computers of a home, for the parts that have only its database. */
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { KeptCloudWork } from '../shared/cloud.ts';
import type { CloudComputers, CloudDestination } from './index.ts';

/** The destination that asks for a new cloud computer. */
export const CLOUD_DESTINATION = 'cloud';
const homes = new WeakMap<Database, CloudComputers>();

export function bind_cloud_computers(database: Database, computers: CloudComputers): void {
  homes.set(database, computers);
}
export function cloud_computers(database: Database): CloudComputers {
  const computers = homes.get(database);
  if (!computers) throw new PlannerError('validation', 'This home has no cloud computers.');
  return computers;
}
/** Null while people and agents cannot choose the cloud. */
export async function cloud_destination(database: Database): Promise<CloudDestination | null> {
  return (await homes.get(database)?.destination()) ?? null;
}
/** Does nothing for an ordinary machine. */
export async function awake(database: Database, machine_id: string): Promise<void> {
  await homes.get(database)?.awake(machine_id);
}
/** The caller names the machine in its Ticket in the same write. */
export function with_machine<T extends Record<string, unknown>>(
  database: Database,
  tx: TransactionSql,
  request: T,
): T {
  return request.machine_id === CLOUD_DESTINATION
    ? { ...request, machine_id: cloud_computers(database).reserve(tx) }
    : request;
}
/** Null for an ordinary machine. */
export async function cloud_kept_work(
  database: Database,
  machine_id: string,
): Promise<KeptCloudWork | null> {
  return (await homes.get(database)?.kept_work(machine_id)) ?? null;
}
/** After the deletion of its Ticket, when a person agreed to lose what `cloud_kept_work` said. */
export async function delete_cloud_computer(database: Database, machine_id: string): Promise<void> {
  await homes
    .get(database)
    ?.delete_checked(machine_id)
    .catch((error: unknown) => console.warn(`Cloud computer ${machine_id} stays`, error));
}
