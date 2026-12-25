/**
 * The final page of Review as HTML of The Boss. Its copy stands beside the HTML of the page of The
 * Boss, so `/files/chief/filed/...` serves both.
 */
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import { REVIEW_PAGE_NAMES, type ReviewFinalPage } from '../shared/reviewFinalPage.ts';
import { check_page_actions } from '../action_buttons/check.ts';
import { page_actions } from '../action_buttons/logic/page_actions.ts';
import type { ManagerPageDocument } from './contracts.ts';
import { change_blocks, prepare_plain_document } from './logic/documents.ts';
import { forget_html, keep_html_file, kept_copy } from './page_html.ts';
import { read_page } from './pages.ts';
import { CHIEF_ID, ORDINARY_MANAGERS } from './supervisors.ts';

export function read_review_final_page(sql: ReadSql): { page: ReviewFinalPage | null } {
  const row = sql.get<{ page: string }>('SELECT page FROM review_final_page');
  return { page: row ? (JSON.parse(row.page) as ReviewFinalPage) : null };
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
  const saved = page === null ? null : review_final_page(tx, uploads, page, files, now);
  if (saved)
    tx.run(
      'INSERT INTO review_final_page VALUES(1,?) ON CONFLICT DO UPDATE SET page=excluded.page',
      [JSON.stringify(saved)],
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
  now: number,
): ReviewFinalPage {
  if (!is_record(page) || typeof page.file !== 'string')
    throw new PlannerError('validation', 'page.file must name an .html file');
  const unknown = Object.keys(page).filter(
    (key) => !['file', 'message_to', 'actions'].includes(key),
  );
  if (unknown.length)
    throw new PlannerError('validation', `page does not take ${unknown.join(', ')}`);
  const message_to = receivers(tx, page.message_to ?? [CHIEF_ID]);
  const actions = checked_actions(tx, page.actions ?? [], now);
  const { file, upload_id } = keep_html_file(tx, uploads, CHIEF_ID, page.file, files);
  if (upload_id) uploads().release(tx, upload_id);
  return { file, message_to, actions };
}

function checked_actions(
  tx: TransactionSql,
  value: unknown,
  now: number,
): ReviewFinalPage['actions'] {
  if (!Array.isArray(value))
    throw new PlannerError('validation', 'page.actions must be a list of actions');
  if (!value.length) return [];
  const own = value.map((one) => (is_record(one) ? without_receiver(one) : one));
  const chief = { kind: 'chief', id: CHIEF_ID } as const;
  const page = actions_page(own);
  check_page_actions(tx, chief, null, page, now);
  return page_actions(page).map((action, at) => {
    const { name } = action;
    if (Object.hasOwn(REVIEW_PAGE_NAMES, name))
      throw new PlannerError(
        'validation',
        `button ${name}: Review uses this name itself. Choose another name.`,
      );
    const { to } = value[at] as { to?: unknown };
    if (to === undefined) return action;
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
