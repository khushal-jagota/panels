/** Keeps a file from a place as a file that the User adds in the app. */
import type { SentUploadPiece } from '../conversation/http.ts';
import type { UploadDestination } from '../conversation/attachment_uploads/contracts.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { OWNER } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { PlaceFile } from './place.ts';

/** The home refuses a name with a folder, a line break or more than 255 characters. */
export function plain_filename(name: string): string {
  const plain = name.replace(/[\p{Cc}/\\]+/gu, '_').trim();
  if (!plain || plain === '.' || plain === '..') return 'file';
  const characters = [...plain];
  const end = /\.[^.]{1,10}$/.exec(plain)?.[0] ?? '';
  return characters.length <= 255
    ? plain
    : characters.slice(0, 255 - [...end].length).join('') + end;
}
export async function keep_files(
  { database, db_path }: { database: Database; db_path: string },
  destination: UploadDestination,
  files: readonly PlaceFile[],
): Promise<SentUploadPiece[]> {
  if (!files.length) return [];
  const uploads = new AttachmentUploadService(database, db_path);
  const kept: SentUploadPiece[] = [];
  for (const file of files) {
    const { byte_count, bytes } = await file.load();
    const filename = plain_filename(file.name);
    const { upload_id } = uploads.reserve(OWNER, { destination, filename, byte_count });
    await uploads.transfer(upload_id, bytes);
    kept.push({ piece: 'attachment_upload', upload_id });
  }
  return kept;
}
