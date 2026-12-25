/** What a machine could not finish at the removal of an account. A person closes each notice. */
import { newId } from '../core/ids.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { AgentAccountFolder } from '../executor/wire.generated.ts';
import { OWNER } from './index.ts';
import { can_sign_out, removed_accounts } from './removal.ts';

export interface RemovalNotice {
  readonly notice_id: string;
  readonly program: string;
  readonly account_name: string;
  readonly machine_name: string;
  readonly text: string;
}
type Kind = 'sign_out_failed' | 'login_stays';

/** Saves what a machine says about its folders. It can say the same again at each question. */
export function keep_removal_reports(
  tx: TransactionSql,
  machine_id: string,
  folders: readonly AgentAccountFolder[],
  now: number,
): void {
  for (const { program, account_id, outcome, stays_because } of folders) {
    if (outcome === undefined && stays_because === undefined) continue;
    if (removed_accounts(tx, [{ program, account_id }]).length === 0) continue;
    const add = (kind: Kind, reason: string | null) =>
      tx.run(
        `INSERT INTO removal_notices(notice_id,account_id,machine_id,kind,reason,created_at)
         VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,machine_id,kind) DO NOTHING`,
        [newId('rn'), account_id, machine_id, kind, reason, now],
      );
    if (stays_because !== undefined) add('login_stays', stays_because);
    if (outcome === undefined) continue;
    // The folder is gone now.
    tx.run(
      "DELETE FROM removal_notices WHERE account_id=? AND machine_id=? AND kind='login_stays'",
      [account_id, machine_id],
    );
    // For the other programs, the person already read that the provider can still list the login.
    if (outcome === 'sign_out_failed' && can_sign_out(program)) add('sign_out_failed', null);
  }
}

function text_of(notice: {
  kind: Kind;
  reason: string | null;
  account_name: string;
  machine_name: string;
  platform: string | null;
}): string {
  const { kind, reason, account_name, machine_name, platform } = notice;
  if (kind === 'login_stays')
    return `The login folder of "${account_name}" is still on ${machine_name}. The machine cannot delete it and tries again. ${reason}`;
  const text = `The login of "${account_name}" is deleted on ${machine_name}, but the sign-out failed. End the session on the provider's website.`;
  return platform === 'darwin' ? `${text} An entry can stay in the Keychain of the Mac.` : text;
}
export function list_removal_notices(sql: ReadSql): RemovalNotice[] {
  return sql
    .all<{
      notice_id: string;
      program: string;
      account_name: string;
      machine_name: string;
      platform: string | null;
      kind: Kind;
      reason: string | null;
    }>(
      `SELECT n.notice_id,a.backend_key AS program,a.name AS account_name,m.name AS machine_name,c.platform,n.kind,n.reason
       FROM removal_notices n JOIN agent_accounts a USING(account_id) JOIN machines m USING(machine_id)
       LEFT JOIN machine_executor_credentials c USING(machine_id)
       WHERE n.closed_at IS NULL AND m.removed_at_ms IS NULL AND a.owner_kind=? AND a.owner_id=?
       ORDER BY n.created_at,n.rowid`,
      [...OWNER],
    )
    .map((row) => ({
      notice_id: row.notice_id,
      program: row.program,
      account_name: row.account_name,
      machine_name: row.machine_name,
      text: text_of(row),
    }));
}
export function close_removal_notice(tx: TransactionSql, notice_id: string, now: number): void {
  const known = tx.get('SELECT 1 FROM removal_notices WHERE notice_id=?', [notice_id]);
  if (known === undefined)
    throw new PlannerError('not_found', 'This notice does not exist.', { notice_id });
  tx.run('UPDATE removal_notices SET closed_at=? WHERE notice_id=? AND closed_at IS NULL', [
    now,
    notice_id,
  ]);
}
