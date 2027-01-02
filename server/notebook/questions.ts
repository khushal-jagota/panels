/** The reads of a window by name. A reader thread answers them, and the revision check asks them too. */
import { request_identity } from '../core/authority/identity.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import type { ResourceProvider } from '../resource_versions/contracts.ts';
import type { NotebookReads } from '../shared/notebook.ts';
import type { Viewer } from '../things/index.ts';
import type { NotebookParts } from './contracts.ts';
import { changes_made } from './data/lists.ts';
import { asking, type Asking } from './handed_in.ts';
import { columns_shown, fields_for, read_list } from './lists.ts';
import * as form from './logic/forms.ts';
import { plan_bring_in } from './bring_in.ts';
import { read_overview, read_pages, read_tree } from './reads.ts';
import { fields_asked, read_rows, read_table } from './rows.ts';

/** One question from a window, as it came. */
export interface AskedNotebook {
  readonly read: string;
  readonly question: unknown;
  readonly viewer: Viewer;
}
type Answers<Names extends string> = {
  readonly [Name in Names]: (asking: Asking, question: unknown) => unknown;
};
/** The reads that take longer in a long list, so no short one waits for them. */
const LONG: Answers<'rows' | 'table'> = {
  rows: (asked, question) => read_rows(asked, form.rows_question(question)),
  table: (asked, question) => read_table(asked, form.rows_question(question)),
};
export const NOTEBOOK_READS: Answers<keyof NotebookReads> = {
  overview: read_overview,
  tree: ({ reading: { sql } }, question) => read_tree(sql, form.tree_question(question)),
  pages: (asked, question) => read_pages(asked.reading.sql, form.pages_question(question), asked),
  list: ({ reading: { sql }, parts }, question) =>
    read_list(sql, form.list_question(question), parts),
  ...LONG,
};
export const is_long = (read: string): boolean => Object.hasOwn(LONG, read);
/** Not for a window: the first half of an import, which reads the names of all pages. */
const PLAN: Answers<'plan_bring_in'> = {
  plan_bring_in: ({ reading: { sql }, parts }, question) =>
    plan_bring_in(sql, form.table_to_bring_in(question), parts),
};
export function read_notebook(
  sql: ReadSql,
  { read, question, viewer }: AskedNotebook,
  parts: NotebookParts,
): unknown {
  const answers: Readonly<Record<string, Answers<string>[string]>> = { ...NOTEBOOK_READS, ...PLAN };
  const answer = Object.hasOwn(answers, read) ? answers[read] : undefined;
  if (!answer) throw new PlannerError('not_found', 'the notebook has no such read', { read });
  return answer(asking(sql, viewer, parts), question);
}
export function read_question(text: unknown): unknown {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new PlannerError('validation', 'the question is no JSON');
  }
}

/** An open window hears here that its answer changed, also after two pages became one. */
export const notebook_resources = (parts: NotebookParts): ResourceProvider => ({
  capture(sql, request, key) {
    const [, read, query] = /^\/api\/notebook\/(\w+)(?:\?(.*))?$/.exec(key) ?? [];
    if (read === undefined) return null;
    const question = read_question(new URLSearchParams(query).get('question'));
    const body = () =>
      read_notebook(sql, { read, question, viewer: request_identity(request, sql).who }, parts);
    // Each change of the notebook can change the rows of a list, and to read them takes longer.
    if (is_long(read)) return { revision: revision_of_rows(sql, question, parts), read: body };
    return content_snapshot(body());
  },
});
/** It also moves with the values of other parts, if this question reads some. */
function revision_of_rows(sql: ReadSql, question: unknown, parts: NotebookParts): string {
  const asked = form.rows_question(question);
  const fields = new Map(fields_for(sql, asked.of, parts).map((field) => [field.id, field]));
  const ids = [
    ...(asked.of
      ? columns_shown(
          sql,
          [asked.of],
          [...fields.values()],
        )(asked.of.id).map(({ field_id }) => field_id)
      : []),
    ...fields_asked(asked),
  ];
  const given = parts.given_fields.filter(({ id }) => ids.includes(id));
  const follows = ids.some((id) => fields.get(id)?.type.is === 'linked_date');
  const from = [...given, ...(follows ? Object.values(parts.linked_dates) : [])];
  return [changes_made(sql), ...from.map((part) => part.revision(sql))].join(' ');
}
