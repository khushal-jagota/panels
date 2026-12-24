/**
 * The files behind proposals in parts. An agent sends them first, on the route that files in
 * messages use. Panels then keeps its own copies under `files/proposal-files/`, outside the Ticket
 * folder, so an approved card stays as it was when that folder is cleared.
 */
import { linkSync, mkdirSync, readFileSync } from 'node:fs';
import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { AttachmentUploadError } from '../conversation/attachment_uploads/contracts.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import { server_files_folder } from '../files/logic/paths.ts';
import type { SentFile, SentFiles } from './contracts.ts';

const root = (db_path: string) => join(server_files_folder(dirname(db_path)), 'proposal-files');

export const proposal_file_folder = (db_path: string, ticket_id: string, stored_file_id: string) =>
  join(root(db_path), ticket_id, stored_file_id);

/** The files that came with one proposal, by the path that its text gives. */
export function sent_files(
  tx: TransactionSql,
  upload_service: () => AttachmentUploadService,
  ticket_id: string,
  raw: unknown,
): SentFiles | null {
  if (raw === undefined) return null;
  if (!is_record(raw) || Object.values(raw).some((id) => typeof id !== 'string'))
    throw new PlannerError('validation', 'files must give an upload ID for each path');
  const uploads = upload_service();
  const files = new Map<string, SentFile>();
  for (const [path, upload_id] of Object.entries(raw)) {
    let upload;
    try {
      upload = uploads.ready_file(tx, upload_id as string);
    } catch (error) {
      if (error instanceof AttachmentUploadError)
        throw new PlannerError('validation', `${path}: ${error.message}`);
      throw error;
    }
    files.set(path, {
      media_type: upload.media_type,
      byte_count: upload.byte_count,
      text: () => readFileSync(upload.path, 'utf8'),
      keep(stored_file_id, name) {
        const folder = proposal_file_folder(uploads.db_path, ticket_id, stored_file_id);
        mkdirSync(folder, { recursive: true });
        // A second name for the same bytes. The upload leaves at the next cleanup.
        linkSync(upload.path, join(folder, name));
      },
    });
  }
  // Filed files must not use the space for unsent attachments. A refused filing undoes this.
  for (const upload_id of new Set(Object.values(raw) as string[])) uploads.release(tx, upload_id);
  return files;
}

/** The copy behind a link to a filed file, or the HTML of a filed part. */
export function read_filed_file(
  sql: ReadSql,
  db_path: string,
  ticket_id: string,
  stored_id: string,
): { readonly file: string } | { readonly html: string } | null {
  const file = sql.get<{ path: string }>(
    'SELECT path FROM ticket_filed_files WHERE ticket_id=? AND stored_file_id=?',
    [ticket_id, stored_id],
  );
  if (file) return { file: join(root(db_path), ticket_id, stored_id, basename(file.path)) };
  return (
    sql.get<{ html: string }>(
      'SELECT html FROM ticket_filed_html WHERE ticket_id=? AND sha256=? LIMIT 1',
      [ticket_id, stored_id],
    ) ?? null
  );
}

/** Some bytes of the HTML that `read_filed_file` finds. SQLite cuts them, so no part reads it all. */
export function read_filed_html_part(
  sql: ReadSql,
  ticket_id: string,
  sha256: string,
  from: number,
  length: number,
): HtmlPart | null {
  return (
    sql.get<HtmlPart>(
      `SELECT byte_count AS size, substr(CAST(html AS BLOB),?,?) AS bytes
       FROM ticket_filed_html WHERE ticket_id=? AND sha256=? LIMIT 1`,
      [from + 1, length, ticket_id, sha256],
    ) ?? null
  );
}
export interface HtmlPart {
  readonly size: number;
  readonly bytes: Uint8Array;
}

export function stored_proposal_files(sql: ReadSql): ReadonlySet<string> {
  return new Set(
    sql
      .all<{ stored_file_id: string }>('SELECT stored_file_id FROM ticket_filed_files')
      .map((row) => row.stored_file_id),
  );
}
const ORPHAN_AGE_MS = 60 * 60 * 1000;
/**
 * Remove copies that no filed text names: a part that changed, a Ticket that somebody deleted, or
 * a filing that did not commit. A new copy has an hour, because its row commits after the bytes.
 */
export async function remove_unnamed_proposal_files(
  read_named: () => ReadonlySet<string>,
  db_path: string,
): Promise<void> {
  const folder = root(db_path);
  const children = async (path: string) => {
    try {
      return await readdir(path);
    } catch (error) {
      // Gone in the meantime, or a stray file such as `.DS_Store`.
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)) return [];
      throw error;
    }
  };
  const tickets = await children(folder);
  if (!tickets.length) return;
  const named = read_named();
  for (const ticket_id of tickets) {
    const stored = await children(join(folder, ticket_id));
    let left = stored.length;
    for (const stored_file_id of stored) {
      const path = join(folder, ticket_id, stored_file_id);
      if (named.has(stored_file_id)) continue;
      if ((await stat(path)).mtimeMs > Date.now() - ORPHAN_AGE_MS) continue;
      await rm(path, { recursive: true, force: true });
      left -= 1;
    }
    // A copy that arrived in the meantime keeps the folder.
    if (left === 0) await rmdir(join(folder, ticket_id)).catch(() => {});
  }
}
