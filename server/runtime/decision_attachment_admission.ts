import type { Principal } from '../core/contracts.ts';
import type { SentPiece } from '../conversation/http.ts';
import { adopt_upload_piece, upload_piece } from '../conversation/attachment_send_admission.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { CheckedAttachmentUpload } from '../conversation/attachment_uploads/contracts.ts';
import { MessageText, type MediaSize, type MessagePiece } from '../conversation/message_content.ts';

export function decision_attachment_admission(
  service: AttachmentUploadService | undefined,
  ticket_id: string,
  decision_id: string,
  sender: Principal,
  sent: readonly SentPiece[],
  checks: CheckedAttachmentUpload[],
  budget: { remaining: number },
):
  | {
      adopt: (upload_id: string, conversation_id: string, size: MediaSize | null) => MessagePiece;
    }
  | undefined {
  const refs = sent.filter(
    (piece) => piece.piece === 'attachment_upload' || piece.piece === 'video_upload',
  );
  if (!refs.length) return undefined;
  if (!service) throw new Error('Decision attachments require the upload service.');
  const by_id = new Map<string, CheckedAttachmentUpload>();
  service.database.write((tx) => {
    for (const piece of refs) {
      if (piece.piece !== 'attachment_upload' && piece.piece !== 'video_upload') continue;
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
