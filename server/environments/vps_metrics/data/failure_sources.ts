import { ORIGINAL_MAC_MACHINE_ID } from '../../../execution_identity.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { list_machines } from '../../../machines/data.ts';
import { read_presence } from '../../../executor/home_presence_store.ts';
import { judge_presence } from '../../../executor/logic/presence.ts';
import type { FailureSource } from '../../../failure_records/contracts.ts';
import type { ClientIdentity } from '../../../client_versions/contracts.ts';

/** Availability and support come from independent observations, never from a lack of failures. */
export function failure_sources(
  sql: ReadSql,
  now: number,
  original: string | null,
): FailureSource[] {
  const clients = sql
    .all<{ identity_json: string; last_seen_at: number }>(
      "SELECT identity_json,last_seen_at FROM client_versions WHERE kind IN ('desktop','machine') AND removed_at IS NULL ORDER BY first_seen_at,device_id",
    )
    .map((row) => ({
      identity: JSON.parse(row.identity_json) as ClientIdentity,
      at: row.last_seen_at * 1000,
    }));
  const sources: FailureSource[] = list_machines(sql).map(({ machine_id, name }) => {
    const presence = read_presence(sql, machine_id);
    const client = clients.find(
      (c) =>
        c.identity.kind === 'machine' &&
        (c.identity.device_id === original ? ORIGINAL_MAC_MACHINE_ID : c.identity.device_id) ===
          machine_id,
    );
    return {
      client_kind: 'machine',
      device_id: machine_id,
      name,
      contact: judge_presence(presence, now).presence,
      last_contact_at_ms: presence?.last_contact_at_ms ?? presence?.last_lease_at_ms ?? null,
      supported:
        client &&
        (!presence?.identity || presence.identity.application_revision === client.identity.version)
          ? Boolean(client.identity.failure_records_version)
          : null,
    };
  });
  for (const { identity, at } of clients) {
    if (identity.kind === 'desktop')
      sources.push({
        client_kind: 'desktop',
        device_id: identity.device_id,
        name: identity.name ?? 'Mac app',
        contact: null,
        last_contact_at_ms: at,
        supported: Boolean(identity.failure_records_version),
      });
  }
  return sources;
}
