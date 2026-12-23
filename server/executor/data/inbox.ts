import { PROMPT_OUTCOMES } from '../../conversation/record/data/sender.ts';
import { counter } from '../logic/counters.ts';
import { isDeepStrictEqual } from 'node:util';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ExecutorIdentity } from '../../execution_identity.ts';
import type { WireValue } from '../contracts.ts';
import { as_object, decode_json, decode_value, ExecutorValidationError } from '../protocol.ts';
import type { FileStaging } from '../home_files.ts';
import {
  require_current_incarnation_in_transaction,
  require_incarnation_owner,
} from '../home_presence_store.ts';
import { now_ms } from '../clock.ts';
import { is_revoked } from './agent_revocation.ts';
import { current_agent_owner } from './child_custody.ts';
import {
  has_agent_receipt,
  repeated_agent_receipt,
} from '../../message_delivery/data/agent_receipts.ts';
import type { Principal } from '../../core/contracts.ts';
import { is_record as is_json_object } from '../../core/records.ts';
import { manager_agent_key, ORDINARY_MANAGERS } from '../../managers/supervisors.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';

/** Between a reset and the next conversation no machine runs the Manager, so its file waits. */
export function require_manager_files_machine(
  sql: ReadSql,
  manager_id: string,
  machine_id: string,
): void {
  const current = sql.get<{ conversation_id: string | null }>(
    `SELECT a.conversation_id FROM ${ORDINARY_MANAGERS} m JOIN agents a ON a.agent_key=? WHERE m.id=?`,
    [manager_agent_key(manager_id), manager_id],
  )?.conversation_id;
  if (current === null)
    throw new PlannerError('retry_later', 'The Manager has no current conversation yet');
  if (current === undefined || conversation_machine_id(sql, current) !== machine_id)
    throw new PlannerError('agent_forbidden', 'Manager runs on another machine');
}
export type TransactionalWriter = (
  tx: TransactionSql,
  envelope: WireValue<'QueuedEnvelope'>,
) => WireValue<'JsonObject'>;
function invalid(message: string): PlannerError {
  return new PlannerError('validation', message);
}
function record(value: WireValue<'AcceptanceReceipt'>): string {
  return JSON.stringify(as_object(value, 'AcceptanceReceipt'));
}
function is_synthetic_prompt_failure(envelope: WireValue<'QueuedEnvelope'>): boolean {
  const args = envelope.payload.arguments;
  return (
    envelope.kind === 'backend_event' &&
    envelope.payload.method === 'turn_ended' &&
    is_json_object(args) &&
    (args.synthetic_prompt_failure === 'refused' || args.synthetic_prompt_failure === 'uncertain')
  );
}
interface InboxPosition {
  sequence: string;
  result_json: string;
  machine_id: string;
  disposition: string;
}
export interface AcceptOptions {
  identity: ExecutorIdentity;
}
export class InboxStore {
  readonly database: Database;
  readonly staging: FileStaging;
  constructor(database: Database, staging: FileStaging) {
    this.database = database;
    this.staging = staging;
  }
  get machine_id(): string {
    return this.staging.machine_id;
  }
  require_sender(identity: ExecutorIdentity): void {
    this.database.read((sql) =>
      require_current_incarnation_in_transaction(
        sql,
        identity.executor_incarnation,
        this.machine_id,
      ),
    );
  }
  require_envelope(envelope: WireValue<'QueuedEnvelope'>, identity: ExecutorIdentity): void {
    // A command run is no child. Its result's writer checks that the run went to this machine.
    if (envelope.kind === 'command_run_ended') {
      this.require_sender(identity);
      return;
    }
    const child = decode_value(InboxStore.payload_child(envelope.payload), 'ChildReference');
    this.database.read((sql) => {
      require_current_incarnation_in_transaction(
        sql,
        identity.executor_incarnation,
        this.machine_id,
      );
      this.require_child(sql, envelope, child);
    });
  }
  private static payload_child(payload: WireValue<'JsonObject'>): WireValue<'JsonObject'> | null {
    if (is_json_object(payload.child)) return payload.child;
    const ask = payload.ask;
    return is_json_object(ask) && is_json_object(ask.child) ? ask.child : null;
  }
  private require_child(
    sql: ReadSql,
    envelope: WireValue<'QueuedEnvelope'>,
    child: WireValue<'ChildReference'>,
  ): void {
    require_incarnation_owner(sql, child.executor_incarnation, this.machine_id);
    if (child.conversation_id !== envelope.conversation_id)
      throw new PlannerError('agent_forbidden', 'item belongs to another conversation');
  }
  static receipt(row: { result_json: string }): WireValue<'AcceptanceReceipt'> {
    return decode_json(row.result_json, 'AcceptanceReceipt');
  }
  accept(
    envelope: WireValue<'QueuedEnvelope'>,
    writer: TransactionalWriter,
    now_ms: number,
    options: AcceptOptions,
  ): WireValue<'AcceptanceReceipt'> {
    return this.database.write(
      (tx) => this.accept_in_transaction(tx, envelope, writer, now_ms, options)[0],
    );
  }
  accept_in_transaction(
    tx: TransactionSql,
    envelope: WireValue<'QueuedEnvelope'>,
    writer: TransactionalWriter,
    now_ms: number,
    options: AcceptOptions,
  ): readonly [WireValue<'AcceptanceReceipt'>, boolean] {
    require_current_incarnation_in_transaction(
      tx,
      options.identity.executor_incarnation,
      this.machine_id,
    );
    const previous = this.prior_receipt(tx, envelope, options.identity);
    if (previous !== null) return [previous, false];
    let disposition: WireValue<'AcceptanceReceipt'>['disposition'] = 'accepted';
    let result: WireValue<'JsonObject'>;
    try {
      result = tx.savepoint((domain) => writer(domain, envelope));
    } catch (error) {
      if (error instanceof PlannerError && error.code === 'retry_later') throw error;
      if (!(
        error instanceof PlannerError ||
        error instanceof ExecutorValidationError ||
        error instanceof TypeError
      ))
        throw error;
      disposition = 'refused';
      result = (
        error instanceof PlannerError ? error : invalid(error.message)
      ).toPayload() as WireValue<'JsonObject'>;
    }
    if (disposition === 'accepted' && result.fate === 'uncertain') disposition = 'uncertain';
    const selected: WireValue<'AcceptanceReceipt'> = {
      sender_id: envelope.sender_id,
      submission_id: envelope.submission_id,
      disposition,
      result,
      accepted_at_vps_ms: now_ms,
    };
    this.write_position(tx, envelope, selected);
    return [selected, disposition !== 'refused'];
  }
  write_position(
    tx: TransactionSql,
    envelope: WireValue<'QueuedEnvelope'>,
    receipt: WireValue<'AcceptanceReceipt'>,
    options: { dispatching?: boolean } = {},
  ): void {
    if (is_synthetic_prompt_failure(envelope))
      tx.run(
        'INSERT OR IGNORE INTO executor_synthetic_receipts(machine_id,sender_id,submission_id,conversation_id,payload_json,result_json) VALUES(?,?,?,?,?,?)',
        [
          this.machine_id,
          envelope.sender_id,
          envelope.submission_id,
          envelope.conversation_id,
          JSON.stringify(envelope.payload),
          record(receipt),
        ],
      );
    tx.run(
      'INSERT INTO machine_inbox_positions(sender_id,conversation_id,sequence,submission_id,disposition,result_json,machine_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(sender_id,conversation_id) DO UPDATE SET sequence=excluded.sequence,submission_id=excluded.submission_id,disposition=excluded.disposition,result_json=excluded.result_json',
      [
        envelope.sender_id,
        envelope.conversation_id,
        envelope.sequence,
        envelope.submission_id,
        options.dispatching ? 'dispatching' : receipt.disposition,
        record(receipt),
        this.machine_id,
      ],
    );
  }
  preflight(
    envelope: WireValue<'QueuedEnvelope'>,
    options: { identity: ExecutorIdentity },
  ): WireValue<'AcceptanceReceipt'> | null {
    return this.database.read((sql) => this.prior_receipt(sql, envelope, options.identity));
  }
  prior_receipt(
    sql: ReadSql,
    envelope: WireValue<'QueuedEnvelope'>,
    identity: ExecutorIdentity,
  ): WireValue<'AcceptanceReceipt'> | null {
    require_current_incarnation_in_transaction(sql, identity.executor_incarnation, this.machine_id);
    const reference = InboxStore.payload_child(envelope.payload);
    if (reference !== null)
      this.require_child(sql, envelope, decode_value(reference, 'ChildReference'));
    if (is_synthetic_prompt_failure(envelope)) {
      const previous = sql.get<{
        conversation_id: string;
        payload_json: string;
        result_json: string;
      }>(
        'SELECT conversation_id,payload_json,result_json FROM executor_synthetic_receipts WHERE machine_id=? AND sender_id=? AND submission_id=?',
        [this.machine_id, envelope.sender_id, envelope.submission_id],
      );
      if (previous) {
        if (
          previous.conversation_id !== envelope.conversation_id ||
          !isDeepStrictEqual(JSON.parse(previous.payload_json), envelope.payload)
        )
          throw invalid('Synthetic failure submission conflicts with its first receipt');
        return InboxStore.receipt(previous);
      }
    }
    if (has_agent_receipt(sql, envelope.submission_id)) {
      const child = decode_value(reference, 'ChildReference');
      // Its first receipt was lost, and a delete took its rights since. An error is sent again and
      // again, and the proof of its stop waits behind it. A refusal lets the queue go on.
      if (is_revoked(sql, child))
        return {
          sender_id: envelope.sender_id,
          submission_id: envelope.submission_id,
          disposition: 'refused',
          result: {
            error: {
              code: 'agent_forbidden',
              message: 'child has no VPS assignment',
              detail: {},
            },
          },
          accepted_at_vps_ms: now_ms(),
        };
      const source = current_agent_owner(sql, child) as Principal;
      return repeated_agent_receipt(sql, envelope, this.machine_id, source);
    }
    const previous = sql.get<InboxPosition>(
      'SELECT CAST(sequence AS TEXT) AS sequence,result_json,machine_id,disposition FROM machine_inbox_positions WHERE sender_id=? AND conversation_id=?',
      [envelope.sender_id, envelope.conversation_id],
    );
    if (previous && previous.machine_id !== this.machine_id)
      throw new PlannerError('agent_forbidden', 'receipt belongs to another machine');
    if (!previous || envelope.sequence > counter(previous.sequence)) return null;
    const stored = InboxStore.receipt(previous);
    const args = envelope.payload.arguments;
    const body = is_json_object(args) ? args.body : null;
    const target = is_json_object(body) ? body.target : null;
    const message_send =
      envelope.kind === 'cli_write' && envelope.payload.operation === 'message.send';
    if (envelope.sequence === counter(previous.sequence)) {
      if (stored.submission_id !== envelope.submission_id)
        throw invalid('Submission identity conflicts with its first receipt');
      if (
        previous.disposition === 'dispatching' &&
        message_send &&
        is_json_object(target) &&
        target.kind !== 'owner'
      )
        return reconciled_dispatch(sql, stored, target);
      return stored;
    }
    if (message_send && is_json_object(target) && target.kind === 'owner')
      throw invalid('No retained acceptance exists for this older message submission');
    return {
      sender_id: envelope.sender_id,
      submission_id: envelope.submission_id,
      disposition: 'accepted',
      result: {},
      accepted_at_vps_ms: stored.accepted_at_vps_ms,
    };
  }
}

/**
 * A dispatch reservation from before recipient journals holds no message; its recipient's
 * conversation event settles it.
 */
function reconciled_dispatch(
  sql: ReadSql,
  stored: WireValue<'AcceptanceReceipt'>,
  target: WireValue<'JsonObject'>,
): WireValue<'AcceptanceReceipt'> {
  const event = sql.get<{ conversation_id: string; kind: string; refusal_reason: string | null }>(
    "SELECT conversation_id,kind,json_extract(payload,'$.refusal_reason') AS refusal_reason FROM conversation_events " +
      // The full kind list lets the partial sender-message index serve this lookup.
      "WHERE json_extract(payload,'$.sender_message_id')=? " +
      `AND ${PROMPT_OUTCOMES} ` +
      "AND kind IN ('prompt','prompt_delivery_refused') " +
      "ORDER BY CASE kind WHEN 'prompt' THEN 0 ELSE 1 END,sequence DESC LIMIT 1",
    [stored.submission_id],
  );
  if (!event) return stored;
  const result: WireValue<'JsonObject'> =
    event.kind === 'prompt'
      ? {
          target: { kind: target.kind, id: target.id },
          conversation_id: event.conversation_id,
          fate: 'accepted',
          submission_id: stored.submission_id,
        }
      : {
          target: { kind: target.kind, id: target.id },
          conversation_id: event.conversation_id,
          fate: 'refused',
          refusal_reason: event.refusal_reason,
        };
  // A refusal keeps the delivery answer the machine already understands, as before journals.
  return { ...stored, disposition: 'accepted', result };
}
