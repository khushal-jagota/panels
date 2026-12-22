import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import type { WireValue } from '../../executor/contracts.ts';
import { as_object, decode_value } from '../../executor/protocol.ts';
import type { AcceptedAgentMessage } from '../contracts.ts';
import { MAX_PENDING_AGENT_MESSAGES, MAX_PENDING_AGENT_MESSAGE_BYTES } from '../configuration.ts';

function decode_record(text: string): AcceptedAgentMessage {
  const stored = JSON.parse(text) as AcceptedAgentMessage;
  return {
    ...stored,
    envelope: decode_value(stored.envelope, 'QueuedEnvelope'),
    receipt: decode_value(stored.receipt, 'AcceptanceReceipt'),
  };
}
function request(envelope: WireValue<'QueuedEnvelope'>): unknown {
  const { sequence: _sequence, ...immutable } = as_object(envelope, 'QueuedEnvelope');
  return immutable;
}
export function read_agent_message(
  sql: ReadSql,
  submission_id: string,
): AcceptedAgentMessage | null {
  const row = sql.get<{ record_json: string }>(
    'SELECT record_json FROM agent_message_acceptances WHERE submission_id=?',
    [submission_id],
  );
  return row ? decode_record(row.record_json) : null;
}
/** Authentication precedes this comparison. An ID never permits another source to read a receipt. */
export function replay_agent_message(
  sql: ReadSql,
  envelope: WireValue<'QueuedEnvelope'>,
  machine_id: string,
  source: Principal,
): AcceptedAgentMessage | null {
  const previous = read_agent_message(sql, envelope.submission_id);
  if (previous === null) return null;
  if (
    previous.machine_id !== machine_id ||
    previous.sender_id !== envelope.sender_id ||
    previous.source_conversation_id !== envelope.conversation_id ||
    !isDeepStrictEqual(previous.source, source)
  )
    throw new PlannerError('agent_forbidden', 'message receipt belongs to another source');
  if (!isDeepStrictEqual(request(previous.envelope), request(envelope)))
    throw new PlannerError('validation', 'Submission identity conflicts with its accepted message');
  return previous;
}
/** Caller also advances the sender's inbox position in this same transaction. */
export function write_agent_message_receipt(
  tx: TransactionSql,
  message: Omit<AcceptedAgentMessage, 'recipient_order'>,
  delivery_order?: number,
): AcceptedAgentMessage {
  const prior = replay_agent_message(tx, message.envelope, message.machine_id, message.source);
  if (prior !== null) return prior;
  const recipient_order =
    delivery_order ??
    tx.get<{ next: number }>(
      'SELECT COALESCE(MAX(recipient_order),0)+1 AS next FROM agent_message_acceptances WHERE recipient_kind=? AND recipient_id=?',
      [message.recipient.kind, message.recipient.id],
    )!.next;
  const accepted = { ...message, recipient_order };
  const record_json = JSON.stringify({
    ...accepted,
    envelope: as_object(accepted.envelope, 'QueuedEnvelope'),
    receipt: as_object(accepted.receipt, 'AcceptanceReceipt'),
  });
  if (message.pending) {
    const pending = tx.get<{ count: number; bytes: number }>(
      'SELECT COUNT(*) AS count,COALESCE(SUM(retained_bytes+length(CAST(record_json AS BLOB))),0) AS bytes FROM agent_message_acceptances WHERE recipient_kind=? AND recipient_id=? AND pending=1',
      [message.recipient.kind, message.recipient.id],
    )!;
    if (
      pending.count >= MAX_PENDING_AGENT_MESSAGES ||
      pending.bytes + Buffer.byteLength(record_json, 'utf8') > MAX_PENDING_AGENT_MESSAGE_BYTES
    )
      throw new PlannerError(
        'validation',
        'Home cannot retain more pending messages for this recipient',
      );
  }
  tx.run('INSERT INTO agent_message_acceptances VALUES(?,?,?,?,?,?,?,?,?,?)', [
    message.submission_id,
    message.machine_id,
    message.sender_id,
    message.source_conversation_id,
    message.recipient.kind,
    message.recipient.id,
    recipient_order,
    Number(message.pending),
    0,
    record_json,
  ]);
  return accepted;
}
