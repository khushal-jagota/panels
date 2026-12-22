import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { LISTED_DEVICE_KINDS, type DeviceKind, type DevicesView } from './contracts.ts';
import type { MachineIcon } from '../machines/contracts.ts';

const listed = new Set<string>(LISTED_DEVICE_KINDS);

/** This device first, then the most recently used. */
export function list_devices(sql: ReadSql, caller: ClientIdentity | null): DevicesView {
  const home = sql.get<{ name: string; icon: MachineIcon }>(
    'SELECT name,icon FROM machines WHERE is_home=1',
  )!;
  const devices = sql
    .all<{
      kind: DeviceKind;
      device_id: string;
      identity_json: string;
      first_seen_at: number;
      last_seen_at: number;
    }>(
      `SELECT kind,device_id,identity_json,first_seen_at,last_seen_at FROM client_versions
      WHERE removed_at IS NULL AND kind IN (${LISTED_DEVICE_KINDS.map(() => '?').join(',')})
      ORDER BY last_seen_at DESC,kind,device_id`,
      [...LISTED_DEVICE_KINDS],
    )
    .map((row) => {
      const identity = JSON.parse(row.identity_json) as ClientIdentity;
      return {
        kind: row.kind,
        device_id: row.device_id,
        name: identity.name ?? null,
        added_at: row.first_seen_at,
        last_used_at: row.last_seen_at,
        this_device: caller?.kind === row.kind && caller.device_id === row.device_id,
      };
    });
  return {
    home: { name: home.name, icon: home.icon },
    devices: [
      ...devices.filter((device) => device.this_device),
      ...devices.filter((device) => !device.this_device),
    ],
  };
}

/** Mark an app removed. Its next request or socket is refused, and it erases itself. */
export function remove_device(
  tx: TransactionSql,
  device: { kind: string; device_id: string },
  caller: ClientIdentity | null,
  now: number,
): void {
  if (caller?.kind === device.kind && caller.device_id === device.device_id)
    throw new PlannerError('validation', 'Remove this device from another device.');
  const removed =
    listed.has(device.kind) &&
    tx.run(
      'UPDATE client_versions SET removed_at=? WHERE kind=? AND device_id=? AND removed_at IS NULL',
      [now, device.kind, device.device_id],
    ).changes > 0;
  if (!removed) throw new PlannerError('not_found', 'That device is not on the Devices list.');
  // Its notifications stop now. Queued deliveries and Live Activities go with their token.
  // A record without a device id is from before the ids, so it can be this app's. The other
  // iPhones and browsers register again at their next start.
  if (device.kind === 'ios')
    tx.run(
      'DELETE FROM notification_apns_devices WHERE client_device_id=? OR client_device_id IS NULL',
      [device.device_id],
    );
  if (device.kind === 'browser')
    tx.run(
      'DELETE FROM notification_push_subscriptions WHERE client_device_id=? OR client_device_id IS NULL',
      [device.device_id],
    );
}
