import { mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import { OWNERSHIP_FILE } from '../contracts.ts';
import type { FurtherCheckout, RecoveredMove, TicketHeads, WorkspaceMarker } from '../contracts.ts';
import { json, stat_sync, write_json_sync } from './shared.ts';

// The retirement record must outlive the private workspace and its ownership marker.
// Only logs survive the seven-day cleanup. Never store a repository URL here.
interface CheckoutRecord extends RecoveredMove {
  branch: string;
  revision: string;
  ticket_id: string;
  machine_id: string;
  further?: Record<string, FurtherCheckout>;
}

/** It names one machine's checkout, so it never goes to another machine with the Ticket's logs. */
const CHECKOUT_RECORD_NAME = '.panels-checkout.json';
export const CHECKOUT_RECORD = `${LOGS_DIRECTORY}/${CHECKOUT_RECORD_NAME}`;

export function checkout_record_path(root: string): string {
  const logs = join(root, LOGS_DIRECTORY);
  if (!stat_sync(logs)?.isDirectory()) throw new Error('Invalid Ticket logs directory');
  return join(logs, CHECKOUT_RECORD_NAME);
}

export function record_checkout(root: string, checkout: TicketHeads): void {
  const marker = JSON.parse(readFileSync(join(root, OWNERSHIP_FILE), 'utf8')) as WorkspaceMarker;
  const { ticket_id, machine_id, recovered_published_revision, recovered_move_id } = marker;
  mkdirSync(join(root, LOGS_DIRECTORY), { recursive: true });
  write_json_sync(checkout_record_path(root), {
    ticket_id,
    machine_id,
    recovered_published_revision,
    recovered_published_branch: marker.recovered_published_branch ?? marker.branch ?? undefined,
    recovered_move_id,
    branch: checkout.branch,
    revision: checkout.revision,
    further: Object.fromEntries(
      Object.entries(checkout.further).map(([name, { branch, revision }]) => [
        name,
        { ...marker.further?.[name], branch, revision },
      ]),
    ),
  } satisfies CheckoutRecord);
}

const is_folder_name = (name: string) => basename(name) === name && !['.', '..'].includes(name);
export async function read_checkout_record(
  root: string,
  marker: Pick<WorkspaceMarker, 'ticket_id' | 'machine_id'>,
): Promise<CheckoutRecord | null> {
  const path = checkout_record_path(root);
  const entry = stat_sync(path);
  if (!entry) return null;
  if (!entry.isFile()) throw new Error('Invalid Ticket checkout record');
  const record = await json<CheckoutRecord>(path);
  // Older machine code sent its own record to the home with the logs. It says nothing here.
  if (record.ticket_id === marker.ticket_id && record.machine_id !== marker.machine_id) return null;
  if (record.ticket_id !== marker.ticket_id || !record.branch || !record.revision)
    throw new Error('Ticket checkout record does not match this workspace');
  if (!record.further) return record;
  const further = Object.entries(record.further).filter(([name]) => is_folder_name(name));
  return { ...record, further: Object.fromEntries(further) };
}
