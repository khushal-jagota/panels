/** What the User saw of each proposal. Regular Staff clears these files after seven days. */
import { html_path, page_words, static_page } from './html.ts';
import { clean_text } from '../secrets.ts';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { Database } from '../../core/database/contracts.ts';
import { resolveFile } from '../../files/logic/paths.ts';
import { read_filed_texts } from '../../tickets/data/filed_texts.ts';
import { linked_files } from '../../tickets/logic/proposal_parts/linked_files.ts';
import { read_filed_file } from '../../tickets/proposal_files.ts';
import type { WorkProposal } from './contracts.ts';

export const proposal_text = (text: string) =>
  text
    .replace(
      /(data:[\w.+/-]+(?:;[\w=.-]+)*;base64,)[A-Za-z0-9+/=%\s]+/gi,
      '$1[a picture or a font]',
    )
    .replace(/[A-Za-z0-9+/_=-]{500,}/g, '[packed data]');

const TEXTS = new Set(['.htm', '.html', '.md', '.txt', '.svg']);
export async function read_proposal_files(
  context: { database: Database; db_path: string },
  ticket_id: string,
  { field, text }: WorkProposal,
  media?: import('./media.ts').Media,
  media_only = false,
) {
  const { database, db_path } = context;
  const review = media?.reviewed.get(field);
  const texts: { path: string; text: string }[] = [];
  const add = async (path: string, read: () => Buffer) => {
    const kind = extname(path).toLowerCase();
    try {
      if (TEXTS.has(kind)) {
        const contents = read().toString('utf8');
        const where = review + ' in ' + path;
        if (html_path(path)) {
          const scan = review ? (link: string) => media?.scan(`src="${link}"`, where) : undefined;
          if (media_only) {
            if (scan) static_page(contents, scan);
            return;
          }
          const words = await page_words(contents, scan);
          texts.push({ path: clean_text(path), text: words });
          return;
        }
        if (review) media?.scan(contents, where);
        texts.push({
          path: clean_text(path),
          text: clean_text(proposal_text(contents)),
        });
      }
    } catch {
      // The file is gone. An old Ticket has only its text.
    }
  };
  const saved = new Set<string>();
  const filed = database.read((sql) => read_filed_texts(sql, ticket_id).get(field));
  for (const { path, id } of [
    ...(filed?.html ?? []).map(({ path, sha256 }) => ({ path, id: sha256 })),
    ...(filed?.files ?? []).map(({ path, stored_file_id }) => ({ path, id: stored_file_id })),
  ]) {
    const found = database.read((sql) => read_filed_file(sql, db_path, ticket_id, id));
    if (found) {
      saved.add(path);
      if (review) media?.saved.add(path);
    }
    if (review && found && !('html' in found)) media?.add(path, found.file, review, text);
    if (found)
      await add('html' in found && !extname(path) ? `${path}.html` : path, () =>
        'html' in found ? Buffer.from(found.html) : readFileSync(found.file),
      );
  }
  for (const path of linked_files(ticket_id, text))
    if (!saved.has(path))
      await add(path, () =>
        readFileSync(resolveFile(db_path, 'ticket', ticket_id, path, 'artifacts')),
      );
  return texts;
}
