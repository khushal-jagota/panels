import type { ReadSql } from '../../../core/database/contracts.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { selection_change_from_wire } from '../../logic/run_choice.ts';
import type { RunChoice, SelectionChange } from '../../logic/run_choice.ts';

/** A record from before accounts can have none. It runs on the first account of its program. */
export function conversation_account(row: {
  readonly backend_key: string;
  readonly account_id: string | null;
}): string {
  return row.account_id ?? row.backend_key;
}
export function read_conversation_account(sql: ReadSql, conversation_id: string): string | null {
  const row = sql.get<{ backend_key: string; account_id: string | null }>(
    'SELECT backend_key,account_id FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  return row === undefined ? null : conversation_account(row);
}
export function read_conversation_run_choice(
  sql: ReadSql,
  conversation_id: string,
): RunChoice | null {
  const row = sql.get<{
    backend_key: string;
    account_id: string | null;
    model: string | null;
    reasoning_effort: string | null;
  }>(
    'SELECT backend_key,account_id,model,reasoning_effort FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  return row === undefined || row.model === null
    ? null
    : {
        backend_key: row.backend_key as BackendInstanceId,
        account_id: conversation_account(row),
        model: row.model,
        reasoning_effort: row.reasoning_effort,
      };
}

/**
 * Messages stored by earlier builds name their change in three older fields, which must still be
 * read.
 */
export function with_stored_selection_change<T extends Record<string, unknown>>(
  sql: ReadSql,
  conversation_id: string,
  stored: T,
): Omit<T, 'model_change' | 'reasoning_effort_change' | 'reasoning_effort_is_set'> & {
  selection_change: SelectionChange | null;
} {
  const { model_change, reasoning_effort_change, reasoning_effort_is_set, ...rest } = stored;
  if ('selection_change' in rest)
    return rest as typeof rest & { selection_change: SelectionChange | null };
  const running = read_conversation_run_choice(sql, conversation_id);
  return {
    ...rest,
    selection_change: selection_change_from_wire(
      {
        model_change: model_change as string | null | undefined,
        reasoning_effort_change: reasoning_effort_change as string | null | undefined,
        reasoning_effort_is_set: reasoning_effort_is_set as boolean | undefined,
      },
      running ?? { model: null, reasoning_effort: null },
    ),
  };
}

/**
 * Complete a partial run choice against the row with the last held change applied, so it does not
 * undo a waiting change.
 */
export function read_next_run_choice(sql: ReadSql, conversation_id: string): RunChoice | null {
  const running = read_conversation_run_choice(sql, conversation_id);
  if (running === null) return null;
  const held = sql.all<{ payload: string }>(
    "SELECT payload FROM messages WHERE conversation_id=? AND state='waiting' AND queue_order IS NOT NULL ORDER BY queue_order DESC",
    [conversation_id],
  );
  for (const row of held) {
    const change = with_stored_selection_change(
      sql,
      conversation_id,
      JSON.parse(row.payload),
    ).selection_change;
    if (change !== null) return { ...running, ...change };
  }
  return running;
}
