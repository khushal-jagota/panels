/** What home answered to an agent's machine for one message. The machine repeats a lost answer. */
import type { ReadSql } from '../../core/database/contracts.ts';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import { canonical_json } from '../../conversation/record/codec.ts';
import type { WireValue } from '../../executor/contracts.ts';
import { as_object, decode_value } from '../../executor/protocol.ts';
import { request_digest } from './messages.ts';

type Envelope = WireValue<'QueuedEnvelope'>;
type Receipt = WireValue<'AcceptanceReceipt'>;

/** All that must be equal in a repeat. The machine gives a repeat a new sequence. */
export function agent_request_digest(
  envelope: Envelope,
  machine_id: string,
  source: Principal,
): string {
  const { sequence: _sequence, ...request } = as_object(envelope, 'QueuedEnvelope');
  return request_digest(
    canonical_json({ machine_id, source: { kind: source.kind, id: source.id }, request }),
  );
}
export function has_agent_receipt(sql: ReadSql, submission_id: string): boolean {
  return saved_receipt(sql, submission_id) !== undefined;
}
function saved_receipt(sql: ReadSql, submission_id: string) {
  return sql.get<{ request_digest: string; receipt: string }>(
    'SELECT request_digest,receipt FROM messages WHERE message_id=? AND receipt IS NOT NULL',
    [submission_id],
  );
}
/** The digest holds the source, so an ID never lets another source read a receipt. */
export function repeated_agent_receipt(
  sql: ReadSql,
  envelope: Envelope,
  machine_id: string,
  source: Principal,
): Receipt | null {
  const saved = saved_receipt(sql, envelope.submission_id);
  if (saved === undefined) return null;
  if (saved.request_digest !== agent_request_digest(envelope, machine_id, source))
    throw new PlannerError('validation', 'Submission identity conflicts with its accepted message');
  return decode_value(JSON.parse(saved.receipt), 'AcceptanceReceipt');
}
