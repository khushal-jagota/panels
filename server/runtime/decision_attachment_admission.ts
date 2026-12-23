import type { Principal } from '../core/contracts.ts';
import {
  known_safe_file_media_type,
  validated_image_media_type,
} from '../conversation/file_validation.ts';
import type { SentUploadPiece } from '../conversation/http.ts';
import type { ConversationMessageFiles } from '../conversation/message_files.ts';
import { adopt_upload_piece, upload_piece } from '../conversation/attachment_send_admission.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { CheckedAttachmentUpload } from '../conversation/attachment_uploads/contracts.ts';
import {
  MessageFile,
  MessageImage,
  media_size_from,
  MessageText,
  type MediaSize,
  type MessagePiece,
} from '../conversation/message_content.ts';

// Saved decisions can still hold file bytes when a replacement Worker reads the note.
export type SavedDecisionAttachment =
  | (Omit<SentUploadPiece, 'piece'> & { piece: 'attachment_upload' | 'video_upload' })
  | { piece: 'image'; data: string; file_name?: string | null }
  | { piece: 'file'; data: string; file_name: string };

export async function decision_attachments_content(
  files: ConversationMessageFiles,
  conversation_id: string,
  sender_message_id: string,
  service: AttachmentUploadService | undefined,
  ticket_id: string,
  decision_id: string,
  sender: Principal,
  sent: readonly SavedDecisionAttachment[],
  checks: CheckedAttachmentUpload[],
  budget: { remaining: number },
): Promise<MessagePiece[]> {
  const admission = decision_attachment_admission(
    service,
    ticket_id,
    decision_id,
    sender,
    sent,
    checks,
    budget,
  );
  const content: MessagePiece[] = [];
  for (const [piece_index, piece] of sent.entries()) {
    if ('upload_id' in piece) {
      content.push(admission!.adopt(piece.upload_id, conversation_id, media_size_from(piece)));
      continue;
    }
    const bytes = Buffer.from(piece.data, 'base64');
    const kept = await files.keep(conversation_id, bytes, {
      media_type:
        piece.piece === 'image'
          ? validated_image_media_type(bytes)
          : known_safe_file_media_type(piece.file_name),
      sender_message_id,
      piece_index,
    });
    const fields = {
      stored_file_id: kept.stored_file_id,
      media_type: kept.media_type,
    };
    content.push(
      piece.piece === 'image'
        ? new MessageImage({
            ...fields,
            file_name: piece.file_name,
            media_size: media_size_from(piece),
          })
        : new MessageFile({ ...fields, file_name: piece.file_name, byte_count: kept.byte_count }),
    );
  }
  return content;
}

function decision_attachment_admission(
  service: AttachmentUploadService | undefined,
  ticket_id: string,
  decision_id: string,
  sender: Principal,
  sent: readonly SavedDecisionAttachment[],
  checks: CheckedAttachmentUpload[],
  budget: { remaining: number },
):
  | {
      adopt: (upload_id: string, conversation_id: string, size: MediaSize | null) => MessagePiece;
    }
  | undefined {
  const refs = sent.filter((piece) => 'upload_id' in piece);
  if (!refs.length) return undefined;
  if (!service) throw new Error('Decision attachments require the upload service.');
  const by_id = new Map<string, CheckedAttachmentUpload>();
  service.database.write((tx) => {
    for (const piece of refs) {
      const status = service.status(piece.upload_id, tx);
      if (status.destination.kind !== 'ticket' || status.destination.id !== ticket_id)
        throw new Error('The upload belongs to another Ticket.');
      const checked = service.preflight(
        sender,
        piece.upload_id,
        status.destination,
        'decision-upload:' + decision_id,
        tx,
      );
      by_id.set(piece.upload_id, checked);
      checks.push(checked);
    }
  });
  return {
    adopt: (upload_id, conversation_id, size) => {
      const checked = by_id.get(upload_id)!;
      if (!checked.conversation_id || checked.conversation_id === conversation_id)
        return adopt_upload_piece(service, checked, conversation_id, budget, size);
      const kept = service.copy_decision_file(checked, conversation_id);
      const { filename } = service.status(upload_id);
      return kept
        ? upload_piece(kept, filename, budget, size)
        : new MessageText({
            text: '\nThe file ' + JSON.stringify(filename) + ' from the decision is missing.',
          });
    },
  };
}
