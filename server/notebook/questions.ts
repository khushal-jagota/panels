/** The reads of a window by name. A reader thread answers them, and the revision check asks them too. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import type { ResourceProvider } from '../resource_versions/contracts.ts';
import type { NotebookReads } from '../shared/notebook.ts';
import * as form from './logic/forms.ts';
import { read_overview, read_pages, read_tree } from './reads.ts';

type Read = keyof NotebookReads;
/** One question from a window, as it came. */
export interface AskedNotebook {
  readonly read: string;
  readonly question: unknown;
}
export const NOTEBOOK_READS: {
  readonly [Name in Read]?: (sql: ReadSql, question: unknown) => unknown;
} = {
  overview: read_overview,
  tree: (sql, question) => read_tree(sql, form.tree_question(question)),
  pages: (sql, question) => read_pages(sql, form.pages_question(question)),
};
export function read_notebook(sql: ReadSql, { read, question }: AskedNotebook): unknown {
  const answer = Object.hasOwn(NOTEBOOK_READS, read) ? NOTEBOOK_READS[read as Read] : undefined;
  if (!answer) throw new PlannerError('not_found', 'the notebook has no such read', { read });
  return answer(sql, question);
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
export const notebook_resources: ResourceProvider = {
  capture(sql, _request, key) {
    const [, read, query] = /^\/api\/notebook\/(\w+)(?:\?(.*))?$/.exec(key) ?? [];
    if (read === undefined) return null;
    const question = read_question(new URLSearchParams(query).get('question'));
    return content_snapshot(read_notebook(sql, { read, question }));
  },
};
