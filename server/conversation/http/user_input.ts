import type { Principal } from '../../core/contracts.ts';
import { HttpError } from '../../core/http/errors.ts';
import { canonical_principal } from '../../agent_identity/data.ts';
import { adopt_upload_piece } from '../attachment_send_admission.ts';
import type { AttachmentUploadService } from '../attachment_uploads/service.ts';
import type { CheckedAttachmentUpload } from '../attachment_uploads/contracts.ts';
import { Fields } from './intake.ts';
import {
  refuse_inline_files,
  sent_upload_piece,
  sent_upload_size,
  type SentUploadPiece,
} from '../http.ts';
import { MAX_CONVERSATION_IMAGE_BYTES } from '../file_validation.ts';
import { UserInputAnswer } from '../events.ts';
import type { MessageImage, MessageFile } from '../message_content.ts';

export type SentAnswerAttachment = SentUploadPiece;

export function answer_attachments(value: unknown, question_id: string): SentAnswerAttachment[] {
  refuse_inline_files(value);
  const outer = new Fields({ attachments: value }, ['body', 'answers', question_id]);
  if (!Array.isArray(value)) {
    outer.issue('list_type', ['attachments'], 'Input should be a valid list', value);
    outer.finish();
    return [];
  }
  const pieces: SentAnswerAttachment[] = [];
  for (const [index, value_piece] of value.entries()) {
    const fields = new Fields(value_piece, ['body', 'answers', question_id, 'attachments', index]);
    fields.choice('piece', ['attachment_upload']);
    fields.text('upload_id');
    fields.extras(['piece', 'upload_id', 'width', 'height']);
    fields.finish();
    const upload = sent_upload_piece(value_piece);
    if (upload === null)
      throw new HttpError(422, 'Width and height must both be whole pixels from 1 to 100000.');
    pieces.push(upload);
  }
  return pieces;
}

export async function keep_answer_attachments(
  conversation_id: string,
  request_id: string,
  operation_id: string | null,
  answers: readonly UserInputAnswer[],
  uploads: ReadonlyMap<string, SentAnswerAttachment[]>,
  sender: Principal,
  service: AttachmentUploadService,
): Promise<{
  answers: UserInputAnswer[];
  finish: (outcome: 'accepted' | 'refused' | 'uncertain') => void;
}> {
  const ordered = [...answers].sort((left, right) =>
    left.question_id.localeCompare(right.question_id),
  );
  const sent = ordered.flatMap((answer) => uploads.get(answer.question_id) ?? []);
  if (!sent.length) return { answers: [...answers], finish: () => {} };
  const checked = new Map<string, CheckedAttachmentUpload>();
  if (!operation_id)
    throw new HttpError(422, 'Uploaded answers require a stable operation identity.');
  service.database.write((tx) => {
    const owner =
      canonical_principal(tx, conversation_id) ??
      (tx.get<{ ticket_id: string }>(
        'SELECT ticket_id FROM ticket_conversations WHERE conversation_id=?',
        [conversation_id],
      )
        ? {
            kind: 'ticket',
            id: tx.get<{ ticket_id: string }>(
              'SELECT ticket_id FROM ticket_conversations WHERE conversation_id=?',
              [conversation_id],
            )!.ticket_id,
          }
        : null);
    for (const piece of sent) {
      if (checked.has(piece.upload_id))
        throw new HttpError(422, 'An upload can appear only once in an answer.');
      const status = service.status(piece.upload_id, tx);
      const destination = status.destination;
      if (
        !(destination.kind === 'conversation' && destination.id === conversation_id) &&
        !(owner && owner.kind === destination.kind && owner.id === destination.id)
      )
        throw new HttpError(409, 'The upload belongs to a different destination.');
      checked.set(
        piece.upload_id,
        service.preflight(
          sender,
          piece.upload_id,
          { ...destination, expected_conversation_id: conversation_id },
          JSON.stringify(['answer', request_id, operation_id]),
          tx,
        ),
      );
    }
  });
  const finish = (outcome: 'accepted' | 'refused' | 'uncertain') => {
    for (const value of checked.values()) service.finish(value, outcome);
  };
  const budget = { remaining: MAX_CONVERSATION_IMAGE_BYTES };
  const content = sent.map((piece) =>
    adopt_upload_piece(
      service,
      checked.get(piece.upload_id)!,
      conversation_id,
      budget,
      sent_upload_size(piece),
    ),
  );
  let offset = 0;
  const by_id = new Map<string, (MessageImage | MessageFile)[]>();
  for (const answer of ordered) {
    const count = uploads.get(answer.question_id)?.length ?? 0;
    by_id.set(answer.question_id, content.slice(offset, offset + count));
    offset += count;
  }
  return {
    answers: answers.map(
      (answer) => new UserInputAnswer({ ...answer, attachments: by_id.get(answer.question_id) }),
    ),
    finish,
  };
}
