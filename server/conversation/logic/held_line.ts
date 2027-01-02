import type { MessageContent } from '../message_content.ts';
import { MessageText, sender_labeled_message_content } from '../message_content.ts';
import type { Message } from '../runtime/contracts.ts';
import type { SelectionChange } from './run_choice.ts';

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
  readonly delivery_retry?: Message['delivery_retry'];
  readonly content: MessageContent;
  readonly sender_label: string;
  readonly selection_change: SelectionChange | null;
}
export function leading_run_that_can_share_a_turn<T extends WaitingMessage>(
  waiting: Iterable<T>,
): readonly T[] {
  const run: T[] = [];
  for (const message of waiting) {
    // A failing prompt must not take later messages through its retries.
    if (
      run.length &&
      (run[0]!.delivery_retry || message.delivery_retry || message.selection_change !== null)
    )
      break;
    run.push(message);
  }
  return run;
}
export function one_prompt_from(
  run: readonly WaitingMessage[],
  render?: (text: string, sender: string) => string,
): MessageContent {
  // The driver verifies that the composed prompt ends with the exact sender content.
  if (render)
    run = run.map((message) => ({
      ...message,
      content: message.content.map((piece) =>
        piece instanceof MessageText
          ? new MessageText({ text: render(piece.text, message.sender_label) })
          : piece,
      ),
    }));
  if (run.length === 1) return run[0].content;
  return [
    ...run[0].content,
    ...run
      .slice(1)
      .flatMap((message) => sender_labeled_message_content(message.content, message.sender_label)),
  ];
}
