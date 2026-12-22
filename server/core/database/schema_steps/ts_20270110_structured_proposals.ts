import type { SchemaStepBody } from './contracts.ts';

/**
 * What a proposal with parts holds beside its plain text. `tickets` keeps that plain text, so
 * every reader of a proposal still finds it there. A stage of free text has no row here.
 *
 * `plain_sha256` is of the plain text that this text gave. A Ticket whose plain text is a
 * different one got it from a release that does not know parts, so the filed text is out of date.
 * `edited_at` marks an edit after the filing, which left the HTML parts as they were. The bytes
 * of a stored file are on disk, under the id that its row names.
 */
export const structured_proposals_step: SchemaStepBody = {
  revision: 'ts_20270110_structured_proposals',
  apply(tx) {
    tx.run(`CREATE TABLE ticket_filed_texts (
      ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      field TEXT NOT NULL, filed_text TEXT NOT NULL, plain_sha256 TEXT NOT NULL,
      edited_at INTEGER,
      PRIMARY KEY(ticket_id,field))`);
    tx.run(`CREATE TABLE ticket_filed_html (
      ticket_id TEXT NOT NULL, field TEXT NOT NULL, path TEXT NOT NULL,
      sha256 TEXT NOT NULL, byte_count INTEGER NOT NULL, html TEXT NOT NULL,
      PRIMARY KEY(ticket_id,field,path),
      FOREIGN KEY(ticket_id,field) REFERENCES ticket_filed_texts(ticket_id,field) ON DELETE CASCADE)`);
    tx.run(`CREATE TABLE ticket_filed_files (
      ticket_id TEXT NOT NULL, field TEXT NOT NULL, path TEXT NOT NULL,
      stored_file_id TEXT NOT NULL UNIQUE, media_type TEXT NOT NULL, byte_count INTEGER NOT NULL,
      PRIMARY KEY(ticket_id,field,path),
      FOREIGN KEY(ticket_id,field) REFERENCES ticket_filed_texts(ticket_id,field) ON DELETE CASCADE)`);
    // A design never changes, so a stage names it by its content.
    tx.run('CREATE TABLE stage_designs (sha256 TEXT PRIMARY KEY, html TEXT NOT NULL)');
  },
};
