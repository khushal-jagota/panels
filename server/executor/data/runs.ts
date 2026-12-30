import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import { counter } from '../logic/counters.ts';
import { BackendSpawnFailed, RetainedBackendRun } from '../../conversation/backends/contracts.ts';
import type {
  ChildReference,
  RetainedRunSelection,
} from '../../conversation/backends/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { reviewedStage } from '../../shared/agentReviewer.ts';
import { account_for_start } from '../../agent_accounts/index.ts';
import { machine_unavailable_reason } from '../../tickets/locale_configuration.ts';
import { current_incarnation, require_incarnation_owner } from '../home_presence_store.ts';
import { ExecutorValidationError, decode_json } from '../protocol.ts';
import type { WireValue } from '../contracts.ts';
import {
  acting_child_owner,
  open_child_assignment,
  prepare_command_in_transaction,
  record_prompt_outcome_in_transaction,
} from './child_custody.ts';

export interface ChildOwner {
  readonly kind: 'ticket' | 'chief' | 'manager' | 'reviewer' | 'subagent' | 'conversation';
  readonly id: string;
}

/** The Ticket whose folder this child works in: its Worker, its sub-agent, or an agent that reviews it. */
export function workspace_ticket(
  owner: ChildOwner,
  start: ResolvedConversationStart,
): string | null {
  if (owner.kind === 'subagent')
    return (
      new Map(start.role_materials?.identity_environment_variables ?? []).get('PLAN_TICKET_ID') ??
      null
    );
  if (owner.kind === 'reviewer') return reviewedStage(owner.id).ticket_id;
  return owner.kind === 'ticket' ? owner.id : null;
}

export class ExecutorStore {
  readonly database: Database;
  readonly machine_id: string;
  constructor(database: Database, machine_id: string) {
    this.database = database;
    this.machine_id = machine_id;
  }
  retained_runs(selection?: RetainedRunSelection): readonly RetainedBackendRun[] {
    const parameters = [this.machine_id];
    let filter = '';
    if (selection === 'open') {
      filter = " AND r.stop_state<>'closed' AND r.stop_state<>'stopping'";
    } else if (selection) {
      filter = ' AND r.conversation_id=?';
      parameters.push(selection.conversation_id);
    }
    return this.database.read((sql) =>
      sql
        .all<{
          executor_incarnation: string;
          child_id: string;
          conversation_id: string;
          turn_number: string;
          delivery_uncertain: number;
          stop_state: string;
          current_incarnation: string | null;
          prompt_is_pending: number;
        }>(
          `SELECT r.executor_incarnation,r.child_id,r.conversation_id,CAST(r.turn_number AS TEXT) AS turn_number,r.delivery_uncertain,r.stop_state,p.executor_incarnation AS current_incarnation,EXISTS (SELECT 1 FROM conversation_lifecycle_facts f WHERE f.conversation_id=r.conversation_id AND f.turn_number=r.turn_number AND f.kind='attempt' AND f.identity='prompt:'||r.turn_number AND f.status='intent') AND EXISTS (SELECT 1 FROM conversation_lifecycle_facts f WHERE f.conversation_id=r.conversation_id AND f.turn_number=r.turn_number AND f.kind='turn' AND f.status='intent') AS prompt_is_pending FROM machine_runs AS r LEFT JOIN machine_presence AS p ON p.machine_id=r.machine_id WHERE r.machine_id=?${filter} ORDER BY r.rowid`,
          parameters,
        )
        .map((row) => {
          // Newest first through an index, so it stops at the prompt and reads no older command.
          const pending = row.prompt_is_pending
            ? sql.get<{ command_json: string; never_taken: number }>(
                "SELECT c.command_json,c.state='withdrawn' AND json_extract(c.outcome_json,'$.child_outcome.result.reason')='executor_process_replaced' AS never_taken FROM executor_commands c WHERE c.command_sequence IN (SELECT command_sequence FROM executor_commands WHERE conversation_id=?) AND c.executor_incarnation=? AND c.child_id=? AND c.turn_number=? AND c.operation='write_prompt' ORDER BY c.command_sequence DESC LIMIT 1",
                [row.conversation_id, row.executor_incarnation, row.child_id, row.turn_number],
              )
            : undefined;
          return new RetainedBackendRun({
            pending_prompt: pending
              ? (decode_json(pending.command_json, 'MailboxCommand').child_command ?? null)
              : null,
            prompt_never_taken: pending?.never_taken === 1,
            reference: {
              executor_incarnation: row.executor_incarnation,
              child_id: row.child_id,
              conversation_id: row.conversation_id,
            },
            turn: {
              conversation_id: row.conversation_id,
              turn_number: counter(row.turn_number),
            },
            delivery_uncertain: Boolean(row.delivery_uncertain),
            retirement_confirmed: row.stop_state === 'closed',
            stop_requested: row.stop_state === 'stopping',
            incarnation_current: row.executor_incarnation === row.current_incarnation,
          });
        }),
    );
  }
  unresolved_runs_of_replaced_incarnations(): readonly ChildReference[] {
    return this.database.read((sql) =>
      sql.all<ChildReference>(
        "SELECT r.executor_incarnation,r.child_id,r.conversation_id FROM machine_runs AS r LEFT JOIN machine_presence AS p ON p.machine_id=r.machine_id WHERE r.machine_id=? AND r.stop_state<>'closed' AND r.executor_incarnation IS NOT p.executor_incarnation ORDER BY r.rowid",
        [this.machine_id],
      ),
    );
  }
  prepare_command(command: WireValue<'ChildCommand'>): void {
    this.database.write((tx) => prepare_command_in_transaction(tx, command));
  }
  readonly prepare_command_in_transaction = prepare_command_in_transaction;
  record_prompt_outcome(
    command: WireValue<'ChildCommand'>,
    outcome: WireValue<'CommandOutcome'>,
  ): void {
    this.database.write((tx) => record_prompt_outcome_in_transaction(tx, command, outcome));
  }
  readonly record_prompt_outcome_in_transaction = record_prompt_outcome_in_transaction;
  register_child(
    child: ChildReference,
    principal_kind: ChildOwner['kind'],
    principal_id: string,
    now_ms: number,
    account_id?: string,
    program?: string,
  ): void {
    this.database.write((tx) => {
      const current = current_incarnation(tx, this.machine_id);
      if (current !== child.executor_incarnation)
        throw new BackendSpawnFailed(
          current !== null
            ? 'The machine process changed before this agent was assigned'
            : machine_unavailable_reason(this.machine_id, tx),
        );
      const existing = tx.get<{
        conversation_id: string;
        principal_kind: string;
        principal_id: string;
      }>(
        'SELECT conversation_id,principal_kind,principal_id FROM executor_child_assignments WHERE executor_incarnation=? AND child_id=?',
        [child.executor_incarnation, child.child_id],
      );
      if (existing) {
        if (
          existing.conversation_id !== child.conversation_id ||
          existing.principal_kind !== principal_kind ||
          existing.principal_id !== principal_id
        )
          throw new PlannerError('validation', 'Child assignment identity conflicts');
        return;
      }
      // The account can go after the check of the start and before this write.
      const named = tx.get<{ program: string; account_id: string }>(
        'SELECT backend_key AS program,account_id FROM conversations WHERE conversation_id=? AND account_id IS NOT NULL',
        [child.conversation_id],
      );
      const account =
        named &&
        account_for_start(tx, {
          program: program ?? named.program,
          account_id: account_id ?? named.account_id,
        });
      if (account && 'refusal' in account) throw new BackendSpawnFailed(account.refusal);
      const retained = tx.get<{ stop_state: string }>(
        'SELECT stop_state FROM machine_runs WHERE conversation_id=?',
        [child.conversation_id],
      );
      if (retained && retained.stop_state !== 'closed')
        throw new PlannerError(
          'validation',
          'An unresolved machine run already owns this conversation',
        );
      const turn = tx.get<{ turn_number: string }>(
        "SELECT CAST(COALESCE(MAX(turn_number),0) AS TEXT) AS turn_number FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='turn' AND status<>'intent'",
        [child.conversation_id],
      )!;
      tx.run(
        "INSERT INTO machine_runs(conversation_id,executor_incarnation,child_id,principal_kind,principal_id,turn_number,delivery_uncertain,stop_state,machine_id) VALUES(?,?,?,?,?,?,0,'open',?) ON CONFLICT(conversation_id) DO UPDATE SET executor_incarnation=excluded.executor_incarnation,child_id=excluded.child_id,principal_kind=excluded.principal_kind,principal_id=excluded.principal_id,machine_id=excluded.machine_id,turn_number=excluded.turn_number,delivery_uncertain=0,stop_state='open'",
        [
          child.conversation_id,
          child.executor_incarnation,
          child.child_id,
          principal_kind,
          principal_id,
          counter(turn.turn_number),
          this.machine_id,
        ],
      );
      tx.run(
        'INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES (?,?,?,?,?,?)',
        [
          child.executor_incarnation,
          child.child_id,
          child.conversation_id,
          principal_kind,
          principal_id,
          now_ms,
        ],
      );
    });
  }
  has_open_run(conversation_id: string): boolean {
    return this.database.read(
      (sql) =>
        sql.get(
          "SELECT 1 FROM machine_runs WHERE conversation_id=? AND machine_id=? AND stop_state<>'closed'",
          [conversation_id, this.machine_id],
        ) !== undefined,
    );
  }
  has_closed_child_assignment(child: ChildReference): boolean {
    return this.database.read((sql) => {
      require_incarnation_owner(sql, child.executor_incarnation, this.machine_id);
      return has_closed_child_assignment(sql, child);
    });
  }
  child_assignment(child: ChildReference): readonly [string, string] | null {
    return this.database.read((sql) => this.open_child_assignment(sql, child));
  }
  /** Null when the child is closed or revoked: it acts for nobody. */
  acting_owner(child: ChildReference): readonly [string, string] | null {
    return this.database.read((sql) => {
      require_incarnation_owner(sql, child.executor_incarnation, this.machine_id);
      return acting_child_owner(sql, child);
    });
  }
  open_child_assignment(sql: ReadSql, child: ChildReference): readonly [string, string] | null {
    require_incarnation_owner(sql, child.executor_incarnation, this.machine_id);
    return open_child_assignment(sql, child);
  }
  close_child(child: ChildReference, now_ms: number): void {
    this.database.write((tx) => close_child_in_transaction(tx, child, now_ms));
  }
  readonly close_child_in_transaction = close_child_in_transaction;
}
function has_closed_child_assignment(sql: ReadSql, child: ChildReference): boolean {
  return (
    sql.get(
      'SELECT 1 FROM executor_child_assignments WHERE executor_incarnation=? AND child_id=? AND conversation_id=? AND closed_at_ms IS NOT NULL',
      [child.executor_incarnation, child.child_id, child.conversation_id],
    ) !== undefined
  );
}
export function close_child_in_transaction(
  tx: TransactionSql,
  child: ChildReference,
  now_ms: number,
): void {
  if (has_closed_child_assignment(tx, child)) return;
  if (
    !tx.get(
      'SELECT stop_state FROM machine_runs WHERE conversation_id=? AND executor_incarnation=? AND child_id=?',
      [child.conversation_id, child.executor_incarnation, child.child_id],
    )
  )
    throw new ExecutorValidationError('Machine run does not match this child');
  tx.run(
    "UPDATE machine_runs SET stop_state='closed' WHERE conversation_id=? AND executor_incarnation=? AND child_id=?",
    [child.conversation_id, child.executor_incarnation, child.child_id],
  );
  tx.run(
    'UPDATE executor_child_assignments SET closed_at_ms=? WHERE executor_incarnation=? AND child_id=? AND conversation_id=?',
    [now_ms, child.executor_incarnation, child.child_id, child.conversation_id],
  );
}
