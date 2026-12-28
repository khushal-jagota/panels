import { PlannerError } from '../../core/contracts.ts';
import type { OwnerSendBody } from '../../conversation/http.ts';
import { delivery_fate_json } from '../../conversation/http.ts';
import { run_owner_send } from '../../message_delivery/owner_sends.ts';
import { send_message as deliver_message } from '../../message_delivery/service.ts';
import { new_conversation_id } from '../../runtime/conversation_start.ts';
import type { ActionKind } from '../contracts.ts';

export const send_message: ActionKind = {
  fields: ['text'],
  texts: (step) => [step.text],
  check(_tx, _holder, step) {
    if (typeof step.text !== 'string' || !step.text.trim())
      throw new PlannerError('validation', 'send_message needs a text.');
  },
  async press({ services, presser, holder, action, press_id, fill }) {
    const { database, clock, conversationSystem: system } = services;
    if (!system) throw new Error('conversation system is unavailable');
    const text = fill(action.do.text as string);
    // The Manager wrote these words, so the message says that they came from its button.
    const sent = `${text}\n\n(Button: ${action.label})`;
    const body: OwnerSendBody = {
      conversation_id: null,
      // A press answers no message. Without a mark, the send ends every waiting one.
      owner_read_through_sequence: 0,
      backend_key: null,
      model: null,
      reasoning_effort: null,
      content: [{ piece: 'text', text: sent }],
      sender_label: 'owner',
      mode: 'steer',
      sender_message_id: press_id,
      sent_at_unix_milliseconds: null,
      reconciles_sequence: null,
      provided_fields: new Set(),
    };
    const target = { kind: holder.kind, id: holder.id };
    const answer = await run_owner_send(
      database,
      system,
      presser.principal,
      target,
      body,
      async (_body, recording_receipt) => {
        const delivered = await deliver_message(
          system,
          database,
          clock,
          presser,
          target,
          sent,
          body.mode,
          {
            created_conversation_id: new_conversation_id(),
            owner_read_through_sequence: body.owner_read_through_sequence,
            sender_message_id: press_id,
            recording_receipt,
          },
        );
        return {
          conversation_id: delivered.conversation_id,
          ...delivery_fate_json(delivered.fate),
        };
      },
    );
    if (answer.fate === 'refused')
      throw new PlannerError(
        'message_refused',
        typeof answer.reason === 'string' ? answer.reason : 'The message did not arrive.',
      );
    return { done: 'Sent', what: text, opens_chat: true };
  },
};
