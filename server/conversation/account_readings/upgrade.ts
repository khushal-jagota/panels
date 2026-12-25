import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { empty_machine_snapshot } from '../../executor/backend_snapshot.ts';
import { model } from '../snapshot/catalogs/readers.ts';
import { usage_window } from '../backend_usage/logic/windows.ts';

export function account_readings_upgrade(tx: TransactionSql) {
  const machine_id = HOME_MACHINE_ID;
  const backend_key = parse_backend_instance_id('claude');
  const account_label = 'garden@example.com';
  const account_detail = 'max plan via claude.ai';
  const snapshot_json = JSON.stringify({
    ...empty_machine_snapshot(backend_key),
    installed: true,
    diagnoses: [],
    identity: {
      status: 'authenticated',
      account_label,
      detail: account_detail,
      login_command: null,
    },
    available_models: [model({ model_id: 'garden' })],
  });
  const read_at = '2026-12-01T10:00:00.000Z';
  const refresh_failure_json = JSON.stringify({
    failed_at: '2026-12-01T11:00:00.000Z',
    reason: 'Offline',
  });
  const capabilities_json = JSON.stringify({ can_sign_in: true, reports_allowance_usage: true });
  const usage_json = JSON.stringify({
    account_label,
    account_detail,
    observed_at: read_at,
    windows: [
      usage_window({
        id: 'seven_day',
        kind: 'seven_day',
        model_scope: null,
        used_percent: 37,
        resets_at: null,
      }),
    ],
    failure: {
      at: '2026-12-01T11:00:00.000Z',
      outcome: 'unavailable',
      detail: 'Offline',
      account_label,
    },
  });
  tx.run(
    'INSERT INTO machine_backend_snapshots(machine_id,backend_key,snapshot_json,read_at,refresh_failure_json) VALUES(?,?,?,?,?)',
    [machine_id, backend_key, snapshot_json, read_at, refresh_failure_json],
  );
  tx.run(
    'INSERT INTO machine_backend_state(machine_id,backend_key,capabilities_json,usage_json) VALUES(?,?,?,?)',
    [machine_id, backend_key, capabilities_json, usage_json],
  );
  const key = { machine_id, backend_key, account_id: backend_key };
  return {
    read: (sql: ReadSql) => ({
      cards: sql.all(
        'SELECT machine_id,backend_key,account_id,snapshot_json,read_at,refresh_failure_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
        [machine_id, backend_key],
      ),
      state: sql.all(
        'SELECT machine_id,backend_key,account_id,capabilities_json,usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine_id, backend_key],
      ),
    }),
    expected: {
      cards: [{ ...key, snapshot_json, read_at, refresh_failure_json }],
      state: [{ ...key, capabilities_json, usage_json }],
    },
  };
}
