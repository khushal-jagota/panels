/** The reads of a window by name. A reader thread answers them, and the revision check asks them too. */
import { request_identity } from '../core/authority/identity.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import type { ResourceProvider } from '../resource_versions/contracts.ts';
import type { NotebookReads } from '../shared/notebook.ts';
import type { Viewer } from '../things/index.ts';
import { changes_made } from './data/lists.ts';
import { read_list } from './lists.ts';
import * as form from './logic/forms.ts';
import type { Kinds } from './names.ts';
import { plan_bring_in } from './bring_in.ts';
import { read_overview, read_pages, read_tree } from './reads.ts';
import { read_rows, read_table } from './rows.ts';

/** One question from a window, as it came. */
export interface AskedNotebook {
  readonly read: string;
  readonly question: unknown;
  readonly viewer: Viewer;
}
interface Asking {
  readonly sql: ReadSql;
  readonly viewer: Viewer;
  readonly kinds: Kinds;
}
type Answers<Names extends string> = {
  readonly [Name in Names]: (asking: Asking, question: unknown) => unknown;
};
/** The reads that take longer in a long list, so no short one waits for them. */
const LONG: Answers<'rows' | 'table'> = {
  rows: ({ sql, viewer, kinds }, question) =>
    read_rows(sql, viewer, form.rows_question(question), kinds),
  table: ({ sql, viewer, kinds }, question) =>
    read_table(sql, viewer, form.rows_question(question), kinds),
};
export const NOTEBOOK_READS: Answers<keyof NotebookReads> = {
  overview: ({ sql }) => read_overview(sql),
  tree: ({ sql }, question) => read_tree(sql, form.tree_question(question)),
  pages: ({ sql }, question) => read_pages(sql, form.pages_question(question)),
  list: ({ sql }, question) => read_list(sql, form.list_question(question)),
  ...LONG,
};
export const is_long = (read: string): boolean => Object.hasOwn(LONG, read);
/** Not for a window: the first half of an import, which reads the names of all pages. */
const PLAN: Answers<'plan_bring_in'> = {
  plan_bring_in: ({ sql }, question) => plan_bring_in(sql, form.table_to_bring_in(question)),
};
export function read_notebook(
  sql: ReadSql,
  { read, question, viewer }: AskedNotebook,
  kinds: Kinds,
): unknown {
  const answers: Readonly<Record<string, Answers<string>[string]>> = { ...NOTEBOOK_READS, ...PLAN };
  const answer = Object.hasOwn(answers, read) ? answers[read] : undefined;
  if (!answer) throw new PlannerError('not_found', 'the notebook has no such read', { read });
  return answer({ sql, viewer, kinds }, question);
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
export const notebook_resources = (kinds: Kinds): ResourceProvider => ({
  capture(sql, request, key) {
    const [, read, query] = /^\/api\/notebook\/(\w+)(?:\?(.*))?$/.exec(key) ?? [];
    if (read === undefined) return null;
    const question = read_question(new URLSearchParams(query).get('question'));
    const body = () =>
      read_notebook(sql, { read, question, viewer: request_identity(request, sql).who }, kinds);
    // Each change of the notebook can change the rows of a list, and to read them takes longer.
    return is_long(read) ? { revision: changes_made(sql), read: body } : content_snapshot(body());
  },
});
