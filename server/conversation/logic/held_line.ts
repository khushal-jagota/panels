/** Pure rules for the next prompt from the held line. */
import type { MessageContent } from '../message_content.ts';
import { sender_labeled_message_content } from '../message_content.ts';
import type { Message } from '../runtime/contracts.ts';
import type { SelectionChange } from './run_choice.ts';

/** Older notices carry the server's admission identity and no sender principal. */
export function is_task_notice(message: Partial<Message>): boolean {
  return (
    message.internal_task_notice === true ||
    (message.system_generated === true &&
      message.sender === null &&
      message.sender_message_id?.startsWith('completed-background:') === true)
  );
}

export function user_queue_position(held: readonly Message[], index: number): number {
  return 1 + held.slice(0, index).filter((message) => !is_task_notice(message)).length;
}

export interface WaitingMessage {
  readonly content: MessageContent;
  readonly sender_label: string;
  readonly selection_change: SelectionChange | null;
}
export function leading_run_that_can_share_a_turn<T extends WaitingMessage>(
  waiting: Iterable<T>,
): readonly T[] {
  const run: T[] = [];
  for (const message of waiting) {
    if (run.length && message.selection_change !== null) break;
    run.push(message);
  }
  return run;
}
export function one_prompt_from(run: readonly WaitingMessage[]): MessageContent {
  if (run.length === 1) return run[0].content;
  return [
    ...run[0].content,
    ...run
      .slice(1)
      .flatMap((message) => sender_labeled_message_content(message.content, message.sender_label)),
  ];
}
