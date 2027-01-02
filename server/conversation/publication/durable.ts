import { usageLimit } from '../../shared/usageLimit.ts';
import { USER_MESSAGE, unreadMessage } from '../../shared/conversation.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { SignalDurableFacts } from '../contracts.ts';
import { model_notice_is_held } from '../record/data/model_notice.ts';

interface DurableRow {
  conversation_id: string;
  owner_read_through_sequence: number | null;
  latest_owner_message: number | null;
  unread_urgent_message: number | null;
  latest_turn: string | null;
  has_live_background_task: number;
  turn_starting: number;
  continues_on_newer_model: number;
}

const durable_facts_sql = (conversations: string) =>
  'SELECT f.conversation_id,f.latest_owner_message,f.latest_turn,f.has_live_background_task,f.turn_starting,f.continues_on_newer_model,' +
  'CASE WHEN f.latest_owner_message IS NULL THEN NULL ELSE (SELECT o.owner_read_through_sequence ' +
  'FROM conversations o WHERE o.conversation_id=f.conversation_id) END AS owner_read_through_sequence,' +
  '(SELECT MAX(u.sequence) FROM conversation_events u WHERE u.conversation_id=f.conversation_id ' +
  `AND u.kind='${USER_MESSAGE}' AND u.sequence>f.read_through ` +
  "AND json_extract(u.payload,'$.urgent')) AS unread_urgent_message " +
  'FROM (SELECT c.conversation_id,c.owner_read_through_sequence AS read_through,' +
  '(SELECT MAX(sequence) FROM conversation_events e WHERE ' +
  `e.conversation_id=c.conversation_id AND e.kind='${USER_MESSAGE}') AS latest_owner_message,` +
  // The last turn failed when no work started after its ending. A walk back over all events reads
  // every tool event at startup, so each kind asks its index for its own newest event.
  '(SELECT e.payload FROM conversation_events e ' +
  "WHERE e.conversation_id=c.conversation_id AND e.kind='turn_ended' " +
  'AND e.sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events s WHERE ' +
  "s.conversation_id=c.conversation_id AND s.kind='prompt'),0) " +
  'AND e.sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events s WHERE ' +
  "s.conversation_id=c.conversation_id AND s.kind='agent_turn_started'),0) " +
  'ORDER BY e.sequence DESC LIMIT 1) AS latest_turn,' +
  'EXISTS(SELECT 1 FROM conversation_background_tasks b ' +
  'WHERE b.conversation_id=c.conversation_id) AS has_live_background_task,' +
  'EXISTS(SELECT 1 FROM conversation_lifecycle_facts l WHERE l.conversation_id=c.conversation_id ' +
  "AND l.kind='turn' AND l.status='intent') AS turn_starting," +
  `${model_notice_is_held('c.conversation_id')} AS continues_on_newer_model ` +
  `FROM conversations c${conversations}) f ORDER BY f.conversation_id`;

function durable_facts(
  rows: DurableRow[],
): { conversation_id: string; durable: SignalDurableFacts }[] {
  return rows.map((row) => {
    const turn = row.latest_turn ? JSON.parse(row.latest_turn) : null;
    const failed = turn?.ending === 'failed' && !row.continues_on_newer_model;
    return {
      conversation_id: row.conversation_id,
      durable: {
        message_for_owner: unreadMessage(
          row.latest_owner_message,
          row.owner_read_through_sequence!,
        ),
        unread_urgent_message:
          row.unread_urgent_message === null
            ? null
            : `${row.conversation_id}:${row.unread_urgent_message}`,
        last_turn_failed: failed,
        ...(failed && usageLimit(turn.error_summary) ? { account_used_up: true as const } : {}),
        has_live_background_task: !!row.has_live_background_task,
        turn_starting: !!row.turn_starting,
      },
    };
  });
}

export function readAllDurableFacts(
  sql: ReadSql,
): { conversation_id: string; durable: SignalDurableFacts }[] {
  return durable_facts(sql.all<DurableRow>(durable_facts_sql('')));
}

export function readDurableFactsFor(
  sql: ReadSql,
  conversation_ids: Iterable<string>,
): { conversation_id: string; durable: SignalDurableFacts }[] {
  return durable_facts(
    sql.all<DurableRow>(
      durable_facts_sql(' WHERE c.conversation_id IN (SELECT value FROM json_each(?))'),
      [JSON.stringify([...conversation_ids])],
    ),
  );
}
