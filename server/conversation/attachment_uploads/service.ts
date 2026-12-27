import { PROMPT_OUTCOMES } from '../record/data/sender.ts';
import type { Principal } from '../../core/contracts.ts';
import { requireAbove } from '../../core/authority/service.ts';
/** Durable bounded intake, atomic adoption, and conservative recovery. */
import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { Readable } from 'node:stream';
import {
  createReadStream,
  linkSync,
  mkdirSync,
  renameSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { observe_shutdown } from '../shutdown.ts';
import type { MediaSize } from '../message_content.ts';
import type { KeptMessageFile } from '../message_files.ts';
import { MEDIA_TYPE_SUFFIX } from '../record/message_files.ts';
import { destination_from_json, destination_to_json, AttachmentUploadError } from './contracts.ts';
import type {
  CheckedAttachmentUpload,
  ReserveAttachmentUpload,
  UploadDestination,
  UploadState,
  AttachmentUploadOutcome,
  AttachmentUploadStatus,
} from './contracts.ts';
import {
  expiry_eligible,
  require_capacity,
  validate_binding,
  validate_filename,
} from './logic/rules.ts';
import { ATTACHMENT_UPLOAD_LIMITS } from './configuration.ts';
import type { AttachmentUploadLimits } from './configuration.ts';
import { missing_probe_notice, probe_media_size, probe_video } from './probe.ts';
import { known_safe_file_media_type, validated_image_media_type } from '../file_validation.ts';

export interface AttachmentUploadServiceOptions {
  readonly now?: () => number;
  readonly limits?: Partial<AttachmentUploadLimits>;
  readonly probe_video?: (
    path: string,
    filename: string,
    options?: { signal?: AbortSignal },
  ) => Promise<string>;
  readonly signal?: AbortSignal;
  readonly disk_free_bytes?: () => number;
}

const DISK_FULL = 'The disk is full. Free some disk space, then try again.';
const UNSAFE_IDENTIFIER_CHARACTER = /[^A-Za-z0-9_-]/;
interface UploadRow {
  upload_id: string;
  destination_json: string;
  uploader: string;
  filename: string;
  byte_count: number;
  received_bytes: number;
  state: UploadState;
  media_type: string | null;
  expires_at: number;
  error: string | null;
  stored_file_id: string;
  sender_message_id: string | null;
  conversation_id: string | null;
}
function file_stat(path: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(path);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR'].includes(String(error.code))
    )
      return null;
    throw error;
  }
}
function remove_if_present(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}
const VIDEO_NAME = /\.(mp4|mov|webm)$/i;
export class AttachmentUploadService {
  private sealed = false;
  private readonly transfers = new Set<Promise<AttachmentUploadStatus>>();
  readonly database: Database;
  readonly db_path: string;
  readonly root: string;
  private readonly now: () => number;
  private readonly limits: Readonly<AttachmentUploadLimits>;
  private readonly probe: (
    path: string,
    filename: string,
    options?: { signal?: AbortSignal },
  ) => Promise<string>;
  private readonly signal: AbortSignal | undefined;
  private readonly disk_free_bytes: () => number;

  constructor(database: Database, db_path: string, options: AttachmentUploadServiceOptions = {}) {
    this.database = database;
    this.db_path = db_path;
    this.root = join(dirname(db_path), 'files', 'video-uploads');
    mkdirSync(this.root, { recursive: true });
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.limits = { ...ATTACHMENT_UPLOAD_LIMITS, ...options.limits };
    this.probe = options.probe_video ?? probe_video;
    this.signal = options.signal;
    this.disk_free_bytes =
      options.disk_free_bytes ??
      (() => {
        const usage = statfsSync(this.root);
        return usage.bavail * usage.bsize;
      });
  }

  private row(sql: ReadSql, upload_id: string): UploadRow {
    const row = sql.get<UploadRow>('SELECT * FROM conversation_video_uploads WHERE upload_id=?', [
      upload_id,
    ]);
    if (!row) throw new AttachmentUploadError('Upload not found.', 404);
    return row;
  }

  private temporary(upload_id: string): string {
    if (!upload_id || UNSAFE_IDENTIFIER_CHARACTER.test(upload_id))
      throw new AttachmentUploadError('Invalid upload identifier.');
    return join(this.root, upload_id);
  }

  private path(row: UploadRow): string {
    if (row.conversation_id !== null)
      return join(
        dirname(this.db_path),
        'files',
        'conversations',
        row.conversation_id,
        row.stored_file_id,
      );
    return this.temporary(row.upload_id);
  }

  private checked_row(sql: ReadSql, checked: CheckedAttachmentUpload): UploadRow {
    const row = this.row(sql, checked.upload_id);
    if (
      row.sender_message_id !== checked.sender_message_id ||
      row.destination_json !== destination_to_json(checked.destination)
    ) {
      throw new AttachmentUploadError('Attachment admission does not match this message.', 409);
    }
    return row;
  }

  status(upload_id: string, sql?: ReadSql): AttachmentUploadStatus {
    const read = (tx: ReadSql) => {
      const row = this.row(tx, upload_id);
      return {
        upload_id: row.upload_id,
        destination: destination_from_json(row.destination_json),
        filename: row.filename,
        byte_count: row.byte_count,
        received_bytes: row.received_bytes,
        state: row.state,
        media_type: row.media_type,
        expires_at: row.expires_at,
        error: row.error,
        notice:
          row.state === 'ready' &&
          VIDEO_NAME.test(row.filename) &&
          !row.media_type?.startsWith('video/')
            ? missing_probe_notice()
            : null,
      };
    };
    return sql ? read(sql) : this.database.read(read);
  }

  /** A complete upload that something other than a message takes. Its bytes stay here until `release`. */
  ready_file(
    sql: ReadSql,
    upload_id: string,
  ): { path: string; media_type: string; byte_count: number; uploader: Principal } {
    const row = this.row(sql, upload_id);
    if (row.state !== 'ready' || row.expires_at <= this.now() || row.media_type === null)
      throw new AttachmentUploadError('The upload is not ready. Send the file again.', 409);
    return {
      path: this.temporary(upload_id),
      media_type: row.media_type,
      byte_count: row.byte_count,
      uploader: JSON.parse(row.uploader) as Principal,
    };
  }

  /** A file that came with a decision, before or after a conversation takes it. */
  decision_file(upload_id: string): {
    path: string;
    filename: string;
    media_type: string;
    uploader: Principal;
  } {
    const row = this.database.read((sql) => this.row(sql, upload_id));
    return {
      path: this.path(row),
      filename: row.filename,
      media_type: row.media_type ?? 'application/octet-stream',
      uploader: JSON.parse(row.uploader) as Principal,
    };
  }

  /** The taker has its own copy when this commits. The next cleanup removes the bytes here. */
  release(tx: TransactionSql, upload_id: string): void {
    tx.run(
      "UPDATE conversation_video_uploads SET state='cancelled',expires_at=? WHERE upload_id=? AND state='ready'",
      [this.now(), upload_id],
    );
  }

  /** The shape of a stored picture or video, or null when it cannot be read. */
  async media_size(upload_id: string): Promise<MediaSize | null> {
    const row = this.database.read((sql) => this.row(sql, upload_id));
    if (!/^(image|video)\//.test(row.media_type ?? '')) return null;
    const temporary = this.temporary(upload_id);
    const path = file_stat(temporary) !== null ? temporary : this.path(row);
    return await probe_media_size(path, { signal: this.signal });
  }

  private disk_capacity(sql: ReadSql, free_bytes: number, incoming = 0): void {
    const outstanding = sql.get<{ outstanding: number }>(`
      SELECT COALESCE(SUM(byte_count-received_bytes),0) AS outstanding
      FROM conversation_video_uploads
      WHERE state IN ('reserved','transferring')
    `)!.outstanding;
    if (free_bytes - outstanding - incoming < this.limits.free_space_floor_bytes)
      throw new AttachmentUploadError(DISK_FULL, 507);
  }

  reserve(uploader: Principal, request: ReserveAttachmentUpload): AttachmentUploadStatus {
    if (this.sealed) throw new AttachmentUploadError('Uploads are shutting down.', 503);
    validate_filename(request.filename);
    if (!request.any_size && request.byte_count > this.limits.max_file_bytes)
      throw new AttachmentUploadError(
        'The file exceeds the 250 MiB limit. Choose a smaller file.',
        413,
      );
    if (!request.destination.id || UNSAFE_IDENTIFIER_CHARACTER.test(request.destination.id))
      throw new AttachmentUploadError('Invalid destination.');
    const upload_id = 'vu_' + randomUUID().replaceAll('-', '');
    const free_bytes = this.disk_free_bytes();
    this.database.write((tx) => {
      const used = tx.get<{ used: number }>(`
        SELECT COALESCE(SUM(byte_count),0) AS used
        FROM conversation_video_uploads
        WHERE state IN ('reserved','transferring','ready')
      `)!.used;
      require_capacity(used, request.byte_count, this.limits.unsent_budget_bytes);
      this.disk_capacity(tx, free_bytes, request.byte_count);
      tx.run(
        `
        INSERT INTO conversation_video_uploads
          (upload_id,uploader,destination_json,filename,byte_count,state,expires_at,stored_file_id)
        VALUES (?,?,?,?,?,?,?,?)
      `,
        [
          upload_id,
          JSON.stringify(uploader),
          destination_to_json(request.destination),
          request.filename,
          request.byte_count,
          'reserved',
          this.now() + this.limits.upload_ttl_seconds,
          'f_' + randomUUID().replaceAll('-', ''),
        ],
      );
    });
    return this.status(upload_id);
  }

  /** A new ready upload with the bytes of a file that a conversation already keeps. */
  async copy(
    uploader: Principal,
    request: Omit<ReserveAttachmentUpload, 'byte_count'>,
    path: string,
  ): Promise<AttachmentUploadStatus> {
    const reserved = this.reserve(uploader, { ...request, byte_count: statSync(path).size });
    return this.transfer(reserved.upload_id, createReadStream(path));
  }

  private remove(row: UploadRow): void {
    const path = this.path(row);
    remove_if_present(path);
    if (row.conversation_id !== null) remove_if_present(path + MEDIA_TYPE_SUFFIX);
    remove_if_present(this.temporary(row.upload_id));
  }

  cancel(upload_id: string): void {
    const row = this.database.read((sql) => this.row(sql, upload_id));
    if (['admitted', 'linked'].includes(row.state))
      throw new AttachmentUploadError('This attachment is in use. It cannot be removed.', 409);
    this.remove(row);
    this.database.write((tx) => {
      tx.run("UPDATE conversation_video_uploads SET state='cancelled' WHERE upload_id=?", [
        upload_id,
      ]);
    });
  }

  async transfer(
    upload_id: string,
    chunks: AsyncIterable<Uint8Array>,
  ): Promise<AttachmentUploadStatus> {
    if (this.sealed) throw new AttachmentUploadError('Uploads are shutting down.', 503);
    const abort =
      this.signal && chunks instanceof Readable
        ? addAbortListener(this.signal, () => chunks.destroy())
        : undefined;
    const operation = this.receive_transfer(upload_id, chunks).finally(() =>
      abort?.[Symbol.dispose](),
    );
    this.transfers.add(operation);
    void operation.then(
      () => this.transfers.delete(operation),
      () => this.transfers.delete(operation),
    );
    return await operation;
  }

  seal(): void {
    this.sealed = true;
  }

  drain(options: StopOptions): Promise<void> {
    this.seal();
    return observe_shutdown(
      this.settled(),
      options,
      'Attachment transfers remain unfinished at the shutdown deadline.',
    );
  }

  async settled(): Promise<void> {
    while (this.transfers.size !== 0) await Promise.allSettled([...this.transfers]);
  }

  private async receive_transfer(
    upload_id: string,
    chunks: AsyncIterable<Uint8Array>,
  ): Promise<AttachmentUploadStatus> {
    this.signal?.throwIfAborted();
    const [declared, filename] = this.begin_transfer(upload_id);
    let received = 0;
    let recorded = 0;
    let output: FileHandle | undefined;
    try {
      output = await open(this.temporary(upload_id), 'wx');
      try {
        for await (const incoming of chunks) {
          this.signal?.throwIfAborted();
          for (
            let offset = 0;
            offset < incoming.length;
            offset += this.limits.transfer_chunk_bytes
          ) {
            const chunk = incoming.subarray(offset, offset + this.limits.transfer_chunk_bytes);
            if (received + chunk.length > declared)
              throw new AttachmentUploadError(
                'The file is larger than expected. Attach it again.',
                413,
              );
            received = await this.store_chunk(output, chunk, received);
            if (received - recorded >= this.limits.progress_record_bytes) {
              this.record_progress(upload_id, received);
              recorded = received;
            }
          }
        }
        this.record_progress(upload_id, received);
        await output.sync();
        this.signal?.throwIfAborted();
      } finally {
        await output.close();
        output = undefined;
      }
      if (received !== declared)
        throw new AttachmentUploadError('File transfer was interrupted. Retry the attachment.');
      const media_type = await this.classify(this.temporary(upload_id), filename);
      this.signal?.throwIfAborted();
      return this.mark_ready(upload_id, media_type);
    } catch (error) {
      // File writes and failures occur outside the write door. Commit only facts.
      const disconnected =
        error instanceof Error &&
        (error.message === 'aborted' ||
          ('code' in error &&
            ['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ABORT_ERR'].includes(
              String(error.code),
            )));
      const interrupted = this.signal?.aborted || disconnected;
      this.mark_failed(upload_id, interrupted ? new Error('Upload interrupted.') : error);
      this.signal?.throwIfAborted();
      if (disconnected) throw new Error('Upload interrupted.');
      if (error instanceof Error && 'code' in error)
        throw new AttachmentUploadError('The file could not be stored. Retry the attachment.', 507);
      throw error;
    }
  }

  private async classify(path: string, filename: string): Promise<string> {
    if (VIDEO_NAME.test(filename)) {
      try {
        return await this.probe(path, filename, { signal: this.signal });
      } catch {
        this.signal?.throwIfAborted();
        return 'application/octet-stream';
      }
    }
    const input = await open(path, 'r');
    const prefix = Buffer.alloc(32);
    let bytesRead: number;
    try {
      ({ bytesRead } = await input.read(prefix, 0, prefix.length, 0));
    } finally {
      await input.close();
    }
    try {
      return validated_image_media_type(prefix.subarray(0, bytesRead));
    } catch {
      return known_safe_file_media_type(filename);
    }
  }

  private begin_transfer(upload_id: string): readonly [number, string] {
    return this.database.write((tx) => {
      const row = this.row(tx, upload_id);
      if (row.state !== 'reserved' || row.expires_at <= this.now())
        throw new AttachmentUploadError(
          'This upload is no longer available. Attach the file again.',
          409,
        );
      tx.run("UPDATE conversation_video_uploads SET state='transferring' WHERE upload_id=?", [
        upload_id,
      ]);
      return [row.byte_count, row.filename];
    });
  }

  private async store_chunk(
    output: FileHandle,
    chunk: Uint8Array,
    received: number,
  ): Promise<number> {
    this.signal?.throwIfAborted();
    const free_bytes = this.disk_free_bytes();
    if (free_bytes - chunk.length < this.limits.free_space_floor_bytes)
      throw new AttachmentUploadError(DISK_FULL, 507);
    let written = 0;
    while (written < chunk.length) {
      const result = await output.write(chunk, written, chunk.length - written);
      if (result.bytesWritten === 0) throw new Error('File write made no progress.');
      written += result.bytesWritten;
      this.signal?.throwIfAborted();
    }
    return received + chunk.length;
  }

  private record_progress(upload_id: string, received: number): void {
    this.signal?.throwIfAborted();
    this.database.write((tx) => {
      if (this.row(tx, upload_id).state !== 'transferring')
        throw new AttachmentUploadError(
          'The upload was canceled or expired. Attach the file again.',
          409,
        );
      tx.run('UPDATE conversation_video_uploads SET received_bytes=? WHERE upload_id=?', [
        received,
        upload_id,
      ]);
      this.disk_capacity(tx, this.disk_free_bytes());
    });
  }

  private mark_ready(upload_id: string, media_type: string): AttachmentUploadStatus {
    this.database.write((tx) => {
      if (this.row(tx, upload_id).state !== 'transferring')
        throw new AttachmentUploadError(
          'The upload was canceled or expired. Attach the file again.',
          409,
        );
      tx.run("UPDATE conversation_video_uploads SET state='ready',media_type=? WHERE upload_id=?", [
        media_type,
        upload_id,
      ]);
    });
    return this.status(upload_id);
  }

  private mark_failed(upload_id: string, error: unknown): void {
    remove_if_present(this.temporary(upload_id));
    const message = error instanceof Error ? error.message : String(error ?? '');
    this.database.write((tx) => {
      tx.run("UPDATE conversation_video_uploads SET state='failed',error=? WHERE upload_id=?", [
        message || 'Upload interrupted.',
        upload_id,
      ]);
    });
  }

  preflight(
    sender: Principal,
    upload_id: string,
    destination: UploadDestination,
    sender_message_id: string,
    transaction?: TransactionSql,
  ): CheckedAttachmentUpload {
    if (!sender_message_id)
      throw new AttachmentUploadError('Attachments require a stable message identity.');
    const prepare = (tx: TransactionSql) => {
      const row = this.row(tx, upload_id);
      requireAbove(tx, sender, { kind: 'author', author: JSON.parse(row.uploader) });
      const stored = destination_from_json(row.destination_json);
      if (stored.message_scope !== destination.message_scope)
        throw new AttachmentUploadError('This attachment belongs to another submission.', 409);
      const same_destination = stored.kind === destination.kind && stored.id === destination.id;
      const retry =
        row.sender_message_id === sender_message_id &&
        same_destination &&
        ['admitted', 'linked'].includes(row.state);
      if (!retry || row.conversation_id === null) validate_binding(stored, destination);
      if (!retry && row.sender_message_id !== null && row.sender_message_id !== sender_message_id) {
        throw new AttachmentUploadError('This attachment already belongs to another message.', 409);
      }
      if (
        ['failed', 'cancelled'].includes(row.state) ||
        (row.state === 'ready' && row.expires_at <= this.now())
      )
        throw new AttachmentUploadError(
          `"${row.filename}" is no longer available. Attach it again.`,
          409,
        );
      if (!['ready', 'admitted', 'linked'].includes(row.state))
        throw new AttachmentUploadError(`"${row.filename}" is not ready. Retry its upload.`, 409);
      if (row.state !== 'linked') {
        tx.run(
          "UPDATE conversation_video_uploads SET state='admitted',sender_message_id=? WHERE upload_id=?",
          [sender_message_id, upload_id],
        );
      }
      return {
        upload_id,
        destination: stored,
        sender_message_id,
        conversation_id: row.conversation_id,
      };
    };
    return transaction ? prepare(transaction) : this.database.write(prepare);
  }

  pin_message_file(
    tx: TransactionSql,
    checked: CheckedAttachmentUpload,
    conversation_id: string,
  ): void {
    const row = this.checked_row(tx, checked);
    if (row.conversation_id !== conversation_id || !['admitted', 'linked'].includes(row.state))
      throw new AttachmentUploadError('The attachment is not in this conversation.', 409);
    tx.run(
      "UPDATE conversation_video_uploads SET state='linked',outcome='accepted' WHERE upload_id=?",
      [checked.upload_id],
    );
  }

  /** A replacement Worker reads the same immutable file. The upload stays with the first conversation. */
  copy_decision_file(
    checked: CheckedAttachmentUpload,
    conversation_id: string,
  ): KeptMessageFile | null {
    if (!conversation_id || UNSAFE_IDENTIFIER_CHARACTER.test(conversation_id))
      throw new AttachmentUploadError('Invalid conversation identifier.');
    const row = this.database.read((sql) => this.checked_row(sql, checked));
    if (
      !row.conversation_id ||
      !row.media_type ||
      !row.sender_message_id?.startsWith('decision-upload:')
    )
      throw new AttachmentUploadError('The decision has no stored attachment.', 409);
    const target = this.path({ ...row, conversation_id });
    if (!file_stat(target)) {
      const source = this.path(row);
      if (!file_stat(source)?.isFile()) return null;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target + MEDIA_TYPE_SUFFIX, row.media_type, 'utf8');
      linkSync(source, target);
    }
    return {
      conversation_id,
      stored_file_id: row.stored_file_id,
      media_type: row.media_type,
      absolute_path: target,
      byte_count: row.byte_count,
    };
  }

  adopt(checked: CheckedAttachmentUpload, conversation_id: string): KeptMessageFile {
    if (!conversation_id || UNSAFE_IDENTIFIER_CHARACTER.test(conversation_id))
      throw new AttachmentUploadError('Invalid conversation identifier.');
    // Record the target before the filesystem move. An interrupted adoption can
    // then recover from either the temporary file or its recorded destination.
    this.database.write((tx) => {
      const row = this.checked_row(tx, checked);
      if (!['admitted', 'linked'].includes(row.state))
        throw new AttachmentUploadError('Attachment admission is no longer active.', 409);
      if (row.conversation_id !== null && row.conversation_id !== conversation_id) {
        throw new AttachmentUploadError(
          'This attachment belongs to a different conversation.',
          409,
        );
      }
      tx.run('UPDATE conversation_video_uploads SET conversation_id=? WHERE upload_id=?', [
        conversation_id,
        checked.upload_id,
      ]);
    });
    return this.database.write((tx) => {
      const row = this.checked_row(tx, checked);
      const target = this.path(row);
      mkdirSync(dirname(target), { recursive: true });
      const source = this.temporary(checked.upload_id);
      if (file_stat(source) !== null) {
        renameSync(source, target);
        // A rename onto another link of the same file leaves the source in place.
        remove_if_present(source);
      }
      const actual = file_stat(target);
      if (!actual?.isFile() || actual.size !== row.byte_count) {
        throw new AttachmentUploadError(
          'The attachment file is missing. Retry the attachment.',
          409,
        );
      }
      const metadata = target + MEDIA_TYPE_SUFFIX;
      const temporary = join(dirname(target), '.' + randomUUID().replaceAll('-', ''));
      try {
        // A ready upload carries the media type from the completed probe.
        if (row.media_type === null) throw new TypeError('Uploaded media requires a media type');
        writeFileSync(temporary, row.media_type, 'utf8');
        renameSync(temporary, metadata);
      } finally {
        remove_if_present(temporary);
      }
      return {
        conversation_id,
        stored_file_id: row.stored_file_id,
        media_type: row.media_type,
        absolute_path: target,
        byte_count: row.byte_count,
      };
    });
  }

  private return_to_upload(tx: TransactionSql, row: UploadRow): void {
    if (row.conversation_id === null) return;
    const source = this.path(row);
    const temporary = this.temporary(row.upload_id);
    // The sender can reuse the upload. A refused message stays in the record, so then its
    // conversation keeps the file too, as a second link. A refused answer leaves no record.
    if (file_stat(source) !== null && file_stat(temporary) === null) linkSync(source, temporary);
    if (!file_stat(temporary)?.isFile())
      throw new AttachmentUploadError('The attachment file is missing. Attach it again.', 409);
    const recorded = tx.get(
      `SELECT 1 FROM conversation_events
       WHERE conversation_id=? AND (${PROMPT_OUTCOMES} OR kind='message_to_owner')
         AND instr(payload,?) LIMIT 1`,
      [row.conversation_id, row.stored_file_id],
    );
    if (!recorded) {
      remove_if_present(source);
      remove_if_present(source + MEDIA_TYPE_SUFFIX);
    }
    tx.run('UPDATE conversation_video_uploads SET conversation_id=NULL WHERE upload_id=?', [
      row.upload_id,
    ]);
  }

  /** An accepted decision still owns its files when its Worker cannot start. */
  retain_for_retry(checked: CheckedAttachmentUpload): void {
    this.database.write((tx) => {
      const row = this.checked_row(tx, checked);
      if (row.state === 'linked') return;
      this.return_to_upload(tx, row);
      tx.run(
        "UPDATE conversation_video_uploads SET state='admitted',outcome='refused' WHERE upload_id=?",
        [checked.upload_id],
      );
    });
  }

  finish(checked: CheckedAttachmentUpload, outcome: AttachmentUploadOutcome): void {
    this.database.write((tx) => {
      const row = this.checked_row(tx, checked);
      // Acceptance pins the file permanently, including across later refusals.
      if (row.state === 'linked') return;
      if (outcome === 'refused') this.return_to_upload(tx, row);
      const state: Record<AttachmentUploadOutcome, UploadState> = {
        accepted: 'linked',
        refused: 'ready',
        uncertain: 'admitted',
      };
      tx.run(
        "UPDATE conversation_video_uploads SET state=?,outcome=?,sender_message_id=CASE WHEN ?='refused' THEN NULL ELSE sender_message_id END WHERE upload_id=?",
        [state[outcome], outcome, outcome, checked.upload_id],
      );
    });
  }

  recover_and_cleanup(): void {
    const now = this.now();
    const rows = this.database.read((sql) =>
      sql.all<UploadRow>('SELECT * FROM conversation_video_uploads'),
    );
    for (const row of rows) {
      if (row.state === 'admitted' && row.conversation_id) {
        this.database.write((tx) => {
          const accepted = tx.get(
            `
            SELECT 1 FROM conversation_events
            WHERE conversation_id=? AND ${PROMPT_OUTCOMES} AND kind='prompt'
              AND json_extract(payload,'$.sender_message_id')=?
            LIMIT 1
          `,
            [row.conversation_id, row.sender_message_id],
          );
          if (accepted)
            tx.run(
              "UPDATE conversation_video_uploads SET state='linked',outcome='accepted' WHERE upload_id=?",
              [row.upload_id],
            );
        });
      }
      if (expiry_eligible(row.state, row.expires_at, now)) {
        this.remove(row);
        this.database.write((tx) => {
          tx.run("UPDATE conversation_video_uploads SET state='cancelled' WHERE upload_id=?", [
            row.upload_id,
          ]);
        });
      }
    }
  }
}
