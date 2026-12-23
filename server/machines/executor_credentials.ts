import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { home_machine_id } from './home.ts';
import type { MachineCredentialGrant } from './contracts.ts';
import { MACHINE_REMOVED_CODE } from './contracts.ts';
import { machine_is_removed, validated_machine_name } from './data.ts';

function forbidden(): PlannerError {
  return new PlannerError('agent_forbidden', 'Executor credential is required or invalid');
}
function digest(credential: string): string {
  return createHash('sha256').update(credential).digest('hex');
}
function matches(verifier: string | null, credential: string): boolean {
  const supplied = Buffer.from(digest(credential));
  const stored = Buffer.from(verifier ?? '');
  return stored.length === supplied.length && timingSafeEqual(stored, supplied);
}
/** Trial authentication cannot enroll a machine or change its saved platform. */
export function verify_enrolled_executor(
  sql: ReadSql,
  machine_id: string,
  credential: string,
  /** Only the report of the work that a removed machine kept sets this. */
  also_removed = false,
): string | null {
  const row = sql.get<{
    credential_sha256: string | null;
    platform: string;
    removed_at_ms: number | null;
  }>(
    `SELECT c.credential_sha256, c.platform, m.removed_at_ms
     FROM machine_executor_credentials c JOIN machines m USING (machine_id)
     WHERE c.machine_id=?`,
    [machine_id],
  );
  if (!row || !matches(row.credential_sha256, credential)) throw forbidden();
  if (row.removed_at_ms !== null) {
    if (also_removed) return null;
    throw new PlannerError(MACHINE_REMOVED_CODE, 'This machine was removed from Regular Staff.');
  }
  return row.platform;
}
function require_platform(value: unknown): asserts value is 'darwin' | 'linux' {
  if (value !== 'darwin' && value !== 'linux')
    throw new PlannerError('validation', 'Executor platform must be darwin or linux');
}

export function authenticate_executor(
  database: Database,
  machine_id: string,
  credential: string | null,
  authenticated_platform: string | null = null,
  also_removed = false,
): string {
  if (credential === null) throw forbidden();
  const saved = database.read((sql) =>
    verify_enrolled_executor(sql, machine_id, credential, also_removed),
  );
  if (authenticated_platform === null) return machine_id;
  require_platform(authenticated_platform);
  if (saved === null || saved === authenticated_platform) return machine_id;
  try {
    // Removal or credential replacement can occur after the read.
    database.write((tx) =>
      tx.run(
        `UPDATE machine_executor_credentials SET platform=?
       WHERE machine_id=? AND credential_sha256=? AND platform<>?
       AND EXISTS (SELECT 1 FROM machines WHERE machine_id=? AND removed_at_ms IS NULL)`,
        [
          authenticated_platform,
          machine_id,
          digest(credential),
          authenticated_platform,
          machine_id,
        ],
      ),
    );
  } catch (error) {
    console.error('Could not save the machine platform.', machine_id, error);
  }
  return machine_id;
}

function issue(
  tx: TransactionSql,
  machine_id: string,
  credential = randomBytes(32).toString('base64url'),
): MachineCredentialGrant {
  const issued_at_ms = Date.now();
  tx.run(
    'UPDATE machine_executor_credentials SET credential_sha256=?,issued_at_ms=?,issued_incarnation=NULL,legacy_closed_at_ms=COALESCE(legacy_closed_at_ms,?),pending_credential=NULL WHERE machine_id=?',
    [digest(credential), issued_at_ms, issued_at_ms, machine_id],
  );
  return { machine_id, credential, issued_at_ms };
}

export function register_machine(
  tx: TransactionSql,
  name: string,
  platform: unknown = 'darwin',
): MachineCredentialGrant {
  require_platform(platform);
  const display_name = validated_machine_name(name);
  const machine_id = randomUUID();
  tx.run(
    "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,?,'laptop','orchid',0)",
    [machine_id, display_name],
  );
  tx.run('INSERT INTO machine_executor_credentials(machine_id,platform) VALUES(?,?)', [
    machine_id,
    platform,
  ]);
  return issue(tx, machine_id);
}

export function issue_home_machine_credential(
  tx: TransactionSql,
  platform: unknown,
  credential?: string,
): MachineCredentialGrant {
  require_platform(platform);
  const home = home_machine_id(tx);
  tx.run(
    'INSERT INTO machine_executor_credentials(machine_id,platform) VALUES(?,?) ON CONFLICT(machine_id) DO NOTHING',
    [home, platform],
  );
  return issue(tx, home, credential);
}

export function has_home_credential(sql: ReadSql): boolean {
  return Boolean(
    sql.get<{ credential_sha256: string | null }>(
      'SELECT credential_sha256 FROM machine_executor_credentials WHERE machine_id=?',
      [home_machine_id(sql)],
    )?.credential_sha256,
  );
}

/** Recovering the first enrollment never rotates a previously issued machine secret. */
export function enroll_missing_home_machine(
  tx: TransactionSql,
  platform: string,
  credential: string,
): void {
  require_platform(platform);
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) throw new Error('Invalid home machine credential');
  if (has_home_credential(tx)) {
    verify_enrolled_executor(tx, home_machine_id(tx), credential);
    return;
  }
  issue_home_machine_credential(tx, platform, credential);
}

export function replace_credential(tx: TransactionSql, machine_id: string): MachineCredentialGrant {
  if (machine_id === home_machine_id(tx))
    return issue_home_machine_credential(tx, process.platform);
  if (machine_is_removed(tx, machine_id))
    throw new PlannerError('validation', 'This machine was removed. Add it again.');
  if (!tx.get('SELECT 1 FROM machine_executor_credentials WHERE machine_id=?', [machine_id]))
    throw new PlannerError('validation', 'Machine has no executor credential');
  return issue(tx, machine_id);
}

export function executor_platform(sql: ReadSql, machine_id: string): string {
  const row = sql.get<{ platform: string }>(
    'SELECT platform FROM machine_executor_credentials WHERE machine_id=?',
    [machine_id],
  );
  if (!row) throw new PlannerError('validation', 'Machine has no executor credential');
  return row.platform;
}
