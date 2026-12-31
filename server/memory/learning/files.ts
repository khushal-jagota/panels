/** What the User saw of each proposal. Regular Staff clears these files after seven days. */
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

const TEXTS = new Set(['.html', '.md', '.txt', '.svg']);
export function read_proposal_files(
  context: { database: Database; db_path: string },
  ticket_id: string,
  { field, text }: WorkProposal,
  media?: import('./media.ts').Media,
  count_gone: (files: number) => void = () => {},
) {
  const { database, db_path } = context;
  const review = media?.reviewed.get(field);
  const texts: { path: string; text: string }[] = [];
  const gone = new Set<string>();
  const add = (path: string, read: () => Buffer) => {
    const kind = extname(path).toLowerCase();
    try {
      if (TEXTS.has(kind)) {
        const contents = read().toString('utf8');
        if (review) media?.scan(contents, review + ' in ' + path);
        gone.delete(path);
        texts.push({
          path: clean_text(path),
          text: clean_text(proposal_text(contents)),
        });
      }
    } catch {
      // The file is gone. An old Ticket has only its text.
      gone.add(path);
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
      add('html' in found && !extname(path) ? `${path}.html` : path, () =>
        'html' in found ? Buffer.from(found.html) : readFileSync(found.file),
      );
    else if (!extname(path) || TEXTS.has(extname(path).toLowerCase())) gone.add(path);
  }
  for (const path of linked_files(ticket_id, text))
    if (!saved.has(path))
      add(path, () => readFileSync(resolveFile(db_path, 'ticket', ticket_id, path, 'artifacts')));
  count_gone(gone.size);
  return texts;
}
