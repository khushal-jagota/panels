import type { SchemaStepBody } from './contracts.ts';

/**
 * The shared record of changes and the ids of things. Only `server/things/` reads the tables. Each
 * part can read the view `thing_state`, which says which id leads to which, after all merges.
 */
export const things_step: SchemaStepBody = {
  revision: 'ts_20270319_things',
  apply(tx) {
    tx.run(`CREATE TABLE thing_acts (
      act_id TEXT PRIMARY KEY,
      who TEXT NOT NULL,
      for_whom TEXT,
      started_at INTEGER NOT NULL,
      more_comes INTEGER NOT NULL CHECK(more_comes IN (0,1))
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE thing_answers (
      act_id TEXT NOT NULL REFERENCES thing_acts(act_id),
      number INTEGER NOT NULL,
      things TEXT NOT NULL,
      PRIMARY KEY(act_id,number)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE thing_lines (
      line_id INTEGER PRIMARY KEY AUTOINCREMENT,
      act_id TEXT NOT NULL REFERENCES thing_acts(act_id),
      writer TEXT NOT NULL,
      about TEXT NOT NULL,
      what TEXT NOT NULL CHECK(what IN ('made','changed','moved','deleted','brought_back')),
      before TEXT,
      after TEXT,
      together TEXT,
      cannot_go_back TEXT,
      at INTEGER NOT NULL,
      last_at INTEGER NOT NULL,
      UNIQUE(act_id,writer,about)
    )`);
    tx.run(`CREATE TABLE thing_line_things (
      kind TEXT NOT NULL,
      thing_id TEXT NOT NULL,
      line_id INTEGER NOT NULL REFERENCES thing_lines(line_id),
      PRIMARY KEY(kind,thing_id,line_id)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE thing_outside_ids (
      kind TEXT NOT NULL,
      outside_id_sha256 TEXT NOT NULL,
      thing_id TEXT NOT NULL,
      PRIMARY KEY(kind,outside_id_sha256)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE thing_merges (
      kind TEXT NOT NULL,
      thing_id TEXT NOT NULL,
      leads_to TEXT NOT NULL,
      PRIMARY KEY(kind,thing_id)
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_thing_merges_leads_to ON thing_merges(kind,leads_to)');
    tx.run(`CREATE VIEW thing_state AS
      WITH RECURSIVE way(kind,thing_id,leads_to) AS (
        SELECT kind,thing_id,leads_to FROM thing_merges
        UNION ALL
        SELECT w.kind,w.thing_id,m.leads_to FROM way w
        JOIN thing_merges m ON m.kind=w.kind AND m.thing_id=w.leads_to
      )
      SELECT w.kind,w.thing_id,w.leads_to FROM way w WHERE NOT EXISTS (
        SELECT 1 FROM thing_merges m WHERE m.kind=w.kind AND m.thing_id=w.leads_to
      )`);
  },
};
