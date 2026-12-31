import { randomUUID } from 'node:crypto';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { LessonNotUsed } from '../contracts.ts';
import type { LeftOut } from './left_out.ts';
import type { OwnWords } from './contracts.ts';
import { FETCHED_LINKS_HEADER } from './links.ts';

/**
 * - ticket: a finished Ticket. The moment is when it was Done.
 * - day: one day of a Manager or The Boss.
 * - version: a new version of the guidance of a stage. An edit of the User becomes a note.
 * - guidance: the guidance of a stage, as soon as its evidence changes.
 * - advice: the model and effort for a Worker type, on the day after a remark about it.
 * - working_text: how the User wants to be worked with, on the day after a remark about all work.
 * - join and remove: the skill of GBrain for idea pages, each week and each month.
 * - day_end: finds what a new day brings.
 * - left_out: what the User does not want saved. The moment says when they said it, and never what.
 */
export type WorkKind =
  | 'ticket'
  | 'day'
  | 'version'
  | 'guidance'
  | 'advice'
  | 'working_text'
  | 'join'
  | 'remove'
  | 'day_end'
  | 'left_out';
export interface QueuedWork {
  readonly kind: WorkKind;
  readonly subject_id: string;
  readonly moment: string;
  /** `read` makes the note, and `file` puts it into the pages. */
  readonly state: 'read' | 'file' | 'done' | 'set_aside';
  readonly attempts: number;
  /** The address of the note in the memory, or the list of the first removal. */
  readonly note: string | null;
  readonly updated_at: number;
}
type WorkName = Pick<QueuedWork, 'kind' | 'subject_id' | 'moment'>;

/** A fingerprint of the last text of each result that went into the queue for filing. */
export type QueuedResults = Readonly<Record<string, string>>;
interface SavedNote {
  readonly words: OwnWords[];
  /** Null when nothing waits for a page. */
  readonly points: string[] | null;
  readonly results?: QueuedResults;
  readonly waiting_browser?: 1;
  /** The stored originals of this work: each path, with the key of its file in the work. */
  readonly originals?: Readonly<Record<string, string>>;
  /** Files that waited before the User asked to leave something out. The new reading looks at them. */
  readonly old_files?: readonly string[];
}

/**
 * The originals that the User does not want saved, in a row that stays when their note goes away.
 * `waiting` must still go. A restored copy brings all of them back.
 */
const REMOVED = 'removed-originals';
const RETRY_SECONDS = [60, 600, 3600, 4 * 3600];
const NEVER = Number.MAX_SAFE_INTEGER;
const PART_MARKS = ['File only: ', 'Link only: ', FETCHED_LINKS_HEADER.trim()];
/** The remarks have their pages. A file, a browser-waiting link, or a later part of a long link still waits. */
const is_waiting_part = (point: string) => PART_MARKS.some((mark) => point.includes('\n' + mark));
const is_file = (point: string) => point.includes('\n' + PART_MARKS[0]);
/** Only such parts of this older reading wait. */
const ONLY_PARTS_WAIT = `older.state IN ('file','set_aside') AND EXISTS (
  SELECT 1 FROM learning_notes AS saved WHERE saved.note=older.note
  AND json_type(own_words)='object' AND json_array_length(own_words,'$.points')>0
  AND NOT EXISTS (SELECT 1 FROM json_each(own_words,'$.points')
    WHERE ${PART_MARKS.map((mark) => `instr(value,char(10)||'${mark}')=0`).join(' AND ')}))`;
/** Only browser-waiting link items remain on this note. */
const ONLY_BROWSER_LINKS_WAIT = `EXISTS (
  SELECT 1 FROM learning_notes AS saved WHERE saved.note=older.note
  AND json_type(own_words)='object'
  AND json_extract(own_words,'$.waiting_browser')=1
  AND json_array_length(own_words,'$.points')>0
  AND NOT EXISTS (SELECT 1 FROM json_each(own_words,'$.points')
    WHERE instr(value,char(10)||'Link only: ')=0))`;

/** Each step is saved before the next one, so a restart or a failure loses nothing. */
export class LearningQueue {
  readonly #database: Database;
  constructor(database: Database) {
    this.#database = database;
  }
  /** The same work twice is one piece of work. */
  add(work: WorkName, now: number, not_before = 0): void {
    this.#database.write((tx) => {
      tx.run(
        `INSERT OR IGNORE INTO learning_work(kind,subject_id,moment,state,next_try_at,created_at,updated_at)
         VALUES(?,?,?,'read',?,?,?)`,
        [work.kind, work.subject_id, work.moment, not_before, now, now],
      );
    });
  }
  stage(subject_id: string, now: number): void {
    const queued = this.#read((sql) =>
      sql.get(
        "SELECT 1 FROM learning_work WHERE kind='guidance' AND subject_id=? AND state='read' AND attempts=0 AND next_try_at<=?",
        [subject_id, now],
      ),
    );
    if (!queued) this.add({ kind: 'guidance', subject_id, moment: randomUUID() }, now);
  }
  next(now: number): QueuedWork[] {
    const rows = this.#database.read((sql) =>
      sql.all<QueuedWork>(
        `SELECT * FROM learning_work AS w WHERE state IN ('read','file') AND next_try_at<=?
           AND (kind<>'ticket' OR NOT EXISTS (
             SELECT 1 FROM learning_work AS older WHERE older.kind='ticket'
             AND older.subject_id=w.subject_id AND older.state<>'done' AND older.rowid<w.rowid
             AND NOT (${ONLY_PARTS_WAIT})))
           -- Later words that could not be read yet can ask not to save these.
           AND (kind<>'ticket' OR state<>'file' OR NOT EXISTS (
             SELECT 1 FROM learning_work AS later WHERE later.kind='ticket' AND later.state='read'
             AND later.subject_id=w.subject_id AND later.rowid>w.rowid AND later.next_try_at>?))
         ORDER BY (kind='guidance'),created_at,rowid LIMIT 4`,
        [now, now],
      ),
    );
    const batch: QueuedWork[] = [];
    for (const row of rows) {
      if (row.kind !== 'ticket') return batch.length ? batch : [row];
      if (!batch.some((one) => one.subject_id === row.subject_id)) batch.push(row);
    }
    return batch;
  }
  /** The day whose end was the last one that is done. */
  last_day_end(subject_id: string): string | null {
    const row = this.#read((sql) =>
      sql.get<{ moment: string }>(
        `SELECT moment FROM learning_work WHERE kind='day_end' AND subject_id=? AND state='done'
         ORDER BY moment DESC LIMIT 1`,
        [subject_id],
      ),
    );
    return row?.moment ?? null;
  }
  /**
   * Later words of a Ticket whose older note still waits for its filing, or was set aside.
   * `can_go_on`: only parts of the older note wait, so these words take them over.
   */
  behind_a_note(now: number): (QueuedWork & { readonly can_go_on: 0 | 1 })[] {
    return this.#database.read((sql) =>
      sql.all<QueuedWork & { can_go_on: 0 | 1 }>(
        `SELECT *, NOT EXISTS (SELECT 1 FROM learning_work AS older WHERE older.kind='ticket'
             AND older.subject_id=w.subject_id AND older.state<>'done' AND older.rowid<w.rowid
             AND NOT (${ONLY_PARTS_WAIT})) AS can_go_on
         FROM learning_work AS w WHERE kind='ticket' AND state='read' AND next_try_at<=?
           AND EXISTS (SELECT 1 FROM learning_work AS older WHERE older.kind='ticket'
             AND older.subject_id=w.subject_id AND older.note IS NOT NULL
             AND older.state IN ('file','set_aside') AND older.rowid<w.rowid)
         ORDER BY rowid`,
        [now],
      ),
    );
  }
  /** A later reading leaves the same out, whatever the model says then. */
  left_out(subject_id: string): LeftOut[] {
    return this.#database
      .read((sql) =>
        sql.all<{ moment: string }>(
          "SELECT moment FROM learning_work WHERE kind='left_out' AND subject_id=?",
          [subject_id],
        ),
      )
      .map(({ moment }) => JSON.parse(moment) as LeftOut);
  }
  leave_out(subject_id: string, left_out: readonly LeftOut[], now: number): void {
    const before = this.left_out(subject_id).length;
    this.#database.write((tx) => {
      for (const one of left_out)
        tx.run(
          `INSERT OR IGNORE INTO learning_work(kind,subject_id,moment,state,created_at,updated_at)
           VALUES('left_out',?,?,'done',?,?)`,
          [subject_id, JSON.stringify(one), now, now],
        );
      // Else "Try again" files the old points when the new reading fails.
      for (const { note, own_words } of tx.all<{ note: string; own_words: string }>(
        `SELECT note,own_words FROM learning_notes WHERE json_type(own_words)='object' AND note IN (
           SELECT note FROM learning_work WHERE subject_id=? AND note IS NOT NULL
           AND (kind='ticket' OR (kind='day' AND state='read')))`,
        [subject_id],
      )) {
        const { waiting_browser: _, ...saved } = JSON.parse(own_words) as SavedNote;
        const old_files = [...(saved.old_files ?? []), ...(saved.points?.filter(is_file) ?? [])];
        tx.run('UPDATE learning_notes SET own_words=? WHERE note=?', [
          JSON.stringify({ ...saved, points: null, old_files }),
          note,
        ]);
      }
      // A waiting filing still holds the words, so it reads its Ticket again.
      tx.run(
        `UPDATE learning_work SET state='read',attempts=0,next_try_at=0
         WHERE kind='ticket' AND subject_id=? AND state IN ('file','set_aside') AND note IS NOT NULL`,
        [subject_id],
      );
    });
    if (this.left_out(subject_id).length === before)
      throw new Error('The same words are still in the work');
  }
  /** The last reading of this Ticket whose remarks have their pages. */
  ticket_before(work: WorkName): {
    readonly read_until: number | null;
    readonly note: string | null;
  } {
    return this.#read((sql) =>
      sql.get<{ read_until: number | null; note: string | null }>(
        `SELECT max(CAST(moment AS INTEGER)) AS read_until, max(note) AS note
         FROM learning_work AS older WHERE kind='ticket' AND subject_id=? AND moment<>?
           AND (state='done' OR ${ONLY_PARTS_WAIT})`,
        [work.subject_id, work.moment],
      ),
    )!;
  }
  done(work: WorkName, now: number, note?: string): void {
    this.#change(work, "state='done',attempts=0,next_try_at=0,note=coalesce(?,note),updated_at=?", [
      note ?? null,
      now,
    ]);
  }
  /**
   * The waiting parts of an older reading go on with this one, so they never hold it back.
   * False when an older note must go first, because this reading found a request not to save.
   */
  take_over_parts(work: WorkName, now: number): boolean {
    this.#database.write((tx) =>
      tx.run(
        `UPDATE learning_work AS older SET state='done',attempts=0,next_try_at=0,updated_at=?
         WHERE kind='ticket' AND subject_id=? AND moment<>? AND ${ONLY_PARTS_WAIT}`,
        [now, work.subject_id, work.moment],
      ),
    );
    return !this.#read((sql) =>
      sql.get(
        `SELECT 1 FROM learning_work AS older WHERE kind='ticket' AND subject_id=? AND state<>'done'
           AND rowid<(SELECT rowid FROM learning_work WHERE kind='ticket' AND subject_id=? AND moment=?)`,
        [work.subject_id, work.subject_id, work.moment],
      ),
    );
  }
  /** The page of a file that is left out now must still say that the file is gone. */
  waiting_parts(note: string, left_out: ReadonlySet<string> = new Set()): string[] {
    const { points, old_files = [] } = this.pending(note);
    const gone = old_files
      .filter((point) => left_out.has(/^Context files: (.+)$/m.exec(point)![1]!))
      .map((point) => point.replace(/^File names: .*$/m, 'File names: ["A file"]'));
    return [...(points?.filter(is_waiting_part) ?? []), ...gone];
  }
  reread(work: QueuedWork): void {
    this.#change(work, "state='read', attempts=0,next_try_at=0", []);
  }
  /**
   * The note is in the memory. The User's words of it are kept here, where no agent can write.
   * `results` changes only together with the points, so a reading that files no result, or that
   * stopped before this, never makes a changed result look filed.
   */
  file(
    work: WorkName,
    now: number,
    note: string,
    words: readonly OwnWords[],
    points: readonly string[],
    results: QueuedResults = this.queued_results(note),
  ): void {
    const originals = this.originals(note);
    const saved = JSON.stringify({ words, points, results, originals });
    this.#database.write((tx) => {
      tx.run(
        `INSERT INTO learning_notes(note,own_words) VALUES(?,?)
         ON CONFLICT(note) DO UPDATE SET own_words=excluded.own_words`,
        [note, saved],
      );
      tx.run(
        `UPDATE learning_work SET state='file',attempts=0,next_try_at=0,note=?,updated_at=?
         WHERE kind=? AND subject_id=? AND moment=?`,
        [note, now, work.kind, work.subject_id, work.moment],
      );
    });
  }
  /** A restart goes on with these points. The words and the queued results stay. */
  still_waiting(note: string, points: readonly string[]): void {
    this.#database.write((tx) =>
      tx.run(
        "UPDATE learning_notes SET own_words=json_set(own_words,'$.points',json(?)) WHERE note=?",
        [JSON.stringify(points), note],
      ),
    );
  }
  pending(note: string): SavedNote {
    const row = this.#database.read((sql) =>
      sql.get<{ own_words: string }>('SELECT own_words FROM learning_notes WHERE note=?', [note]),
    );
    if (!row) return { words: [], points: null };
    const saved = JSON.parse(row.own_words) as OwnWords[] | SavedNote;
    return Array.isArray(saved) ? { words: saved, points: null } : saved;
  }
  queued_results(note: string): QueuedResults {
    return this.pending(note).results ?? {};
  }
  originals(note: string): Readonly<Record<string, string>> {
    return this.pending(note).originals ?? {};
  }
  /** This is written before the file is stored. The same file can come again in a message that stays. */
  add_original(note: string, path: string, key: string): void {
    this.keep_originals(note, { ...this.originals(note), [path]: key });
    const { [path]: _, ...others } = this.originals(REMOVED);
    this.keep_originals(REMOVED, others);
  }
  waiting_removals(): string[] {
    return Object.entries(this.originals(REMOVED)).flatMap(([path, state]) =>
      state === 'waiting' ? path : [],
    );
  }
  set_removal(path: string, state: 'waiting' | 'gone'): void {
    const originals = { ...this.originals(REMOVED), [path]: state };
    this.#database.write((tx) =>
      tx.run('INSERT OR IGNORE INTO learning_notes(note,own_words) VALUES(?,?)', [
        REMOVED,
        JSON.stringify({ words: [], points: null } satisfies SavedNote),
      ]),
    );
    this.keep_originals(REMOVED, originals);
  }
  keep_originals(note: string, originals: Readonly<Record<string, string>>): void {
    this.#database.write((tx) =>
      tx.run(
        "UPDATE learning_notes SET own_words=json_set(own_words,'$.originals',json(?)) WHERE note=? AND json_type(own_words)='object'",
        [JSON.stringify(originals), note],
      ),
    );
  }
  filed(work: QueuedWork, now: number, words: OwnWords[], points: string[]) {
    const results = this.queued_results(work.note!);
    const originals = this.originals(work.note!);
    const saved: OwnWords[] | SavedNote =
      points.length || Object.keys({ ...results, ...originals }).length
        ? { words, points: points.length ? points : null, results, originals }
        : words;
    this.#database.write((tx) => {
      tx.run('UPDATE learning_notes SET own_words=? WHERE note=?', [
        JSON.stringify(saved),
        work.note,
      ]);
      if (points.length) return;
      tx.run('UPDATE learning_notes SET not_used=? WHERE note=?', ['[]', work.note]);
      tx.run(
        "UPDATE learning_work SET state='done',attempts=0,next_try_at=0,updated_at=? WHERE kind=? AND subject_id=? AND moment=?",
        [now, work.kind, work.subject_id, work.moment],
      );
    });
  }
  remove_note(note: string, now?: number): void {
    this.#database.write((tx) => {
      tx.run('DELETE FROM learning_notes WHERE note=?', [note]);
      tx.run(
        "UPDATE learning_work SET state='done',attempts=0,next_try_at=0,updated_at=coalesce(?,updated_at) WHERE note=? AND state IN ('file','set_aside')",
        [now ?? null, note],
      );
    });
  }
  /** Any agent can change a page. This says which text of the page is ours. */
  keep_own_text(page: string, fingerprint: string): void {
    const saved: SavedNote = { words: [], points: null, results: { text: fingerprint } };
    this.#database.write((tx) =>
      tx.run(
        `INSERT INTO learning_notes(note,own_words) VALUES(?,?)
         ON CONFLICT(note) DO UPDATE SET own_words=excluded.own_words`,
        [page, JSON.stringify(saved)],
      ),
    );
  }
  own_text(page: string): string | null {
    return this.queued_results(page).text ?? null;
  }
  /** What the User wrote in each message of a note. */
  own_words(note: string): OwnWords[] {
    return this.pending(note).words;
  }
  /** The last filing of a note counts. These never go into the memory, so no agent finds them there. */
  keep_not_used(note: string, lessons: readonly LessonNotUsed[]): void {
    this.#database.write((tx) =>
      tx.run('UPDATE learning_notes SET not_used=? WHERE note=?', [JSON.stringify(lessons), note]),
    );
  }
  unused(note: string): LessonNotUsed[] {
    const row = this.#read((sql) =>
      sql.get<{ not_used: string }>('SELECT not_used FROM learning_notes WHERE note=?', [note]),
    );
    return JSON.parse(row?.not_used ?? '[]');
  }
  add_not_used(note: string, missing: LessonNotUsed) {
    const before = this.unused(note);
    const said = missing.said.filter(
      (one) => !before.some((item) => item.said.some((existing) => one.words === existing.words)),
    );
    if (said.length) this.keep_not_used(note, [...before, { ...missing, said }]);
  }
  /** The newest first. */
  not_used(): LessonNotUsed[] {
    const rows = this.#database.read((sql) =>
      sql.all<{ not_used: string }>("SELECT not_used FROM learning_notes WHERE not_used<>'[]'"),
    );
    const held = this.#database.read((sql) =>
      sql.all<QueuedWork>(
        "SELECT * FROM learning_work WHERE state='set_aside' AND note IS NULL AND kind IN ('ticket','day','version')",
      ),
    );
    return rows
      .flatMap(({ not_used }) => JSON.parse(not_used) as LessonNotUsed[])
      .concat(
        held.map(({ subject_id, moment, updated_at }): LessonNotUsed => ({
          title: 'The memory could not read this work',
          text: [subject_id, moment].join(' · '),
          said: [],
          why: 'not_filed',
          stopped_at: updated_at,
        })),
      )
      .sort((one, other) => other.stopped_at - one.stopped_at);
  }
  /** The memory came back as it was at this time, so the notes of all later work are gone. */
  do_again(done_after: number): void {
    for (const path of Object.keys(this.originals(REMOVED))) this.set_removal(path, 'waiting');
    this.#database.write((tx) => {
      // Their pages are gone too, so no result or file of these notes counts as queued.
      tx.run(
        `UPDATE learning_notes SET own_words=json_set(json_remove(own_words,'$.results','$.waiting_browser'),'$.points',json('null'))
         WHERE json_type(own_words)='object' AND note IN (
           SELECT note FROM learning_work WHERE updated_at>=? AND kind='ticket' AND note IS NOT NULL)`,
        [done_after],
      );
      tx.run(
        `UPDATE learning_work SET attempts=0,next_try_at=0,
           state=CASE WHEN kind='remove' AND note IS NOT NULL THEN 'file' ELSE 'read' END
         WHERE updated_at>=? AND (
           (kind IN ('version','join','remove') AND state='done')
           OR (kind IN ('ticket','day','version') AND note IS NOT NULL))`,
        [done_after],
      );
    });
  }
  /** After the last failure the work waits for the User, and the next work goes on. Then it is true. */
  failed(work: QueuedWork, now: number): boolean {
    const wait = RETRY_SECONDS[work.attempts];
    if (wait === undefined) this.#change(work, "state='set_aside',updated_at=?", [now]);
    else this.#change(work, 'attempts=attempts+1,next_try_at=?', [now + wait]);
    return wait === undefined;
  }
  /** Defers browser-only link items without consuming failure attempts. */
  defer_browser(work: QueuedWork, next_try_at: number): void {
    this.#database.write((tx) => {
      if (work.note) {
        tx.run(
          "UPDATE learning_notes SET own_words=json_set(own_words,'$.waiting_browser',1) WHERE note=? AND json_type(own_words)='object'",
          [work.note],
        );
      }
      tx.run('UPDATE learning_work SET next_try_at=? WHERE kind=? AND subject_id=? AND moment=?', [
        next_try_at,
        work.kind,
        work.subject_id,
        work.moment,
      ]);
    });
  }
  /** Wakes ONLY work that is waiting for a browser, never removal approvals or normal failure backoffs. */
  wake_browser_waiting(now: number): void {
    this.#database.write((tx) => {
      tx.run(
        `UPDATE learning_work AS older
         SET state='file', attempts=0, next_try_at=?
         WHERE older.kind IN ('ticket','day','version')
           AND older.state IN ('file','set_aside')
           AND (older.state='set_aside' OR older.next_try_at>?)
           AND ${ONLY_BROWSER_LINKS_WAIT}`,
        [now, now],
      );
    });
  }
  /** The memory shows this list and waits for a yes. */
  ask_first(work: WorkName, list: string): void {
    this.#change(work, "state='file',note=?,next_try_at=?", [list, NEVER]);
  }
  /** The User said yes to a list before. */
  removal_allowed(): boolean {
    return (
      this.#read((sql) =>
        sql.get(
          "SELECT 1 FROM learning_work WHERE kind='remove' AND state='done' AND note IS NOT NULL",
        ),
      ) !== null
    );
  }
  allow_removal(now: number): void {
    this.#database.write((tx) =>
      tx.run("UPDATE learning_work SET next_try_at=? WHERE kind='remove' AND next_try_at=?", [
        now,
        NEVER,
      ]),
    );
  }
  try_again(): void {
    this.#database.write((tx) => {
      tx.run(
        `UPDATE learning_work SET attempts=0,next_try_at=0,state=CASE state WHEN 'set_aside'
           THEN CASE WHEN note IS NULL THEN 'read' ELSE 'file' END ELSE state END
         WHERE state='set_aside' OR (attempts>0 AND state IN ('read','file'))`,
      );
    });
  }
  view(now: number) {
    return this.#database.read((sql) => {
      const { waiting, set_aside } = sql.get<{ waiting: number; set_aside: number }>(
        `SELECT coalesce(sum(kind IN ('ticket','day','version') AND state IN ('read','file') AND next_try_at<=?),0) AS waiting,
           coalesce(sum(state='set_aside'),0) AS set_aside FROM learning_work`,
        [now + RETRY_SECONDS.at(-1)!],
      )!;
      const removal = sql.get<{ note: string }>(
        "SELECT note FROM learning_work WHERE kind='remove' AND next_try_at=?",
        [NEVER],
      );
      return {
        waiting,
        set_aside,
        first_removal: removal?.note ?? null,
      };
    });
  }
  #read<T>(read: (sql: ReadSql) => T | undefined): T | null {
    return this.#database.read(read) ?? null;
  }
  #change(work: WorkName, change: string, values: (string | number | null)[]): void {
    this.#database.write((tx: TransactionSql) => {
      tx.run(`UPDATE learning_work SET ${change} WHERE kind=? AND subject_id=? AND moment=?`, [
        ...values,
        work.kind,
        work.subject_id,
        work.moment,
      ]);
    });
  }
}
