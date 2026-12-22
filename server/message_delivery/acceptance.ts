import { Deferred } from '../core/deferred.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import type { NativeMessageOperation, PromptQueueReason } from '../conversation/contracts.ts';

export interface AcceptanceAnswer<Answer, Delivered> {
  readonly sender_id?: string;
  readonly submission_id: string;
  readonly in_admission?: NativeMessageOperation['in_admission'];
  readonly accepted: (conversation_id: string | null, queue_reason?: PromptQueueReason) => Answer;
  readonly before_acceptance: (delivered: Delivered) => Answer;
  readonly failure_label: string;
}

export function answer_at_acceptance<Answer, Delivered>(
  deliver: (recording_receipt: NativeMessageOperation) => Promise<Delivered>,
  answer: AcceptanceAnswer<Answer, Delivered>,
): Promise<Answer> {
  const accepted = new Deferred<Answer>();
  let conversation_id: string | null = null;
  let queue_reason: PromptQueueReason | undefined;
  const delivery = deliver({
    sender_id: answer.sender_id ?? '',
    submission_id: answer.submission_id,
    in_admission: (transaction, id, reason) => {
      answer.in_admission?.(transaction, id, reason);
      conversation_id = id;
      queue_reason = reason;
    },
    admitted: () => {
      if (!accepted.settled) accepted.resolve(answer.accepted(conversation_id, queue_reason));
    },
  });
  void delivery.catch((error) => {
    if (!accepted.settled) accepted.reject(error);
    else console.error(answer.failure_label, error);
  });
  return Promise.race([accepted.promise, delivery.then(answer.before_acceptance)]);
}
