import { randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { MAX_ATTACHMENT_BYTES } from '../conversation/attachment_policy.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { validate_filename } from '../conversation/attachment_uploads/logic/rules.ts';
import { PlannerError, type RequestIdentity } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { file_type } from '../files/mime.ts';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { address_of } from '../shared/thing_address.ts';
import type { By, Description, Kind, Viewer, WayIn } from '../things/index.ts';
import { file_words } from './words.ts';
import { file_writer, type Prepared } from './writer.ts';

const audio: Record<string, string> = {
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
};

export interface KeptFile {
  id: string;
  name: string;
  media_type: string;
  byte_count: number;
  kept_at: number;
  kept_by: By;
}

function read(sql: ReadSql, _viewer: Viewer, id: string): KeptFile | null {
  const row = sql.get<Omit<KeptFile, 'kept_by'> & { kept_by: string }>(
    'SELECT id,name,media_type,byte_count,kept_at,kept_by FROM kept_files WHERE id=? AND in_bin=0',
    [id],
  );
  return row ? { ...row, kept_by: JSON.parse(row.kept_by) } : null;
}

export function kept_files(
  database: Database,
  uploads: AttachmentUploadService,
  changes: () => Pick<WayIn, 'change'>,
  children: Pick<OwnedChildProcesses, 'spawn'>,
) {
  const folder = join(dirname(uploads.db_path), 'files', 'kept');
  const prepared = new Map<string, Prepared>();
  const writer = file_writer(database, uploads, prepared);

  async function keep(
    { principal, who, for_whom }: RequestIdentity,
    source: { upload_id: string },
    name: string,
  ) {
    validate_filename(name);
    const { upload_id } = source;
    const upload = database.read((sql) => uploads.ready_file(sql, upload_id));
    if (upload.uploader.kind !== principal.kind || upload.uploader.id !== principal.id)
      throw new PlannerError('validation', 'This upload belongs to someone else.');
    if (upload.byte_count > MAX_ATTACHMENT_BYTES)
      throw new PlannerError('validation', 'Files can be up to 250 MiB.');
    const id = randomUUID();
    const path = join(folder, id);
    const by = { who, for_whom };
    const mime = audio[extname(name).toLowerCase()] ?? file_type(name).mime;
    const media_type =
      upload.media_type === 'application/octet-stream' && /^(audio|video)\//.test(mime)
        ? mime
        : upload.media_type;
    const file = {
      id,
      name,
      media_type,
      byte_count: upload.byte_count,
      kept_at: Math.floor(Date.now() / 1000),
      kept_by: by,
    };
    await mkdir(folder, { recursive: true });
    await copyFile(upload.path, path, constants.COPYFILE_EXCL);
    try {
      // A damaged or encrypted document still has a name and can be downloaded.
      const words = await file_words(path, name, media_type, children).catch(() => '');
      prepared.set(id, { file, upload_id, words });
      const about = [{ kind: 'file', id, part: null, field: null }];
      const answers = await changes().change({ id: randomUUID(), by }, [
        { number: 0, writer: 'file', about, saw: null, wants: id },
      ]);
      if (answers.get(0)?.is !== 'saved')
        throw new PlannerError('validation', 'The file was not saved.');
      return file;
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      prepared.delete(id);
    }
  }

  function open(viewer: Viewer, id: string, range?: { start: number; end: number }) {
    const file = database.read((sql) => read(sql, viewer, id));
    if (!file) return null;
    if (
      range &&
      (!Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.end < range.start ||
        range.start >= file.byte_count)
    )
      throw new RangeError('The range is outside the file.');
    return { file, bytes: createReadStream(join(folder, file.id), range) };
  }

  const kind = {
    name: 'File',
    icon: 'file',
    address: (id: string) => address_of({ kind: 'file', id }),
    can_see(_sql: ReadSql, _viewer: Viewer, ids: readonly string[]) {
      return new Set(ids);
    },
    describe(sql: ReadSql, _viewer: Viewer, ids: readonly string[]) {
      const descriptions = new Map<string, Description>(ids.map((id) => [id, { is: 'gone' }]));
      for (const row of sql.all<Pick<KeptFile, 'id' | 'name' | 'byte_count'>>(
        'SELECT id,name,byte_count FROM kept_files WHERE in_bin=0 AND id IN (SELECT value FROM json_each(?))',
        [JSON.stringify(ids)],
      ))
        descriptions.set(row.id, { is: 'there', name: row.name, line: row.byte_count + ' bytes' });
      return descriptions;
    },
    read,
    preview: read,
    words(sql: ReadSql, viewer: Viewer, id: string) {
      const file = read(sql, viewer, id);
      if (!file) return null;
      const { words } = sql.get<{ words: string }>('SELECT words FROM kept_files WHERE id=?', [
        id,
      ])!;
      return {
        name: file.name,
        other_names: [],
        text: [{ part: null, words }],
        order: file.kept_at,
      };
    },
    links: (_sql: ReadSql, _viewer: Viewer, _id: string) => [],
    bin: (_sql: ReadSql, _viewer: Viewer, _id: string) => [],
    async forget(_viewer: Viewer, ids: readonly string[]) {
      const removed = database.write((tx) =>
        tx.all<{ id: string }>(
          'DELETE FROM kept_files WHERE in_bin=1 AND id IN (SELECT value FROM json_each(?)) RETURNING id',
          [JSON.stringify(ids)],
        ),
      );
      for (const { id } of removed) await rm(join(folder, id), { force: true });
    },
  };
  return { keep, open, kind: kind satisfies Kind, writer };
}
