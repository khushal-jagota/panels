import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { About, Act, Author, By, HistoryEntry, Line, Thing } from '../contracts.ts';
import { joined_what } from './logic.ts';

const json = (value: unknown): string | null =>
  value === null || value === undefined ? null : JSON.stringify(value);
const parsed = <T>(text: string | null): T | null =>
  text === null ? null : (JSON.parse(text) as T);

/** An agent can get a new conversation between two calls of one act, and is still the same author. */
function author_key(who: Author): string {
  return JSON.stringify(who.kind === 'agent' ? [who.kind, who.agent.kind, who.agent.id] : who);
}
/** A random id that two authors share is a mistake, and undo takes an act back as one. */
export function require_own_act(sql: ReadSql, act: Act): void {
  const saved = sql.get<{ who: string }>('SELECT who FROM thing_acts WHERE act_id=?', [act.id]);
  if (saved && author_key(JSON.parse(saved.who) as Author) !== author_key(act.by.who))
    throw new PlannerError('validation', 'this act belongs to another author', { act: act.id });
}
/** Starts the act, or opens it again. */
export function save_act(tx: TransactionSql, act: Act, now: number): void {
  tx.run(
    `INSERT INTO thing_acts(act_id,who,for_whom,started_at,more_comes) VALUES (?,?,?,?,1)
     ON CONFLICT(act_id) DO UPDATE SET more_comes=1`,
    [act.id, JSON.stringify(act.by.who), json(act.by.for_whom), now],
  );
}
/** Does nothing if the act never started. */
export function finish_act(tx: TransactionSql, act: Act): void {
  tx.run('UPDATE thing_acts SET more_comes=0 WHERE act_id=?', [act.id]);
}

/** The things of a change that this act has saved already. */
export function saved_things(sql: ReadSql, act_id: string, number: number): Thing[] | null {
  const row = sql.get<{ things: string }>(
    'SELECT things FROM thing_answers WHERE act_id=? AND number=?',
    [act_id, number],
  );
  return row === undefined ? null : (JSON.parse(row.things) as Thing[]);
}
export function save_answer(
  tx: TransactionSql,
  act_id: string,
  number: number,
  things: readonly Thing[],
): void {
  tx.run('INSERT INTO thing_answers(act_id,number,things) VALUES (?,?,?)', [
    act_id,
    number,
    JSON.stringify(things),
  ]);
}

export function add_line(
  tx: TransactionSql,
  act_id: string,
  writer: string,
  line: Line,
  now: number,
): void {
  const about = JSON.stringify(
    line.about.map(({ kind, id, part, field }) => ({ kind, id, part, field })),
  );
  const after = json(line.after);
  const together = line.together ?? null;
  const cannot_go_back = line.cannot_go_back ?? null;
  const earlier = tx.get<{ line_id: number; what: Line['what'] }>(
    'SELECT line_id,what FROM thing_lines WHERE act_id=? AND writer=? AND about=?',
    [act_id, writer, about],
  );
  if (earlier !== undefined) {
    tx.run(
      `UPDATE thing_lines SET what=?,after=?,together=COALESCE(?,together),
       cannot_go_back=COALESCE(?,cannot_go_back),last_at=? WHERE line_id=?`,
      [joined_what(earlier.what, line.what), after, together, cannot_go_back, now, earlier.line_id],
    );
    return;
  }
  const { lastInsertRowid } = tx.run(
    `INSERT INTO thing_lines(act_id,writer,about,what,before,after,together,cannot_go_back,at,last_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      act_id,
      writer,
      about,
      line.what,
      json(line.before),
      after,
      together,
      cannot_go_back,
      now,
      now,
    ],
  );
  // Two parts or fields of one thing can stand in one line.
  for (const { kind, id } of line.about)
    tx.run('INSERT OR IGNORE INTO thing_line_things(kind,thing_id,line_id) VALUES (?,?,?)', [
      kind,
      id,
      lastInsertRowid as number,
    ]);
}

interface LineRow {
  line_id: number;
  act_id: string;
  who: string;
  for_whom: string | null;
  writer: string;
  about: string;
  what: Line['what'];
  before: string | null;
  after: string | null;
  together: string | null;
  cannot_go_back: string | null;
  at: number;
  last_at: number;
}
/** The newest first. `before_line` goes on after an earlier answer. */
export function lines_about(
  sql: ReadSql,
  kind: string,
  ids: readonly string[],
  limit: number,
  before_line: number | null,
): HistoryEntry[] {
  return sql
    .all<LineRow>(
      `SELECT l.*,a.who,a.for_whom FROM thing_lines l JOIN thing_acts a ON a.act_id=l.act_id
       WHERE l.line_id IN (
         SELECT line_id FROM thing_line_things
         WHERE kind=? AND thing_id IN (SELECT value FROM json_each(?)) AND line_id<?
       ) ORDER BY l.line_id DESC LIMIT ?`,
      [kind, JSON.stringify(ids), before_line ?? Number.MAX_SAFE_INTEGER, limit],
    )
    .map((row) => ({
      line_id: row.line_id,
      act: row.act_id,
      by: { who: JSON.parse(row.who), for_whom: parsed(row.for_whom) } as By,
      at: row.at,
      last_at: row.last_at,
      writer: row.writer,
      what: row.what,
      about: JSON.parse(row.about) as About[],
      before: parsed(row.before),
      after: parsed(row.after),
      ...(row.together === null ? {} : { together: row.together }),
      ...(row.cannot_go_back === null ? {} : { cannot_go_back: row.cannot_go_back }),
    }));
}
/** Who, when and which thing stay. */
export function forget_words(tx: TransactionSql, kind: string, ids: readonly string[]): void {
  tx.run(
    `UPDATE thing_lines SET before=NULL,after=NULL,cannot_go_back='It was deleted for good.'
     WHERE line_id IN (
       SELECT line_id FROM thing_line_things
       WHERE kind=? AND thing_id IN (SELECT value FROM json_each(?))
     )`,
    [kind, JSON.stringify(ids)],
  );
}
