/**
 * Copies the files that a sent back proposal links to, so that the next round can change them, and
 * the files of the note. It runs after the decision, and the next step waits for it. A file that cannot be copied is named on
 * the old proposal, and never holds the Ticket.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdir, rm, stat, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Database } from '../core/database/contracts.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { ATTACHMENT_UPLOAD_LIMITS } from '../conversation/attachment_uploads/configuration.ts';
import { resolveFile } from '../files/logic/paths.ts';
import { file_type } from '../files/mime.ts';
import { apply } from './core/apply.ts';
import type { FileCopy, SentBackCopies } from './data/sent_back_files.ts';
import { copies_due, sent_back_round } from './data/sent_back_files.ts';
import { has_current_filed_text, read_filed_texts } from './data/filed_texts.ts';
import { read_ticket } from './data/index.ts';
import { linked_files } from './logic/proposal_parts/linked_files.ts';
import { proposal_file_folder } from './proposal_files.ts';

const new_id = () => 'f_' + randomUUID().replaceAll('-', '');

export async function copy_sent_back_files(
  database: Database,
  db_path: string,
  uploads: AttachmentUploadService | undefined,
  ticket_id: string,
  now: () => number,
  save: (write: () => void) => Promise<void>,
): Promise<void> {
  const work = database.read((sql) => {
    const ticket = read_ticket(sql, ticket_id);
    const round = sent_back_round(ticket);
    if (!round || !copies_due(ticket)) return null;
    const { field } = round;
    const { operation_id } = ticket.field_approvals[field]!.sent_back!;
    const { command_json } = sql.get<{ command_json: string }>(
      'SELECT command_json FROM api_operations WHERE operation_id=? AND ticket_id=?',
      [operation_id, ticket_id],
    )!;
    const { attachments } = JSON.parse(command_json) as { attachments?: { upload_id: string }[] };
    return {
      operation_id,
      note_uploads: (attachments ?? []).map((file) => file.upload_id),
      paths: linked_files(ticket_id, ticket.field_values[field]!),
      parts: has_current_filed_text(sql, ticket, field)
        ? (read_filed_texts(sql, ticket_id).get(field)?.files ?? [])
        : [],
    };
  });
  if (work === null) return;
  const folder = (id: string) => proposal_file_folder(db_path, ticket_id, id);
  /** Make one file under a new ID, or leave nothing. */
  const make = async (name: string, write: (target: string) => Promise<void>) => {
    const id = new_id();
    try {
      await mkdir(folder(id), { recursive: true });
      await write(join(folder(id), name));
      return id;
    } catch (error) {
      console.error(`a file of a sent back proposal was not copied (ticket=${ticket_id})`, error);
      await rm(folder(id), { recursive: true, force: true }).catch(() => {});
      return null;
    }
  };
  const files_without_copy: string[] = [];
  const copy = async (path: string, media_type: string, find: () => string) => {
    let byte_count = 0;
    const id = await make(basename(path), async (target) => {
      const source = find();
      const disk = await statfs(folder(''));
      if (
        disk.bavail * disk.bsize - (await stat(source)).size <
        ATTACHMENT_UPLOAD_LIMITS.free_space_floor_bytes
      )
        throw new Error('the disk is almost full');
      await copyFile(source, target, constants.COPYFILE_FICLONE);
      byte_count = (await stat(target)).size;
    });
    if (id !== null) return [{ path, stored_file_id: id, media_type, byte_count }];
    files_without_copy.push(path);
    return [];
  };
  const copies: FileCopy[] = [];
  for (const path of work.paths)
    copies.push(
      ...(await copy(path, file_type(path).mime, () =>
        resolveFile(db_path, 'ticket', ticket_id, path),
      )),
    );
  const note_files: SentBackCopies['note_files'][number][] = [];
  for (const upload_id of work.note_uploads) {
    try {
      const file = uploads!.decision_file(upload_id);
      const [kept] = await copy(basename(file.filename), file.media_type, () => file.path);
      if (kept) note_files.push({ ...kept, uploader: file.uploader });
    } catch (error) {
      console.error(`a file of a note is gone (ticket=${ticket_id})`, error);
      files_without_copy.push('a file of the note');
    }
  }
  const next_round_files = new Map<string, string>();
  for (const { stored_file_id, path } of work.parts) {
    const name = basename(path);
    // Nobody changes a kept copy, so a second name for the same bytes is enough.
    const id = await make(name, (target) => link(join(folder(stored_file_id), name), target));
    if (id !== null) next_round_files.set(stored_file_id, id);
  }
  const result: SentBackCopies = {
    operation_id: work.operation_id,
    copies,
    note_files,
    files_without_copy,
    next_round_files,
  };
  await save(() => {
    database.write((tx) =>
      apply(tx, 'sent_back_files_copied', ticket_id, { ...result, now: now() }),
    );
  });
}
