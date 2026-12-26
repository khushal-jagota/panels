/**
 * The HTML that a page shows. Panels keeps its own copy, as for a proposal, so the page stays as it
 * was saved when the file changes or goes.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writer_of, type PageWriter } from '../agent_access/pages.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import type { Block, ButtonsBlock, HtmlBlock } from '../shared/pages.ts';
import {
  filed_name,
  filed_reference,
  FILED_FOLDER,
} from '../tickets/logic/proposal_parts/addresses.ts';
import { ready_upload, type HtmlPart } from '../tickets/proposal_files.ts';
import type { ManagerPageDocument } from './contracts.ts';
import { CHIEF_ID } from './supervisors.ts';
import { change_blocks } from './logic/documents.ts';

export const manager_files_prefix = (manager_id: string) =>
  manager_id === CHIEF_ID ? '/files/chief/' : `/files/managers/${manager_id}/`;

/** The stored ID in the address of a copy that this Manager's page can show. */
export function kept_copy(manager_id: string, address: string): string | null {
  const prefix = manager_files_prefix(manager_id);
  return address.startsWith(prefix) ? filed_reference(address.slice(prefix.length)) : null;
}

/** Keep the HTML that came with a page, and give each block the address of its copy. */
export function keep_page_html(
  tx: TransactionSql,
  uploads: () => AttachmentUploadService,
  manager_id: string,
  page: ManagerPageDocument | null,
  files: unknown,
): ManagerPageDocument | null {
  const named = new Set<string>();
  const taken = new Set<string>();
  const keep = (block: (HtmlBlock | ButtonsBlock) & { file: string }): Block => {
    const { sha256, file, upload_id } = keep_html_file(tx, uploads, manager_id, block.file, files);
    named.add(sha256);
    if (upload_id) taken.add(upload_id);
    return { ...block, file };
  };
  const kept =
    page &&
    change_blocks(page, (block) =>
      'file' in block && block.file !== undefined ? keep(block as HtmlBlock) : block,
    );
  for (const upload_id of taken) uploads().release(tx, upload_id);
  forget_html(tx, manager_id, named);
  return kept;
}

/** Keep one HTML file. A file that the home already has gives its own address back. */
export function keep_html_file(
  tx: TransactionSql,
  uploads: () => AttachmentUploadService,
  manager_id: string,
  file: string,
  files: unknown,
): { sha256: string; file: string; upload_id?: string } {
  if (files !== undefined && !is_record(files))
    throw new PlannerError('validation', 'files must give an upload ID for each path');
  const upload_id = files && Object.hasOwn(files, file) ? files[file] : undefined;
  if (upload_id === undefined) {
    const sha256 = kept_copy(manager_id, file);
    if (sha256 === null || !read_page_html(tx, manager_id, sha256))
      throw new PlannerError(
        'validation',
        `${file}: the home does not have this HTML. Name the file again as artifacts/NAME.html or with its /files/... link, and save the page again.`,
      );
    return { sha256, file };
  }
  if (typeof upload_id !== 'string')
    throw new PlannerError('validation', `${file}: there is no such file`);
  if (!/\.html?$/i.test(file))
    throw new PlannerError('validation', `${file}: an .html file is needed here`);
  const html = readFileSync(ready_upload(tx, uploads(), file, upload_id).path, 'utf8');
  const sha256 = createHash('sha256').update(html).digest('hex');
  const writer = writer_of(file);
  const writers = page_html_writers(tx, manager_id, sha256);
  const is_own = writer?.kind === 'chief' ? manager_id === CHIEF_ID : writer?.id === manager_id;
  if (writer && !is_own && !writers.some(({ id }) => id === writer.id)) writers.push(writer);
  tx.run(
    `INSERT INTO manager_page_html(manager_id,sha256,byte_count,html,writers) VALUES(?,?,?,?,?)
     ON CONFLICT DO UPDATE SET writers=excluded.writers`,
    [manager_id, sha256, Buffer.byteLength(html), html, JSON.stringify(writers)],
  );
  return {
    sha256,
    file: `${manager_files_prefix(manager_id)}${FILED_FOLDER}/${sha256}/${filed_name(file)}`,
    upload_id,
  };
}

/** Forget the copies that neither the page nor the final page of Review shows. */
export function forget_html(
  tx: TransactionSql,
  manager_id: string,
  named: ReadonlySet<string>,
): void {
  const final_page = tx.get<{ page: string }>('SELECT page FROM review_final_page')?.page;
  for (const { sha256 } of tx.all<{ sha256: string }>(
    'SELECT sha256 FROM manager_page_html WHERE manager_id=?',
    [manager_id],
  ))
    if (!named.has(sha256) && !(manager_id === CHIEF_ID && final_page?.includes(sha256)))
      tx.run('DELETE FROM manager_page_html WHERE manager_id=? AND sha256=?', [manager_id, sha256]);
}

const read_page_html = (sql: ReadSql, manager_id: string, sha256: string) =>
  sql.get('SELECT 1 FROM manager_page_html WHERE manager_id=? AND sha256=?', [manager_id, sha256]);

/** All of the HTML at a path below the files of a Manager, or null for any other file. */
export function page_html(sql: ReadSql, manager_id: string, path: string): string | null {
  const sha256 = filed_reference(path);
  return (
    (sha256 &&
      sql.get<{ html: string }>(
        'SELECT html FROM manager_page_html WHERE manager_id=? AND sha256=?',
        [manager_id, sha256],
      )?.html) ??
    null
  );
}

/** The other agents whose file this copy shows. A copy from before this was kept names nobody. */
export const page_html_writers = (
  sql: ReadSql,
  manager_id: string,
  sha256: string | null,
): PageWriter[] =>
  JSON.parse(
    sql.get<{ writers: string | null }>(
      'SELECT writers FROM manager_page_html WHERE manager_id=? AND sha256=?',
      [manager_id, sha256],
    )?.writers ?? '[]',
  ) as PageWriter[];

/** Some bytes of the same HTML. SQLite cuts them, so no part reads it all. */
export function page_html_part(
  sql: ReadSql,
  manager_id: string,
  path: string,
  from: number,
  length: number,
): (HtmlPart & { readonly sha256: string }) | null {
  const sha256 = filed_reference(path);
  if (sha256 === null) return null;
  return (
    sql.get<HtmlPart & { sha256: string }>(
      `SELECT sha256, byte_count AS size, substr(CAST(html AS BLOB),?,?) AS bytes
       FROM manager_page_html WHERE manager_id=? AND sha256=?`,
      [from + 1, length, manager_id, sha256],
    ) ?? null
  );
}
