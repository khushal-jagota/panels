/** The HTML, pictures and films that a free text proposal shows. Panels keeps its own copy of each. */
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { SentFiles } from '../contracts.ts';
import {
  filed_address,
  filed_reference,
  local_reference,
  open_text_links,
} from '../logic/proposal_parts/addresses.ts';
import {
  image_line,
  is_shown_file,
  LONG_TEXT,
  map_shown_content,
  page_name,
} from '../logic/proposal_parts/shown_content.ts';
import { read_filed_texts, sha256 } from './filed_texts.ts';

const PAGE = 'page.html';
/** Markdown ends an address at a bracket. */
const in_markdown = (address: string) => address.replaceAll('(', '%28').replaceAll(')', '%29');

/** Keep what the text shows. Returns the text with the address of each copy. */
export function keep_shown_content(
  tx: TransactionSql,
  o: { ticket_id: string; field: string | null; body: string; files: SentFiles | null },
): string {
  const body = o.files?.get(LONG_TEXT)?.text() ?? o.body;
  if (o.field === null) return body;
  const last = read_filed_texts(tx, o.ticket_id).get(o.field);
  const html = new Map<string, string>();
  const files = new Map<string, string>();
  const named = new Set<string>();
  const text = map_shown_content(body, {
    html(page) {
      const id = sha256(page);
      html.set(id, page);
      named.add(id);
      return image_line(page_name(page), filed_address(o.ticket_id, id, PAGE));
    },
    file(reference, name, line) {
      const local = local_reference(o.ticket_id, reference);
      const stored = filed_reference(local);
      if (stored) named.add(stored);
      if (!stored && o.files?.has(local) && is_shown_file(local)) {
        const id = files.get(local) ?? 'f_' + randomUUID().replaceAll('-', '');
        files.set(local, id);
        return image_line(name, in_markdown(filed_address(o.ticket_id, id, local)));
      }
      // An older command does not send the file.
      return open_text_links(o.ticket_id, line);
    },
  });
  const key = [o.ticket_id, o.field];
  if (!last && !html.size && !files.size) return text;
  // Not a REPLACE: that would remove the copies that the text names again.
  tx.run(
    `INSERT INTO ticket_filed_texts(ticket_id,field,filed_text,plain_sha256,edited_at) VALUES(?,?,?,?,NULL)
     ON CONFLICT DO UPDATE SET filed_text=excluded.filed_text,plain_sha256=excluded.plain_sha256,edited_at=NULL`,
    [...key, text, sha256(text)],
  );
  for (const [table, copies] of [
    ['ticket_filed_html', last?.html.map((h) => [h.path, h.sha256] as const)],
    ['ticket_filed_files', last?.files.map((f) => [f.path, f.stored_file_id] as const)],
  ] as const)
    for (const [path, id] of copies ?? [])
      if (!named.has(id) || html.has(id))
        tx.run(`DELETE FROM ${table} WHERE ticket_id=? AND field=? AND path=?`, [...key, path]);
  // Two filings can show different files of one name, so the ID is a part of the path.
  for (const [id, page] of html)
    tx.run('INSERT INTO ticket_filed_html VALUES(?,?,?,?,?,?)', [
      ...key,
      `${id}/${PAGE}`,
      id,
      Buffer.byteLength(page),
      page,
    ]);
  for (const [local, id] of files) {
    const sent = o.files!.get(local)!;
    sent.keep(id, basename(local));
    tx.run('INSERT INTO ticket_filed_files VALUES(?,?,?,?,?,?)', [
      ...key,
      `${id}/${basename(local)}`,
      id,
      sent.media_type,
      sent.byte_count,
    ]);
  }
  return text;
}

export interface ShownPage {
  readonly address: string;
  readonly name: string;
  readonly byte_count: number;
}
/** The live pages of a free text, in its order. */
export function shown_pages(sql: ReadSql, ticket_id: string, field: string, text: string) {
  const pages: ShownPage[] = [];
  if (!text.includes(`/files/tickets/${ticket_id}/filed/`)) return pages;
  let sizes: Map<string, number> | null = null;
  map_shown_content(text, {
    html: (page) => page,
    file(reference, name, line) {
      const stored = filed_reference(local_reference(ticket_id, reference));
      if (stored && /\.html?$/i.test(reference)) {
        const filed = (sizes ??= filed_sizes(sql, ticket_id, field));
        const byte_count = filed.get(stored);
        if (byte_count !== undefined)
          pages.push({ address: reference, name: name.replace(/\\(.)/g, '$1'), byte_count });
      }
      return line;
    },
  });
  return pages;
}
function filed_sizes(sql: ReadSql, ticket_id: string, field: string): Map<string, number> {
  const filed = read_filed_texts(sql, ticket_id).get(field);
  return new Map([
    ...(filed?.html ?? []).map((h) => [h.sha256, h.byte_count] as const),
    ...(filed?.files ?? []).map((f) => [f.stored_file_id, f.byte_count] as const),
  ]);
}
