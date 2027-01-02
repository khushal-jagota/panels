import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { Change, Line, Stopped, Writer } from '../things/index.ts';
import type { KeptFile } from './index.ts';

export interface Prepared {
  file: KeptFile;
  upload_id: string;
  words: string;
}

// The record only needs the id. Undo takes a file to the bin and never copies its contents.
export function file_writer(
  database: Database,
  uploads: AttachmentUploadService,
  prepared: ReadonlyMap<string, Prepared>,
): Writer<string> {
  function check(sql: ReadSql, change: Change<string>): Stopped<string> | { is: 'clear' } {
    const [about] = change.about;
    const id = about?.id;
    if (
      !id ||
      about.kind !== 'file' ||
      change.about.length !== 1 ||
      about.field !== null ||
      !(
        (change.saw === null && change.wants === id) ||
        (change.saw === id && change.wants === null)
      )
    )
      return { is: 'refused', why: 'Keep a new file to change its contents.' };
    const row = sql.get<{ in_bin: number }>('SELECT in_bin FROM kept_files WHERE id=?', [id]);
    if (!row && !prepared.has(id)) return { is: 'stays', why: 'The file is gone.' };
    const now = row && !row.in_bin ? id : null;
    return now === change.saw ? { is: 'clear' } : { is: 'changed_since', now };
  }
  return {
    outside: { no: 'The home keeps the file.' },
    async check(_by, changes) {
      return database.read((sql) => changes.map((change) => check(sql, change)));
    },
    write(tx, act, changes) {
      const stopped = new Map<number, Stopped<string>>();
      const lines: Line<string>[] = [];
      const things = [];
      for (const change of changes) {
        const answer = check(tx, change);
        if (answer.is !== 'clear') {
          stopped.set(change.number, answer);
          continue;
        }
        const id = change.about[0]!.id!;
        const fresh = prepared.get(id);
        if (fresh && change.wants) {
          const { file, words, upload_id } = fresh;
          uploads.ready_file(tx, upload_id);
          tx.run(
            'INSERT INTO kept_files(id,name,byte_count,media_type,kept_at,kept_by,words) VALUES (?,?,?,?,?,?,?)',
            [
              id,
              file.name,
              file.byte_count,
              file.media_type,
              file.kept_at,
              JSON.stringify(act.by),
              words,
            ],
          );
          uploads.release(tx, upload_id);
        } else {
          tx.run('UPDATE kept_files SET in_bin=? WHERE id=?', [change.wants ? 0 : 1, id]);
        }
        const thing = { kind: 'file', id };
        things.push(thing);
        lines.push({
          change: change.number,
          what: !change.wants ? 'deleted' : fresh ? 'made' : 'brought_back',
          about: [{ ...change.about[0]!, id }],
          before: change.saw,
          after: change.wants,
        });
      }
      return { stopped, lines, things };
    },
  };
}
