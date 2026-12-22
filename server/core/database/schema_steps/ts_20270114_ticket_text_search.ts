import type { SchemaStepBody } from './contracts.ts';

/** The searched columns, and the text that a search reads in each. A damaged value has no text. */
const columns: readonly { name: string; text: (ticket: string) => string }[] = [
  { name: 'title', text: (ticket) => `${ticket}.title` },
  { name: 'recap', text: (ticket) => `${ticket}.recap` },
  {
    name: 'field_values',
    text: (ticket) =>
      `CASE WHEN json_valid(${ticket}.field_values) THEN (SELECT group_concat(value,char(10)) FROM json_each(${ticket}.field_values)) END`,
  },
  {
    name: 'pending_proposal',
    text: (ticket) =>
      `CASE WHEN json_valid(${ticket}.pending_proposal) THEN json_extract(${ticket}.pending_proposal,'$.body') END`,
  },
];

/**
 * Ticket search finds text here and does not read every Ticket. Each column has its own entry, so
 * a new recap does not index the long Stage texts again. The entry of column n has the rowid
 * `document id * 4 + n`.
 *
 * A later step that builds `tickets` again must create these triggers again. SQLite drops them with
 * the old table, and no schema check reports it.
 */
export const ticket_text_search_step: SchemaStepBody = {
  revision: 'ts_20270114_ticket_text_search',
  apply(tx) {
    // An explicit document ID keeps the entries stable even if VACUUM moves the Ticket.
    tx.run(
      'CREATE TABLE ticket_search_documents (id INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL UNIQUE)',
    );
    // The index keeps no copy of the text. Its three-character terms find any part of a word.
    tx.run(
      "CREATE VIRTUAL TABLE ticket_search USING fts5(body, content='', contentless_delete=1, tokenize='trigram')",
    );
    tx.run('INSERT INTO ticket_search_documents(ticket_id) SELECT id FROM tickets ORDER BY id');
    const entries = columns.map(
      ({ text }, n) =>
        (ticket: string) =>
          `INSERT INTO ticket_search(rowid,body) SELECT d.id*4+${n},${text(ticket)}`,
    );
    for (const entry of entries)
      tx.run(
        `${entry('t')} FROM ticket_search_documents d JOIN tickets t ON t.id=d.ticket_id ORDER BY d.id`,
      );
    const new_document = 'FROM ticket_search_documents d WHERE d.ticket_id=new.id;';
    tx.run(`CREATE TRIGGER ticket_search_insert AFTER INSERT ON tickets BEGIN
      INSERT INTO ticket_search_documents(ticket_id) VALUES (new.id);
      ${entries.map((entry) => `${entry('new')} ${new_document}`).join('\n      ')}
    END`);
    for (const [n, { name }] of columns.entries())
      tx.run(`CREATE TRIGGER ticket_search_update_${name} AFTER UPDATE OF ${name} ON tickets
        WHEN old.${name} IS NOT new.${name} BEGIN
        DELETE FROM ticket_search WHERE rowid=(SELECT id*4+${n} FROM ticket_search_documents WHERE ticket_id=new.id);
        ${entries[n]!('new')} ${new_document}
      END`);
    tx.run(`CREATE TRIGGER ticket_search_delete AFTER DELETE ON tickets BEGIN
      ${columns.map((_, n) => `DELETE FROM ticket_search WHERE rowid=(SELECT id*4+${n} FROM ticket_search_documents WHERE ticket_id=old.id);`).join('\n      ')}
      DELETE FROM ticket_search_documents WHERE ticket_id=old.id;
    END`);
  },
};
