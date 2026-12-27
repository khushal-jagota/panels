import type { Database } from '../core/database/contracts.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { admitMessage, principal } from '../core/authority/intake.ts';
import { is_record } from '../core/records.ts';
import { AttachmentSendAdmission } from '../conversation/attachment_send_admission.ts';
import {
  AttachmentUploadError,
  type UploadDestination,
} from '../conversation/attachment_uploads/contracts.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { SentPiece } from '../conversation/http.ts';
import { owner_message_pieces, type AttachedFile } from './owner_message_files.ts';

export { principal };
function destination(
  context: RequestContext,
  target: Principal,
  message_id: string,
): UploadDestination {
  if (['unidentified', 'agent', 'reviewer', 'subagent'].includes(target.kind))
    throw new PlannerError('validation', 'Files require a recipient.');
  if (context.principal.kind === 'unidentified')
    throw new PlannerError('agent_forbidden', 'Attachments require an identified sender.');
  admitMessage(context.principal, target);
  return {
    kind: target.kind as UploadDestination['kind'],
    id: target.id,
    expected_conversation_id: null,
    message_scope: JSON.stringify([
      context.principal.kind,
      context.principal.id,
      context.conversationId ?? null,
      message_id,
    ]),
  };
}

export async function receive_message_attachment(
  uploads: AttachmentUploadService,
  context: RequestContext,
  query: unknown,
  content_length: string | undefined,
  chunks: AsyncIterable<Uint8Array>,
): Promise<{ upload_id: string }> {
  if (
    !is_record(query) ||
    typeof query.filename !== 'string' ||
    typeof query.message_id !== 'string' ||
    !query.message_id.trim()
  )
    throw new PlannerError('validation', 'An attachment needs a filename and a message ID.');
  const byte_count = Number(content_length);
  if (!content_length || !/^\d+$/.test(content_length) || !Number.isSafeInteger(byte_count))
    throw new PlannerError('validation', 'An attachment needs its byte count.');
  const target = destination(context, principal(query), query.message_id);
  try {
    const reserved = uploads.reserve(context.principal, {
      destination: target,
      filename: query.filename,
      byte_count,
      any_size: query.any_size === 'true',
    });
    const ready = await uploads.transfer(reserved.upload_id, chunks);
    return { upload_id: ready.upload_id };
  } catch (error) {
    if (error instanceof AttachmentUploadError) throw new PlannerError('validation', error.message);
    throw error;
  }
}

function attached_file(uploads: AttachmentUploadService, upload_id: string): AttachedFile {
  try {
    return { upload_id, filename: uploads.status(upload_id).filename };
  } catch (error) {
    if (error instanceof AttachmentUploadError) throw new PlannerError('validation', error.message);
    throw error;
  }
}

export function scoped_message_attachments(
  database: Database,
  db_path: string,
  context: RequestContext,
  target: Principal,
  message: string,
  message_id: string | null,
  refs: unknown,
): AttachmentSendAdmission | null {
  if (refs === undefined) return null;
  if (!Array.isArray(refs) || !refs.length || refs.some((ref) => typeof ref !== 'string' || !ref))
    throw new PlannerError('validation', 'Attachment upload IDs must be a nonempty list.');
  if (!message_id?.trim())
    throw new PlannerError('validation', 'Attachments require a message ID.');
  const upload_ids = refs as string[];
  const uploads = new AttachmentUploadService(database, db_path);
  const pieces: SentPiece[] =
    target.kind === 'owner'
      ? owner_message_pieces(
          message,
          upload_ids.map((upload_id) => attached_file(uploads, upload_id)),
        )
      : [
          { piece: 'text', text: message },
          ...upload_ids.map((upload_id) => ({ piece: 'attachment_upload' as const, upload_id })),
        ];
  return new AttachmentSendAdmission(
    database,
    db_path,
    destination(context, target, message_id),
    pieces,
    message_id,
    target,
    context.principal,
    uploads,
  );
}
