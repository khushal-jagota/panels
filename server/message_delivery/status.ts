import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { PromptQueueReason } from '../conversation/contracts.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import { message_from, read_steer_file_preparation } from './data/messages.ts';

export function acceptance_wait_fields(
  sql: ReadSql,
  conversation_id: string | null,
  queue_reason?: PromptQueueReason,
): { machine_waiting_reason?: string; queue_reason?: PromptQueueReason } {
  const reason =
    conversation_id === null
      ? null
      : conversation_machine_waiting_reason(sql, conversation_id, Date.now());
  if (reason !== null) return { machine_waiting_reason: reason };
  return queue_reason === undefined ? {} : { queue_reason };
}

export type MessageStatusOutcome =
  | 'pending'
  | 'held'
  | 'waiting_for_machine'
  | 'preparing_files'
  | 'delivered'
  | 'refused'
  | 'uncertain'
  | 'discarded'
  | 'recorded';

interface Status {
  message_id: string;
  outcome: MessageStatusOutcome;
  machine_waiting_reason?: string;
  queue_reason?: PromptQueueReason;
  refusal_reason?: string;
  reason?: string;
}

export function read_message_status(sql: ReadSql, sender: Principal, message_id: string): Status {
  const row = sender.kind === 'unidentified' ? undefined : message_from(sql, message_id, sender);
  if (row === undefined)
    throw new PlannerError('not_found', 'No message receipt found for this sender');
  if (row.state === 'sending') return { message_id, outcome: 'pending' };
  if (row.state === 'waiting') {
    const wait = acceptance_wait_fields(sql, row.conversation_id);
    if (wait.machine_waiting_reason !== undefined)
      return { message_id, outcome: 'waiting_for_machine', ...wait };
    if (['waiting', 'delivered'].includes(read_steer_file_preparation(sql, row)?.state ?? ''))
      return { message_id, outcome: 'preparing_files' };
    if (row.queue_order === null) return { message_id, outcome: 'pending' };
    const { queue_reason } = JSON.parse(row.payload!) as { queue_reason: PromptQueueReason };
    return { message_id, outcome: 'held', queue_reason };
  }
  const outcome = JSON.parse(row.outcome!) as {
    fate: string;
    reason?: string;
    refusal_reason?: string;
  };
  if (outcome.fate === 'recorded') return { message_id, outcome: 'recorded' };
  if (row.state === 'uncertain') return { message_id, outcome: 'recorded' };
  if (row.state === 'delivered') return { message_id, outcome: row.state };
  const { reason, refusal_reason } = outcome;
  return { message_id, outcome: row.state, reason, refusal_reason };
}
