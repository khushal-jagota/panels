/**
 * The final page of Review as HTML of The Boss. Its copy stands beside the HTML of the page of The
 * Boss, so `/files/chief/filed/...` serves both.
 */
import { isDeepStrictEqual } from 'node:util';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { parse_numeric_json } from '../core/http/numeric_json.ts';
import { is_record } from '../core/records.ts';
import type { ChartBlock } from '../shared/pages.ts';
import { REVIEW_PAGE_NAMES, type ReviewFinalPage } from '../shared/reviewFinalPage.ts';
import { check_page_actions } from '../action_buttons/check.ts';
import { page_actions } from '../action_buttons/logic/page_actions.ts';
import type { ManagerPageDocument } from './contracts.ts';
import { manager_document_dependencies, type PageReadingsPart } from './document_dependencies.ts';
import { change_blocks, prepare_plain_document } from './logic/documents.ts';
import { forget_html, keep_html_file, kept_copy } from './page_html.ts';
import { document_readings_snapshot, page_json, read_page } from './pages.ts';
import { CHIEF_ID, ORDINARY_MANAGERS } from './supervisors.ts';

export function read_review_final_page(sql: ReadSql): { page: ReviewFinalPage | null } {
  const row = sql.get<{ page: string }>('SELECT page FROM review_final_page');
  return { page: row ? (parse_numeric_json(row.page) as ReviewFinalPage) : null };
}

export function write_review_final_page(
  tx: TransactionSql,
  uploads: () => AttachmentUploadService,
  body: Record<string, unknown>,
  now: number,
): { page: ReviewFinalPage | null } {
  const { page, files, ...rest } = body;
  if (Object.keys(rest).length || page === undefined)
    throw new PlannerError('validation', 'provide exactly the page field');
  const before = read_review_final_page(tx).page;
  const saved = page === null ? null : review_final_page(tx, uploads, page, files, before, now);
  if (saved)
    tx.run(
      'INSERT INTO review_final_page VALUES(1,?) ON CONFLICT DO UPDATE SET page=excluded.page',
      [page_json(saved)],
    );
  else tx.run('DELETE FROM review_final_page');
  forget_html(tx, CHIEF_ID, page_copies(tx));
  return read_review_final_page(tx);
}

function review_final_page(
  tx: TransactionSql,
  uploads: () => AttachmentUploadService,
  page: unknown,
  files: unknown,
  before: ReviewFinalPage | null,
  now: number,
): ReviewFinalPage {
  if (!is_record(page) || typeof page.file !== 'string')
    throw new PlannerError('validation', 'page.file must name an .html file');
  const unknown = Object.keys(page).filter(
    (key) => !['file', 'message_to', 'actions', 'charts'].includes(key),
  );
  if (unknown.length)
    throw new PlannerError('validation', `page does not take ${unknown.join(', ')}`);
  const message_to = receivers(tx, page.message_to ?? [CHIEF_ID]);
  const actions = checked_actions(tx, page.actions ?? [], before?.actions ?? [], now);
  const charts = checked_charts(tx, page.charts ?? []);
  const { file, upload_id } = keep_html_file(tx, uploads, CHIEF_ID, page.file, files);
  if (upload_id) uploads().release(tx, upload_id);
  return { file, message_to, actions, charts };
}

const READINGS_ID = 'review-final-page';
const charts_subject = (charts: readonly unknown[]) => ({
  id: READINGS_ID,
  revision: 0,
  page: {
    kind: 'headroom.page',
    version: 1,
    title: 'page',
    summary: '',
    blocks: charts,
  } as unknown as ManagerPageDocument,
});

/** The numbers of the saved charts, from the reader of a Manager page. */
export function review_page_readings_snapshot(
  sql: ReadSql,
  now: Date,
  calendar_iso: string | undefined,
  owner: object,
  part: PageReadingsPart,
): { revision: string; read(): Record<string, unknown> } {
  const charts = read_review_final_page(sql).page?.charts ?? [];
  return document_readings_snapshot(
    sql,
    charts_subject(charts),
    page_json(charts),
    now,
    calendar_iso,
    owner,
    part,
  );
}

/** The same for charts that are not saved, with the charts as a save keeps them. */
export function unsaved_chart_readings(
  sql: ReadSql,
  body: Record<string, unknown>,
  now: Date,
  calendar_iso: string | undefined,
): { charts: readonly ChartBlock[]; readings: Record<string, unknown> } {
  const { charts: written, part, chart_ranges } = body;
  const charts = checked_charts(sql, written);
  const readings = manager_document_dependencies().document_readings(
    sql,
    charts_subject(charts),
    now,
    calendar_iso,
    { part: part as string | undefined, chart_ranges: chart_ranges as string | undefined },
  );
  return { charts, readings };
}

function checked_charts(sql: ReadSql, value: unknown): readonly ChartBlock[] {
  if (!Array.isArray(value))
    throw new PlannerError('validation', 'page.charts must be a list of charts');
  if (!value.length) return [];
  for (const chart of value) {
    if (!is_record(chart) || chart.type !== 'chart' || typeof chart.id !== 'string')
      throw new PlannerError(
        'validation',
        'page.charts: each entry needs "type": "chart" and the id that its place in the HTML names',
      );
    if ('manual' in chart)
      throw new PlannerError(
        'validation',
        `chart ${chart.id}: a chart that takes input cannot stand on this page, because the HTML can move it under the pointer. Leave out manual, or put the chart on a Manager page.`,
      );
  }
  const dependencies = manager_document_dependencies();
  try {
    const page = dependencies.prepare_rich_document(charts_subject(value).page);
    dependencies.validate_page_bindings(sql, page);
    return page.blocks as unknown as readonly ChartBlock[];
  } catch (error) {
    if (error instanceof TypeError) throw new PlannerError('validation', error.message);
    throw error;
  }
}

function checked_actions(
  tx: TransactionSql,
  value: unknown,
  before: ReviewFinalPage['actions'],
  now: number,
): ReviewFinalPage['actions'] {
  if (!Array.isArray(value))
    throw new PlannerError('validation', 'page.actions must be a list of actions');
  if (!value.length) return [];
  const own = value.map((one) => (is_record(one) ? without_receiver(one) : one));
  const old = value.map((one) => before.some((saved) => isDeepStrictEqual(saved, one)));
  const kept = own.filter((_, at) => old[at]);
  const chief = { kind: 'chief', id: CHIEF_ID } as const;
  const page = actions_page(own);
  check_page_actions(tx, chief, kept.length ? actions_page(kept) : null, page, now);
  return page_actions(page).map((action, at) => {
    const { name } = action;
    if (Object.hasOwn(REVIEW_PAGE_NAMES, name))
      throw new PlannerError(
        'validation',
        `button ${name}: Review uses this name itself. Choose another name.`,
      );
    const { to } = value[at] as { to?: unknown };
    if (to === undefined) return action;
    if (old[at]) return { ...action, to: to as string };
    const id = active_manager(tx, to, `button ${name}: to`);
    check_page_actions(tx, { kind: 'manager', id }, null, actions_page([action]), now);
    return { ...action, to: id };
  });
}

const without_receiver = ({ to: _to, ...action }: Record<string, unknown>) => action;

/** The actions as one block of buttons, so that they follow the rules of a page. */
function actions_page(actions: readonly unknown[]): ManagerPageDocument {
  try {
    return prepare_plain_document(
      {
        kind: 'headroom.page',
        version: 1,
        title: 'page',
        summary: '',
        blocks: [{ type: 'buttons', id: 'actions', actions }],
      },
      () => 'actions',
    );
  } catch (error) {
    if (error instanceof TypeError) throw new PlannerError('validation', error.message);
    throw error;
  }
}

function active_manager(sql: ReadSql, id: unknown, field: string): string {
  if (
    typeof id !== 'string' ||
    !sql.get(`SELECT 1 FROM ${ORDINARY_MANAGERS} WHERE id=? AND archived_at IS NULL`, [id])
  )
    throw new PlannerError('validation', `${field}: there is no active Manager ${String(id)}`);
  return id;
}

function receivers(sql: ReadSql, value: unknown): ReviewFinalPage['message_to'] {
  if (value === 'all') return value;
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length)
    throw new PlannerError(
      'validation',
      'page.message_to must be "all" or a list of different IDs: "chief" or the ID of a Manager',
    );
  return value.map((id) =>
    id === CHIEF_ID ? CHIEF_ID : active_manager(sql, id, 'page.message_to'),
  );
}

/** The copies that the page of The Boss shows. */
function page_copies(sql: ReadSql): Set<string> {
  const named = new Set<string>();
  const { page } = read_page(sql, CHIEF_ID);
  if (page)
    change_blocks(page, (block) => {
      const copy = block.type === 'html' && kept_copy(CHIEF_ID, block.file);
      if (copy) named.add(copy);
      return block;
    });
  return named;
}
