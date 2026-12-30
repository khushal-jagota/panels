import { markdown_text } from '../../../core/markdown_text.ts';
import { may_hold_pages, words_of_message } from '../../../shared/message_pages.ts';
import { open_html_start } from '../../../tickets/logic/proposal_parts/content.ts';
import type { ConversationEventPayload } from '../../events.ts';
import { message_content_text } from '../../message_content.ts';
import { OWNER_MESSAGE_PREVIEW_CHARACTERS, REST_EXCERPT_CHARACTERS } from '../configuration.ts';
export function excerpt(text: string): string {
  const first = markdown_text(text.split('\n', 1)[0]!, true).trim();
  const characters = Array.from(first);
  if (characters.length <= REST_EXCERPT_CHARACTERS) {
    return first;
  }
  return (
    characters
      .slice(0, REST_EXCERPT_CHARACTERS - 1)
      .join('')
      .trimEnd() + '…'
  );
}
/** The same for a message of an agent, which can start with HTML. */
export function agent_message_excerpt(text: string, growing = false): string {
  if (!may_hold_pages(text.split('\n', 1)[0]!)) return excerpt(text);
  return excerpt(words_of_message(growing ? text.slice(0, open_html_start(text)) : text));
}
export function owner_message_preview(text: string): string | null {
  const trimmed = markdown_text(words_of_message(text), true).trim();
  if (!trimmed) {
    return null;
  }
  const characters = Array.from(trimmed);
  if (characters.length <= OWNER_MESSAGE_PREVIEW_CHARACTERS) {
    return trimmed;
  }
  return (
    characters
      .slice(0, OWNER_MESSAGE_PREVIEW_CHARACTERS - 1)
      .join('')
      .trimEnd() + '…'
  );
}
export function event_has_rest_text(payload: ConversationEventPayload): boolean {
  switch (payload.kind) {
    case 'agent_turn_started':
      return Boolean(payload.reason.split('\n', 1)[0]!.trim());
    case 'prompt':
    case 'agent_message':
    case 'message_to_owner':
      return Boolean(message_content_text(payload.content).split('\n', 1)[0]!.trim());
    case 'turn_ended':
      return payload.ending !== 'completed';
    case 'prompt_delivery_refused':
    case 'prompt_delivery_uncertain':
    case 'prompt_discarded':
    case 'tool_call_started':
    case 'tool_call_finished':
      return true;
    default:
      return false;
  }
}
