/** What a machine could not finish at the removal of an account or of the whole machine. A person closes each notice. */
import { newId } from '../core/ids.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { AgentAccountFolder } from '../executor/wire.generated.ts';
import { machine_is_removed } from '../machines/data.ts';
import { OWNER, find_account } from './index.ts';
import { can_sign_out, removed_accounts } from './removal.ts';

export interface RemovalNotice {
  readonly notice_id: string;
  readonly program: string;
  readonly account_name: string;
  readonly machine_name: string;
  readonly text: string;
}
type Kind = 'sign_out_failed' | 'login_stays';

/** How many other work folders stay is no new reason, so it opens no closed notice. */
const without_count = (reason: string | null) => reason?.replace(/ And \d+ more\.$/, '');

/** Saves what a machine says about its folders. It can say the same again at each question. */
export function keep_removal_reports(
  tx: TransactionSql,
  machine_id: string,
  folders: readonly AgentAccountFolder[],
  now: number,
): void {
  /** All added accounts leave a removed machine, also those that the person keeps elsewhere. */
  const leaves = (program: string, account_id: string) =>
    machine_is_removed(tx, machine_id)
      ? account_id !== program && find_account(tx, account_id)?.program === program
      : removed_accounts(tx, [{ program, account_id }]).length > 0;
  for (const { program, account_id, outcome, stays_because } of folders) {
    if (outcome === undefined && stays_because === undefined) continue;
    if (!leaves(program, account_id)) continue;
    const add = (kind: Kind, reason: string | null) => {
      const before = tx.get<{ notice_id: string; reason: string | null }>(
        'SELECT notice_id,reason FROM removal_notices WHERE account_id=? AND machine_id=? AND kind=?',
        [account_id, machine_id, kind],
      );
      if (before === undefined)
        tx.run(
          `INSERT INTO removal_notices(notice_id,account_id,machine_id,kind,reason,created_at)
           VALUES(?,?,?,?,?,?)`,
          [newId('rn'), account_id, machine_id, kind, reason, now],
        );
      else if (before.reason !== reason)
        tx.run(
          `UPDATE removal_notices SET reason=?${without_count(before.reason) === without_count(reason) ? '' : ',closed_at=NULL'} WHERE notice_id=?`,
          [reason, before.notice_id],
        );
    };
    if (stays_because !== undefined) add('login_stays', stays_because);
    if (outcome === undefined) continue;
    // With both, the login is gone and only unsaved work holds the folder.
    if (stays_because === undefined)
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
  const text = `The login of "${account_name}" is deleted on ${machine_name}, but the machine did not sign it out. If no other account uses this login, end the session on the provider's website.`;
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
       WHERE n.closed_at IS NULL AND (m.removed_at_ms IS NULL OR n.kind='sign_out_failed') AND a.owner_kind=? AND a.owner_id=?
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
