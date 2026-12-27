import { USER_MESSAGE, unreadMessage } from '../../shared/conversation.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { SignalDurableFacts } from '../contracts.ts';
import { model_notice_is_held } from '../record/data/model_notice.ts';

interface DurableRow {
  conversation_id: string;
  owner_read_through_sequence: number;
  latest_owner_message: number | null;
  unread_urgent_message: number | null;
  last_turn_failed: number;
  has_live_background_task: number;
  turn_starting: number;
}

/** This index is far smaller than the one of every event, and it holds the endings. SQLite does not pick it by itself. */
const BOUNDARIES =
  "INDEXED BY conversation_event_boundary WHERE kind IN ('prompt','turn_ended') AND conversation_id=c.conversation_id";
const durable_facts_sql = (conversations: string) =>
  'SELECT f.conversation_id,f.latest_owner_message,f.last_turn_failed,f.has_live_background_task,f.turn_starting,' +
  'f.read_through AS owner_read_through_sequence,' +
  'CASE WHEN f.latest_owner_message>f.read_through THEN (SELECT MAX(u.sequence) FROM conversation_events u ' +
  'INDEXED BY conversation_owner_message_latest WHERE u.conversation_id=f.conversation_id ' +
  `AND u.kind='${USER_MESSAGE}' AND u.sequence>f.read_through ` +
  "AND json_extract(u.payload,'$.urgent')) END AS unread_urgent_message " +
  'FROM (SELECT c.conversation_id,c.owner_read_through_sequence AS read_through,' +
  '(SELECT MAX(sequence) FROM conversation_events e INDEXED BY conversation_owner_message_latest WHERE ' +
  `e.conversation_id=c.conversation_id AND e.kind='${USER_MESSAGE}') AS latest_owner_message,` +
  // The last turn failed when no work started after its ending. A start asks this for each
  // conversation, so only a failed one reads the index of every event.
  "EXISTS(SELECT 1 FROM (SELECT sequence,json_extract(payload,'$.ending') AS ending " +
  `FROM conversation_events ${BOUNDARIES} AND kind='turn_ended' ORDER BY sequence DESC LIMIT 1) e ` +
  "WHERE e.ending='failed' " +
  `AND NOT EXISTS(SELECT 1 FROM conversation_events ${BOUNDARIES} AND kind='prompt' AND sequence>e.sequence) ` +
  'AND NOT EXISTS(SELECT 1 FROM conversation_events s WHERE s.conversation_id=c.conversation_id ' +
  "AND s.kind='agent_turn_started' AND s.sequence>e.sequence) " +
  `AND NOT ${model_notice_is_held('c.conversation_id')}) AS last_turn_failed,` +
  'EXISTS(SELECT 1 FROM conversation_background_tasks b ' +
  'WHERE b.conversation_id=c.conversation_id) AS has_live_background_task,' +
  'EXISTS(SELECT 1 FROM conversation_lifecycle_facts l WHERE l.conversation_id=c.conversation_id ' +
  "AND l.kind='turn' AND l.status='intent') AS turn_starting " +
  `FROM conversations c${conversations}) f ORDER BY f.conversation_id`;

function durable_facts(
  rows: DurableRow[],
): { conversation_id: string; durable: SignalDurableFacts }[] {
  return rows.map((row) => ({
    conversation_id: row.conversation_id,
    durable: {
      message_for_owner: unreadMessage(row.latest_owner_message, row.owner_read_through_sequence),
      unread_urgent_message:
        row.unread_urgent_message === null
          ? null
          : `${row.conversation_id}:${row.unread_urgent_message}`,
      last_turn_failed: !!row.last_turn_failed,
      has_live_background_task: !!row.has_live_background_task,
      turn_starting: !!row.turn_starting,
    },
  }));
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
