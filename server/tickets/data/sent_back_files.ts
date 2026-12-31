/** The copies that a send back leaves with the old proposal, and what the next round starts from. */
import { createHash } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { agent_of, copy_file_writers, keep_writers } from '../../files/page_writers.ts';
import type { Ticket } from '../contracts.ts';
import * as codec from '../logic/fields_codec.ts';
import { filed_address } from '../logic/proposal_parts/addresses.ts';
import { linked_files, move_links } from '../logic/proposal_parts/linked_files.ts';
import { has_current_filed_text } from './filed_texts.ts';

/** The round that the send back ended, right before the present one. */
export function sent_back_round(ticket: Ticket) {
  const at = ticket.workflow.stages.findIndex((s) => s.id === ticket.stage);
  const next = ticket.workflow.stages[at]!;
  if (!next.repeats) return null;
  const stage = ticket.workflow.stages[at - 1]!;
  return { stage, next, field: stage.gating_field! };
}
export function copies_due(ticket: Ticket): boolean {
  const round = sent_back_round(ticket);
  return !!round && !!ticket.field_approvals[round.field]?.sent_back?.copies_due;
}
/** Tickets whose next round waits for copies. A proposal waits too, so its attempt is open. */
export function tickets_with_copies_due(sql: ReadSql): string[] {
  // Ordering by the attempt key lets SQLite start with the open attempts before reading long approvals.
  return sql
    .all<{ id: string }>(
      "SELECT t.id FROM ticket_step_attempts a JOIN tickets t ON t.id=a.ticket_id WHERE a.state!='closed' " +
        `AND instr(t.field_approvals,'"copies_due":true') ORDER BY a.ticket_id`,
    )
    .map((row) => row.id);
}
/** A quick look, so that the decision reads no file and does not parse a long text. */
export function may_need_copies(sql: ReadSql, ticket: Ticket): boolean {
  const { field, body } = ticket.pending_proposal!;
  return (
    body.includes('artifacts') ||
    body.includes(ticket.id) ||
    has_current_filed_text(sql, ticket, field)
  );
}
export interface FileCopy {
  readonly path: string;
  readonly stored_file_id: string;
  readonly media_type: string;
  readonly byte_count: number;
}
export interface SentBackCopies {
  /** The decision that these copies belong to. */
  readonly operation_id: string;
  readonly copies: readonly FileCopy[];
  /** The files of the note. The path is the file name. */
  readonly note_files: readonly (FileCopy & { readonly uploader: Principal })[];
  readonly files_without_copy: readonly string[];
  /** Second names of the files that the parts have, by the stored ID of the first. */
  readonly next_round_files: ReadonlyMap<string, string>;
}

/** False when the Ticket no longer waits for these copies. */
export function record_sent_back_files(
  tx: TransactionSql,
  ticket: Ticket,
  o: SentBackCopies,
  now: number,
): boolean {
  const round = sent_back_round(ticket);
  const approval = round && ticket.field_approvals[round.field];
  if (!approval?.sent_back?.copies_due || approval.sent_back.operation_id !== o.operation_id)
    return false;
  const { field, next } = round!;
  if (has_current_filed_text(tx, ticket, field))
    start_next_round(tx, ticket.id, field, next.gating_field!, o);

  const addresses = new Map(
    o.copies.map((c) => [c.path, filed_address(ticket.id, c.stored_file_id, c.path)]),
  );
  const plain = move_links(ticket.id, ticket.field_values[field]!, addresses);
  // A link that still opens the file of the Worker has no copy, whatever the reason.
  const files_without_copy = [
    ...new Set([...o.files_without_copy, ...linked_files(ticket.id, plain)]),
  ];
  const kept = [...o.copies, ...o.note_files];
  for (const { stored_file_id, byte_count, uploader } of o.note_files)
    keep_writers(
      tx,
      { kind: 'ticket', id: ticket.id },
      stored_file_id,
      byte_count,
      agent_of(uploader),
    );
  if (kept.length) {
    // A filed text with parts stays as it was: its parts have limits, and name their files by path.
    tx.run(
      `INSERT INTO ticket_filed_texts(ticket_id,field,filed_text,plain_sha256,edited_at) VALUES(?,?,?,?,NULL)
       ON CONFLICT DO UPDATE SET plain_sha256=excluded.plain_sha256`,
      [ticket.id, field, plain, createHash('sha256').update(plain).digest('hex')],
    );
    for (const copy of kept)
      tx.run('INSERT INTO ticket_filed_files VALUES(?,?,?,?,?,?)', [
        ticket.id,
        field,
        `${copy.stored_file_id}/${copy.path.split('/').at(-1)!}`,
        copy.stored_file_id,
        copy.media_type,
        copy.byte_count,
      ]);
  }
  const field_ids = ticket.workflow.fields.map((f) => f.id);
  const stored = tx.get<{ field_values: string; field_approvals: string }>(
    'SELECT field_values,field_approvals FROM tickets WHERE id=?',
    [ticket.id],
  )!;
  tx.run('UPDATE tickets SET field_values=?,field_approvals=?,updated_at=? WHERE id=?', [
    codec.replace_declared_values(
      stored.field_values,
      { ...ticket.field_values, [field]: plain },
      field_ids,
    ),
    codec.replace_declared_approvals(
      stored.field_approvals,
      {
        ...ticket.field_approvals,
        [field]: {
          ...approval,
          sent_back: {
            operation_id: o.operation_id,
            ...(files_without_copy.length ? { files_without_copy } : {}),
            ...(o.copies.length ? { copies: Object.fromEntries(addresses) } : {}),
            ...(o.note_files.length
              ? {
                  note_files: o.note_files.map((file) => ({
                    address: filed_address(ticket.id, file.stored_file_id, file.path),
                    name: file.path,
                    media_type: file.media_type,
                    byte_count: file.byte_count,
                  })),
                }
              : {}),
          },
        },
      },
      field_ids,
    ),
    now,
    ticket.id,
  ]);
  return true;
}

/** The next round starts with the parts of the last one, so its Worker files only what changes. */
function start_next_round(
  tx: TransactionSql,
  ticket_id: string,
  field: string,
  next_field: string,
  { next_round_files }: SentBackCopies,
): void {
  tx.run(
    `INSERT INTO ticket_filed_texts(ticket_id,field,filed_text,plain_sha256,edited_at)
     SELECT ticket_id,?,filed_text,plain_sha256,edited_at FROM ticket_filed_texts WHERE ticket_id=? AND field=?`,
    [next_field, ticket_id, field],
  );
  tx.run(
    `INSERT INTO ticket_filed_html(ticket_id,field,path,sha256,byte_count,html)
     SELECT ticket_id,?,path,sha256,byte_count,html FROM ticket_filed_html WHERE ticket_id=? AND field=?`,
    [next_field, ticket_id, field],
  );
  for (const [stored_file_id, next_id] of next_round_files) {
    copy_file_writers(tx, { kind: 'ticket', id: ticket_id }, stored_file_id, next_id);
    tx.run(
      `INSERT INTO ticket_filed_files(ticket_id,field,path,stored_file_id,media_type,byte_count)
       SELECT ticket_id,?,path,?,media_type,byte_count FROM ticket_filed_files
       WHERE ticket_id=? AND field=? AND stored_file_id=?`,
      [next_field, next_id, ticket_id, field, stored_file_id],
    );
  }
}
