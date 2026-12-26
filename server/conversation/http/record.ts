import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import { PUBLIC_TOOL_CALL_DETAIL_MAXIMUM_CHARACTERS } from './configuration.ts';
import { ProposalFiledEventPayload, ToolCallFinishedEventPayload } from '../events.ts';
import type { StoredConversationEvent } from '../record/contracts.ts';
import { conversation_event_payload_json_object } from '../record/codec.ts';
import { readable_tool_call_detail } from '../tool_detail.ts';

export function public_event(event: StoredConversationEvent, backend_key: BackendInstanceId) {
  const payload = conversation_event_payload_json_object(event.payload);
  if (event.payload instanceof ToolCallFinishedEventPayload) {
    const readable = readable_tool_call_detail(event.payload.detail, { backend_key });
    const carried =
      readable === null
        ? null
        : Array.from(readable).slice(0, PUBLIC_TOOL_CALL_DETAIL_MAXIMUM_CHARACTERS).join('');
    payload.detail = carried;
    if (carried !== null && readable !== null && carried.length < readable.length)
      payload.detail_capped = true;
  }
  // A whole proposal would fill the history, and its Ticket has the text.
  if (event.payload instanceof ProposalFiledEventPayload) delete payload.text;
  return {
    conversation_id: event.conversation_id,
    sequence: event.sequence,
    kind: event.kind,
    payload,
    created_at: event.created_at,
  };
}
