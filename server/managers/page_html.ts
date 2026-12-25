/**
 * The HTML that a page shows. Panels keeps its own copy, as for a proposal, so the page stays as it
 * was saved when the file changes or goes.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
function kept_copy(manager_id: string, address: string): string | null {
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
  if (files !== undefined && !is_record(files))
    throw new PlannerError('validation', 'files must give an upload ID for each path');
  const sent = files ?? {};
  const named = new Set<string>();
  const taken = new Set<string>();
  const keep = (block: (HtmlBlock | ButtonsBlock) & { file: string }): Block => {
    const upload_id = Object.hasOwn(sent, block.file) ? sent[block.file] : undefined;
    if (upload_id === undefined) {
      const stored = kept_copy(manager_id, block.file);
      if (stored === null || !read_page_html(tx, manager_id, stored))
        throw new PlannerError(
          'validation',
          `${block.file}: the home does not have this HTML. Name the file again as artifacts/NAME.html or with its /files/... link, and save with panels page edit.`,
        );
      named.add(stored);
      return block;
    }
    if (typeof upload_id !== 'string')
      throw new PlannerError('validation', `${block.file}: there is no such file`);
    if (!/\.html?$/i.test(block.file))
      throw new PlannerError('validation', `${block.file}: an .html file is needed here`);
    const html = readFileSync(ready_upload(tx, uploads(), block.file, upload_id).path, 'utf8');
    const sha256 = createHash('sha256').update(html).digest('hex');
    tx.run('INSERT INTO manager_page_html VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [
      manager_id,
      sha256,
      Buffer.byteLength(html),
      html,
    ]);
    named.add(sha256);
    taken.add(upload_id);
    return {
      ...block,
      file: `${manager_files_prefix(manager_id)}${FILED_FOLDER}/${sha256}/${filed_name(block.file)}`,
    };
  };
  const kept =
    page &&
    change_blocks(page, (block) =>
      'file' in block && block.file !== undefined ? keep(block as HtmlBlock) : block,
    );
  for (const upload_id of taken) uploads().release(tx, upload_id);
  for (const { sha256 } of tx.all<{ sha256: string }>(
    'SELECT sha256 FROM manager_page_html WHERE manager_id=?',
    [manager_id],
  ))
    if (!named.has(sha256))
      tx.run('DELETE FROM manager_page_html WHERE manager_id=? AND sha256=?', [manager_id, sha256]);
  return kept;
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
