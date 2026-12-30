/** The only writer of `check_waits`. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Principal } from '../../core/contracts.ts';
import { mark_changed } from '../../conversation/publication/persistence.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { withdraw_check_result, write_check_result } from '../../needs/data.ts';
import type { BranchRules } from '../access.ts';
import { pull_request_url } from '../pull_request_checks.ts';
import type { PullRequestName } from '../pull_request_checks.ts';

export type WaitingAgent = Principal & { readonly kind: 'chief' | 'manager' | 'ticket' };
interface Row {
  readonly id: string;
  readonly actor_kind: WaitingAgent['kind'];
  readonly actor_id: string;
  readonly account_id: string;
  readonly repository: string;
  readonly number: number;
  readonly required_checks: string | null;
  readonly seen: string | null;
  readonly started_at: number;
}
/** A result that a later look must confirm. */
export interface SeenResult {
  readonly at: number;
  readonly result: string;
}
export interface CheckWait extends PullRequestName {
  readonly id: string;
  readonly agent: WaitingAgent;
  readonly account_id: string;
  /** Null until GitHub gave them. */
  readonly rules: BranchRules | null;
  readonly seen: SeenResult | null;
  readonly started_at: number;
}
const wait_of = ({ actor_kind, actor_id, required_checks, seen, ...row }: Row): CheckWait => ({
  ...row,
  agent: { kind: actor_kind, id: actor_id },
  rules: required_checks === null ? null : (JSON.parse(required_checks) as BranchRules),
  seen: seen === null ? null : (JSON.parse(seen) as SeenResult),
});
const subject = (pull: PullRequestName) => `${pull.repository}#${pull.number}`;

export const read_waits = (sql: ReadSql): CheckWait[] =>
  sql.all<Row>('SELECT * FROM check_waits ORDER BY started_at,id').map(wait_of);
export function read_wait(sql: ReadSql, id: string): CheckWait | null {
  const row = sql.get<Row>('SELECT * FROM check_waits WHERE id=?', [id]);
  return row ? wait_of(row) : null;
}
/** The screens show that the agent waits, so its conversation publishes its state again. */
function publish_state(tx: TransactionSql, { kind, id }: Pick<WaitingAgent, 'kind' | 'id'>): void {
  const row = tx.get<{ conversation_id: string | null }>(
    kind === 'ticket'
      ? 'SELECT conversation_id FROM tickets WHERE id=?'
      : "SELECT conversation_id FROM agents WHERE agent_key='manager_'||?",
    [id],
  );
  if (row?.conversation_id) mark_changed(tx, row.conversation_id);
}
/** Also takes back a result that did not reach the agent yet, because it can be about an old commit. */
export function end_wait(tx: TransactionSql, agent: WaitingAgent, pull: PullRequestName): void {
  tx.run(
    'DELETE FROM check_waits WHERE actor_kind=? AND actor_id=? AND repository=? AND number=?',
    [agent.kind, agent.id, pull.repository, pull.number],
  );
  publish_state(tx, agent);
  withdraw_check_result(tx, agent, subject(pull));
}
export function start_wait(tx: TransactionSql, wait: Omit<CheckWait, 'id'>): void {
  end_wait(tx, wait.agent, wait);
  tx.run(
    'INSERT INTO check_waits(id,actor_kind,actor_id,account_id,repository,number,required_checks,seen,started_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [
      randomUUID(),
      wait.agent.kind,
      wait.agent.id,
      wait.account_id,
      wait.repository,
      wait.number,
      wait.rules && JSON.stringify(wait.rules),
      wait.seen && JSON.stringify(wait.seen),
      wait.started_at,
    ],
  );
}
export function save_look(
  tx: TransactionSql,
  wait: CheckWait,
  { rules, seen }: Pick<CheckWait, 'rules' | 'seen'>,
): void {
  // Each write tells every open screen to look again.
  if (isDeepStrictEqual({ rules, seen }, { rules: wait.rules, seen: wait.seen })) return;
  tx.run('UPDATE check_waits SET required_checks=?,seen=? WHERE id=?', [
    rules && JSON.stringify(rules),
    seen && JSON.stringify(seen),
    wait.id,
  ]);
}
/** The end of the wait and its message are one write, so the agent hears it exactly once. */
export function tell_agent(tx: TransactionSql, wait: CheckWait, words: string, now: number): void {
  end_wait(tx, wait.agent, wait);
  write_check_result(tx, wait.agent, subject(wait), `${pull_request_url(wait)}: ${words}`, now);
}
/** Nobody hears the result for a finished Ticket or for a Manager that is gone. */
export function drop_waits_of_nobody(tx: TransactionSql): void {
  const dropped = tx.all<{ kind: WaitingAgent['kind']; id: string }>(
    `DELETE FROM check_waits WHERE
      (actor_kind='ticket' AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.id=actor_id AND t.stage!='done'))
      OR (actor_kind='manager' AND NOT EXISTS (SELECT 1 FROM managers m WHERE m.id=actor_id AND m.archived_at IS NULL))
      RETURNING actor_kind AS kind,actor_id AS id`,
  );
  for (const agent of dropped) publish_state(tx, agent);
}
