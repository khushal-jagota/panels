/** What a removal of an added account does at home. Each machine deletes its own login later. */
import type { ConversationSystem } from '../conversation/contracts.ts';
import { forget } from '../conversation/account_readings/index.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { revoke_agents_of_account } from '../executor/data/agent_revocation.ts';
import { active as active_schedule } from '../schedules/rows.ts';
import type { SavedTicket } from '../schedules/contracts.ts';
import { agentReviewerChoice, reviewedStage } from '../shared/agentReviewer.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import type { StageDefinition, WorkflowDefinition } from '../worker_types/contracts.ts';
import { account_choices, change_account, find_account, type AgentAccount } from './index.ts';

export interface AccountUse {
  readonly running_agents: readonly { title: string }[];
  readonly managers: readonly { title: string }[];
  readonly open_ticket_count: number;
  readonly schedule_count: number;
  readonly reviewing_agent_count: number;
  readonly new_default_choices: readonly { account_id: string; name: string }[];
  readonly can_sign_out: boolean;
  readonly sign_out_warning?: string;
}
export interface AccountName {
  readonly program: string;
  readonly account_id: string;
}

/** What the person reads before the removal. A sign-out ends every login of the program, or not. */
export const can_sign_out = (program: string) =>
  built_in_driver_of(program)?.manifest.removal_sign_out?.ends === 'every_login';

/** The account that can go, or the refusal. A removed account comes back, so a repeat succeeds. */
function removable(sql: ReadSql, account_id: string): AgentAccount {
  const account = find_account(sql, account_id);
  if (account === undefined)
    throw new PlannerError('not_found', 'This account does not exist.', { account_id });
  if (built_in_driver_of(account.program)?.manifest.accounts_from)
    throw new PlannerError('validation', 'Remove this account on its local program.');
  if (account.account_id === account.program)
    throw new PlannerError('validation', 'The first account cannot be removed.', { account_id });
  return account;
}
function running_titles(sql: ReadSql, account_id: string): { title: string }[] {
  return sql
    .all<{ kind: string; id: string }>(
      `SELECT r.principal_kind AS kind,r.principal_id AS id
       FROM machine_runs r JOIN conversations c USING(conversation_id)
       WHERE c.account_id=? AND r.stop_state<>'closed' AND EXISTS(
         SELECT 1 FROM conversation_lifecycle_facts f
         WHERE f.conversation_id=r.conversation_id AND f.kind='turn' AND f.status='running')
       ORDER BY r.rowid`,
      [account_id],
    )
    .map(({ kind, id }) => {
      const title = (table: 'tickets' | 'managers', row: string) =>
        sql.get<{ title: string }>(`SELECT title FROM ${table} WHERE id=?`, [row])?.title ?? row;
      if (kind === 'ticket') return { title: title('tickets', id) };
      if (kind === 'reviewer')
        return { title: `Review of ${title('tickets', reviewedStage(id).ticket_id)}` };
      if (kind === 'manager') return { title: title('managers', id) };
      return { title: kind === 'chief' ? CHIEF_LABEL : 'Conversation' };
    });
}
export function account_use(sql: ReadSql, account_id: string): AccountUse {
  const account = removable(sql, account_id);
  const ids = account_choices(account);
  const sign_out_warning = built_in_driver_of(account.program)?.manifest.removal_sign_out?.warning;
  const reviews_with = (reviewer: unknown) =>
    typeof reviewer === 'string' && ids.includes(agentReviewerChoice(reviewer)?.account_id ?? '');
  const reviews_repair = ({ after_fail }: StageDefinition) =>
    after_fail !== 'repair' && after_fail?.some(({ reviewer }) => reviews_with(reviewer));
  const plan_reviews_with = (
    plan: Record<string, Principal | null>,
    stages: readonly StageDefinition[],
  ) =>
    stages.some((stage) => {
      const reviewer = plan[stage.id];
      return (reviewer?.kind === 'agent' && reviews_with(reviewer.id)) || reviews_repair(stage);
    });

  const tickets = sql.all<{ stage: string; stage_reviewers: string; workflow_json: string }>(
    "SELECT stage,stage_reviewers,workflow_json FROM tickets WHERE stage<>'done' AND (instr(stage_reviewers,?) OR instr(workflow_json,?))",
    [account_id, account_id],
  );
  const reviewed_tickets = tickets.filter((ticket) => {
    const { stages } = JSON.parse(ticket.workflow_json) as WorkflowDefinition;
    // The review of a stage that passed is over.
    const current = stages.findIndex(({ id }) => id === ticket.stage);
    const to_come = stages.slice(Math.max(0, current));
    return plan_reviews_with(JSON.parse(ticket.stage_reviewers), to_come);
  });
  const worker_types = sql
    .all<{ definition_json: string }>(
      'SELECT definition_json FROM worker_types WHERE instr(definition_json,?)',
      [account_id],
    )
    .filter(({ definition_json }) =>
      (JSON.parse(definition_json) as WorkflowDefinition).stages.some(
        (stage) => reviews_with(stage.reviewer) || reviews_repair(stage),
      ),
    );
  const schedules = sql
    .all<{ ticket: string }>(
      `SELECT s.ticket FROM manager_schedules s
       LEFT JOIN managers m ON s.actor_kind='manager' AND m.id=s.actor_id
       WHERE (${active_schedule}) AND s.next_at IS NOT NULL AND instr(s.ticket,?)`,
      [account_id],
    )
    .map((row) => JSON.parse(row.ticket) as SavedTicket)
    .filter(
      ({ input, reviewers, workflow }) =>
        (typeof input.employee_account_id === 'string' &&
          ids.includes(input.employee_account_id)) ||
        plan_reviews_with(reviewers, workflow.stages),
    );
  return {
    running_agents: ids.flatMap((id) => running_titles(sql, id)),
    managers: sql.all<{ title: string }>(
      `SELECT title FROM managers WHERE manager_account_id IN (${ids.map(() => '?').join(',')}) AND archived_at IS NULL ORDER BY title`,
      ids,
    ),
    open_ticket_count: sql.get<{ count: number }>(
      `SELECT count(*) AS count FROM tickets WHERE employee_account_id IN (${ids.map(() => '?').join(',')}) AND stage<>'done'`,
      ids,
    )!.count,
    schedule_count: schedules.length,
    reviewing_agent_count: reviewed_tickets.length + worker_types.length,
    // Older iPhone apps require this array.
    new_default_choices: [],
    can_sign_out: can_sign_out(account.program),
    ...(sign_out_warning ? { sign_out_warning } : {}),
  };
}

/** Returns the conversations whose agents must stop. */
function write_removal(tx: TransactionSql, account_id: string, now: number): string[] {
  const account = removable(tx, account_id);
  if (account.removed_at !== null) return [];
  // Keep the marker for old iPhone apps. Saved choices still name the removed account.
  if (account.is_default) change_account(tx, account.program, { is_default: true });
  tx.run('UPDATE agent_accounts SET removed_at=? WHERE account_id=?', [now, account_id]);
  return account_choices(account).flatMap((id) => {
    forget(tx, { account_id: id });
    return revoke_agents_of_account(tx, id, now);
  });
}
/** It does not wait for the proof of a stop, because a machine can be away for days. */
export function remove_account(
  services: { database: Database; conversations: ConversationSystem | undefined },
  options: { account_id: string; principal: Principal; now: number },
): void {
  const { account_id, principal, now } = options;
  const running = services.database.write((tx) => write_removal(tx, account_id, now));
  for (const conversation_id of running)
    void services.conversations
      ?.force_stop(conversation_id, { reason: 'account_removed', principal })
      .catch((error: unknown) =>
        console.error('Could not stop an agent of a removed account', conversation_id, error),
      );
}

/** Of these login folders, the ones that must go. An account that home does not know stays. */
export function removed_accounts(sql: ReadSql, asked: readonly AccountName[]): AccountName[] {
  return asked
    .filter(({ program, account_id }) => {
      const account = find_account(sql, account_id);
      return account?.removed_at != null && account.program === program && account_id !== program;
    })
    .map(({ program, account_id }) => ({ program, account_id }));
}
