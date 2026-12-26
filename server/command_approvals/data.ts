/** The one record of what Regular Staff may run, and which script may use a connected account. */
import { createHash, randomUUID } from 'node:crypto';
import { has_full_access } from '../agent_access/index.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import type { BuiltInScript, ConnectionScript, ScriptApproval } from '../connections/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { current_conversation } from '../request_cards/origin.ts';
import type { ApprovedScript, ScriptCovers } from '../shared/connections.ts';
import type { StageDefinition } from '../shared/workflow.ts';
import type { ApprovalState, CommandOwner, CommandText, WaitingCommand } from './contracts.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Runs as it is, so its text says all. */
export const script_command = (name: string, text: string): CommandText => ({
  name,
  text,
  secret_names: [],
  sha256: sha(text),
});
/** The names of its saved keys belong to what a command can do. The schema step counts the same way. */
export const stage_commands = ({ label, command }: StageDefinition): CommandText[] => {
  if (!command) return [];
  const secret_names = [...(command.secret_names ?? [])].sort();
  const { text } = command;
  return [{ name: label, text, secret_names, sha256: sha(JSON.stringify([text, secret_names])) }];
};
/** With the commands of the stages that come after a fail. */
export const workflow_commands = (stages: readonly StageDefinition[]): CommandText[] =>
  stages.flatMap((stage) => [
    ...stage_commands(stage),
    ...(Array.isArray(stage.after_fail) ? (stage.after_fail as StageDefinition[]) : []).flatMap(
      stage_commands,
    ),
  ]);

/** A command that comes unchanged from the Worker type of a Ticket has the approval of that type. */
export const ticket_owners = (ticket: {
  id: string;
  worker_type: string | null;
}): [CommandOwner, ...CommandOwner[]] => [
  { kind: 'ticket_command', owner_id: ticket.id },
  ...(ticket.worker_type === null
    ? []
    : [{ kind: 'worker_type_command' as const, owner_id: ticket.worker_type }]),
];

/** The program of an agent, or null for a caller that did not say who it is. */
function program_of(sql: ReadSql, author: Principal): string | null {
  const table = { ticket: 'tickets', manager: 'managers', chief: 'managers' } as const;
  if (!(author.kind in table)) return null;
  const kind = author.kind as keyof typeof table;
  const row = sql.get<{ program: string }>(
    `SELECT ${kind === 'ticket' ? 'employee_backend' : 'manager_backend'} AS program FROM ${table[kind]} WHERE id=?`,
    [author.id],
  );
  if (!row) return null;
  const conversation = current_conversation(sql, author);
  // The configuration can already name the program of the next conversation.
  const running =
    conversation === null
      ? undefined
      : sql.get<{ program: string }>(
          'SELECT backend_key AS program FROM conversations WHERE conversation_id=?',
          [conversation],
        );
  return (running ?? row).program;
}

function insert(
  tx: TransactionSql,
  owner: CommandOwner,
  command: CommandText,
  {
    state,
    author,
    program,
    answered_by_user = false,
    now,
  }: {
    state: ApprovalState;
    author: Principal | null;
    program: string | null;
    answered_by_user?: boolean;
    now: number;
  },
): void {
  tx.run(
    `INSERT INTO command_approvals(approval_id,kind,owner_id,sha256,name,state,author,program,answered_by_user,changed_at)
     VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,owner_id,sha256) WHERE account_id IS NULL
     DO NOTHING`,
    [
      randomUUID(),
      owner.kind,
      owner.owner_id,
      command.sha256,
      command.name,
      state,
      author && JSON.stringify(author),
      program,
      Number(answered_by_user),
      now,
    ],
  );
}
/**
 * The User said yes to this text for this agent, in any of its Tickets. Each run of a schedule makes
 * a new Ticket, so without this the same command would ask each time. A "No" does not count here.
 */
export const counts_later = (
  kind: CommandOwner['kind'],
  author: Principal | null,
): author is Principal => kind === 'ticket_command' && author !== null;
export const user_allowed_before = (
  sql: ReadSql,
  { kind }: Pick<CommandOwner, 'kind'>,
  author: Principal | null,
  sha256: string,
): boolean =>
  counts_later(kind, author) &&
  sql.get(
    `SELECT 1 FROM command_approvals WHERE account_id IS NULL AND kind=? AND sha256=? AND state='allowed'
     AND answered_by_user=1 AND author->>'$.kind'=? AND author->>'$.id'=?`,
    [kind, sha256, author.kind, author.id],
  ) !== undefined;
/**
 * Call this in the write that saves the commands. `before` are the commands that the save found: a
 * save that leaves a command as it is says nothing about it. What `also` already names needs no row.
 */
export function record_commands(
  tx: TransactionSql,
  owner: CommandOwner,
  commands: readonly CommandText[],
  {
    author,
    now,
    before,
    also = [],
  }: {
    author: Principal;
    now: number;
    before: readonly CommandText[];
    also?: readonly CommandOwner[];
  },
): void {
  const unknown = commands.filter(
    ({ sha256 }) =>
      !before.some((command) => command.sha256 === sha256) && state_of(tx, also, sha256) === null,
  );
  if (!unknown.length) return;
  const program = program_of(tx, author);
  const needs_no_answer = author.kind === 'owner' || has_full_access(tx, program);
  for (const command of unknown) {
    const answered_by_user = user_allowed_before(tx, owner, author, command.sha256);
    const state = needs_no_answer || answered_by_user ? 'allowed' : 'waiting';
    insert(tx, owner, command, { state, author, program, answered_by_user, now });
    // A person who writes the text of an earlier question answers it. No agent can.
    if (author.kind === 'owner')
      tx.run(
        "UPDATE command_approvals SET state='allowed',changed_at=? WHERE account_id IS NULL AND kind=? AND owner_id=? AND sha256=?",
        [now, owner.kind, owner.owner_id, command.sha256],
      );
  }
}
/** Dangerous mode allows what waits, for as long as it is on. The record still says that it waits. */
const state_now = <State extends ApprovalState>(sql: ReadSql, state: State): State | 'allowed' =>
  state === 'waiting' && read_dangerous_mode(sql).enabled ? 'allowed' : state;
/** Null if nobody wrote this command down. */
export function state_of(
  sql: ReadSql,
  owners: readonly CommandOwner[],
  sha256: string,
): ApprovalState | null {
  const states = owners.map(
    ({ kind, owner_id }) =>
      sql.get<{ state: ApprovalState }>(
        'SELECT state FROM command_approvals WHERE account_id IS NULL AND kind=? AND owner_id=? AND sha256=?',
        [kind, owner_id, sha256],
      )?.state,
  );
  const saved = (['allowed', 'waiting', 'declined', 'refused'] as const).find((state) =>
    states.includes(state),
  );
  return saved === undefined ? null : state_now(sql, saved);
}
const change_state = (
  tx: TransactionSql,
  owners: readonly CommandOwner[],
  sha256: string,
  [from, to]: readonly [ApprovalState, ApprovalState],
  now: number,
): boolean =>
  owners
    .map(
      ({ kind, owner_id }) =>
        tx.run(
          'UPDATE command_approvals SET state=?,changed_at=? WHERE account_id IS NULL AND kind=? AND owner_id=? AND sha256=? AND state=?',
          [to, now, kind, owner_id, sha256, from],
        ).changes,
    )
    .some((changes) => changes > 0);
/** Call this just before each run. A command that nobody wrote down asks from now on. */
export function state_before_run(
  tx: TransactionSql,
  owners: readonly [CommandOwner, ...CommandOwner[]],
  command: CommandText,
  now: number,
): 'waiting' | 'allowed' | 'declined' {
  const state = state_of(tx, owners, command.sha256);
  if (state !== null && state !== 'refused') return state;
  if (!change_state(tx, owners, command.sha256, ['refused', 'waiting'], now))
    insert(tx, owners[0], command, { state: 'waiting', author: null, program: null, now });
  return state_now(tx, 'waiting');
}
/** The "No" of a person ended this run. The next try asks again. */
export const use_refusal = (
  tx: TransactionSql,
  owners: readonly CommandOwner[],
  sha256: string,
  now: number,
): boolean => change_state(tx, owners, sha256, ['declined', 'refused'], now);
export function waiting_commands(sql: ReadSql): WaitingCommand[] {
  return sql
    .all<Omit<WaitingCommand, 'author'> & { author: string | null }>(
      `SELECT approval_id,kind,owner_id,sha256,author,program FROM command_approvals
       WHERE account_id IS NULL AND state='waiting' ORDER BY changed_at,approval_id`,
    )
    .map((row) => ({ ...row, author: row.author && JSON.parse(row.author) }));
}
export const approval_state = (
  sql: ReadSql,
  approval_id: string,
):
  | (Pick<WaitingCommand, 'owner_id' | 'sha256'> & {
      name: string;
      state: ApprovalState;
      answered_by_user: number;
    })
  | undefined =>
  sql.get(
    'SELECT owner_id,sha256,name,state,answered_by_user FROM command_approvals WHERE approval_id=?',
    [approval_id],
  );
/** False if the command does not wait any more. */
export const settle_command = (
  tx: TransactionSql,
  approval_id: string,
  state: 'allowed' | 'declined',
  { by_user, now }: { by_user: boolean; now: number },
): boolean =>
  tx.run(
    "UPDATE command_approvals SET state=?,answered_by_user=?,changed_at=? WHERE approval_id=? AND state='waiting'",
    [state, Number(by_user), now, approval_id],
  ).changes === 1;
export function forget_waiting(tx: TransactionSql, approval_id: string): void {
  tx.run("DELETE FROM command_approvals WHERE approval_id=? AND state='waiting'", [approval_id]);
}

// Scripts that may use a connected account. A script has one approved text for each account.

const script_key = (script: ConnectionScript | BuiltInScript) =>
  'built_in' in script
    ? { kind: 'built_in_script', owner_id: script.built_in, sha256: null }
    : { kind: 'service_script', owner_id: script.script_id, sha256: script.sha256 };
export function approve_script(
  tx: TransactionSql,
  account_id: string,
  script: ConnectionScript | BuiltInScript,
  covers: ScriptCovers,
  now: number,
): void {
  const { kind, owner_id, sha256 } = script_key(script);
  tx.run(
    `INSERT INTO command_approvals(approval_id,kind,owner_id,sha256,name,state,account_id,covers,changed_at)
     VALUES(?,?,?,?,?,'allowed',?,?,?) ON CONFLICT(account_id,kind,owner_id) WHERE account_id IS NOT NULL
     DO UPDATE SET name=excluded.name,sha256=excluded.sha256,covers=excluded.covers,changed_at=excluded.changed_at`,
    [randomUUID(), kind, owner_id, sha256, script.name, account_id, covers, now],
  );
}
export const scripts_of_account = (sql: ReadSql, account_id: string): ScriptApproval[] =>
  sql
    .all<Omit<ScriptApproval, 'built_in'> & { built_in: number }>(
      `SELECT kind='built_in_script' AS built_in,owner_id AS script_id,sha256,covers FROM command_approvals
       WHERE account_id=? ORDER BY built_in,script_id`,
      [account_id],
    )
    .map((script) => ({ ...script, built_in: script.built_in === 1 }));
export const approved_scripts = (
  sql: ReadSql,
  account_id: string,
): Array<ApprovedScript & { script_id: string }> =>
  sql
    .all<Omit<ApprovedScript, 'built_in'> & { script_id: string; built_in: number }>(
      `SELECT approval_id,owner_id AS script_id,name,covers,kind='built_in_script' AS built_in FROM command_approvals
       WHERE account_id=? ORDER BY name COLLATE NOCASE,approval_id`,
      [account_id],
    )
    .map((row) => ({ ...row, built_in: row.built_in === 1 }));
export function forget_script(tx: TransactionSql, account_id: string, approval_id: string): void {
  tx.run('DELETE FROM command_approvals WHERE account_id=? AND approval_id=?', [
    account_id,
    approval_id,
  ]);
}
export function forget_built_in(
  tx: TransactionSql,
  account_id: string,
  { built_in }: BuiltInScript,
): void {
  tx.run(
    "DELETE FROM command_approvals WHERE account_id=? AND kind='built_in_script' AND owner_id=?",
    [account_id, built_in],
  );
}
export function forget_scripts(tx: TransactionSql, account_id: string): void {
  tx.run('DELETE FROM command_approvals WHERE account_id=?', [account_id]);
}
