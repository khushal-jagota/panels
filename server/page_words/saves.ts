import { randomBytes } from 'node:crypto';
import type { Node } from 'prosemirror-model';
import { Step } from 'prosemirror-transform';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { By } from '../things/index.ts';
import {
  START_OF_PAGE,
  empty_page,
  page_schema,
  type PageSave,
} from '../shared/page_steps/index.ts';
import { PAGE_WORDS } from './configuration.ts';
import type { PageSaveBy } from './contracts.ts';

/** A page with its whole text, at one place. */
export interface PageAt {
  readonly page: string;
  readonly place: string;
  /** How many steps the page has here. */
  readonly last_step: number;
  readonly doc: Node;
}
export interface SavedBy {
  readonly act_id: string;
  readonly change_number: number;
  readonly by: By;
  readonly saved_at: number;
}

const in_memory = new Map<string, PageAt>();

export const new_id = (): string => randomBytes(9).toString('base64url');

interface Place {
  readonly id: string;
  readonly last_step: number;
}
const start: Place = { id: START_OF_PAGE, last_step: 0 };

function newest_place(sql: ReadSql, page: string): Place {
  return (
    sql.get<Place>(
      'SELECT id,last_step FROM page_word_saves WHERE page_id=? ORDER BY last_step DESC LIMIT 1',
      [page],
    ) ?? start
  );
}

function find_place(sql: ReadSql, page: string, id: string): Place | undefined {
  if (id === START_OF_PAGE) return start;
  return sql.get<Place>('SELECT id,last_step FROM page_word_saves WHERE page_id=? AND id=?', [
    page,
    id,
  ]);
}

/** The saves after a place, or null if the home does not know the place. */
export function saves_after(sql: ReadSql, page: string, place: string): PageSaveBy[] | null {
  const from = find_place(sql, page, place);
  return from ? saves_between(sql, page, from.last_step, Number.MAX_SAFE_INTEGER) : null;
}

function saves_between(sql: ReadSql, page: string, from: number, to: number): PageSaveBy[] {
  return sql
    .all<{ id: string; client: string; steps: string; made_by: string }>(
      `SELECT id,client,steps,made_by FROM page_word_saves
       WHERE page_id=? AND last_step>? AND last_step<=? ORDER BY last_step`,
      [page, from, to],
    )
    .map(({ id, client, steps, made_by }) => ({
      id,
      client,
      steps: JSON.parse(steps) as unknown[],
      by: JSON.parse(made_by) as By,
    }));
}

export const steps_of = (saves: readonly PageSave[]): Step[] =>
  saves.flatMap(({ steps }) => steps.map((json) => Step.fromJSON(page_schema, json)));

/** The page as it stands, or as it stood at a place. Null if the home does not know the place. */
export function page_at(sql: ReadSql, page: string, place?: string): PageAt | null {
  const newest = newest_place(sql, page);
  const wanted = place === undefined ? newest : find_place(sql, page, place);
  if (!wanted) return null;
  const held = in_memory.get(page);
  // A write that was rolled back can stand in memory. Its id then stands in no row.
  if (held?.place === wanted.id) return held;
  const held_place = held && find_place(sql, page, held.place);
  const copy = sql.get<{ last_step: number; document: string }>(
    `SELECT last_step,document FROM page_word_copies
     WHERE page_id=? AND last_step<=? ORDER BY last_step DESC LIMIT 1`,
    [page, wanted.last_step],
  );
  let from = 0;
  let doc = empty_page;
  if (held_place && held_place.last_step <= wanted.last_step) {
    from = held_place.last_step;
    doc = held.doc;
  }
  if (copy && copy.last_step > from) {
    from = copy.last_step;
    doc = page_schema.nodeFromJSON(JSON.parse(copy.document));
  }
  for (const step of steps_of(saves_between(sql, page, from, wanted.last_step))) {
    const result = step.apply(doc);
    if (!result.doc) throw new Error(`A saved step does not fit page ${page}: ${result.failed}`);
    doc = result.doc;
  }
  const found = { page, place: wanted.id, last_step: wanted.last_step, doc };
  if (wanted.id === newest.id) hold(found);
  return found;
}

function hold(page: PageAt): void {
  in_memory.delete(page.page);
  in_memory.set(page.page, page);
  if (in_memory.size > PAGE_WORDS.pages_in_memory) in_memory.delete(in_memory.keys().next().value!);
}

/** `doc` is the page after the steps. */
export function add_save(
  tx: TransactionSql,
  before: PageAt,
  { client, steps, doc }: { client: string; steps: readonly Step[]; doc: Node },
  { act_id, change_number, by, saved_at }: SavedBy,
): PageAt {
  const { page } = before;
  const after = { page, place: new_id(), last_step: before.last_step + steps.length, doc };
  tx.run(
    `INSERT INTO page_word_saves(id,page_id,last_step,client,steps,act_id,change_number,made_by,saved_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
    [
      after.place,
      page,
      after.last_step,
      client,
      JSON.stringify(steps),
      act_id,
      change_number,
      JSON.stringify(by),
      saved_at,
    ],
  );
  const copies_until = (step: number) => Math.floor(step / PAGE_WORDS.steps_between_copies);
  if (copies_until(after.last_step) > copies_until(before.last_step))
    tx.run('INSERT INTO page_word_copies(page_id,last_step,document) VALUES(?,?,?)', [
      page,
      after.last_step,
      JSON.stringify(doc),
    ]);
  hold(after);
  return after;
}
