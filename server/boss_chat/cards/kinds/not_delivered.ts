/** A message of the User that The Boss did not get, or that nobody knows about. */
import { sender_event } from '../../../conversation/record/data/sender.ts';
import { conversation_event_payload_from_canonical_json } from '../../../conversation/record/codec.ts';
import { message_content_text } from '../../../conversation/message_content.ts';
import { is_still_uncertain } from '../../data.ts';
import { stored_files } from '../../content.ts';
import { NOT_REACHED, NOT_SURE } from '../../logic/lines.ts';
import type { CardKind, CardServices, SourceOf } from '../contracts.ts';
import { code, paragraphs } from '../logic.ts';
import type { SendAgain } from './held_message.ts';

export function not_delivered_kind(
  { database, db_path }: CardServices,
  send: SendAgain,
): CardKind<SourceOf<'not_delivered'>> {
  const content = ({ conversation_id, message_id }: SourceOf<'not_delivered'>) =>
    database.read((sql) => {
      const event = sender_event(sql, conversation_id, message_id, 'DESC');
      const payload =
        event && conversation_event_payload_from_canonical_json(event.kind, event.payload);
      return payload && 'content' in payload ? payload.content : [];
    });
  return {
    async view(source) {
      const words = message_content_text(content(source));
      return {
        text: paragraphs(source.refused ? NOT_REACHED : NOT_SURE, words && code(words)),
        files: [],
        buttons: [{ id: 'again', label: source.refused ? 'Try again' : 'Send again' }],
        link: null,
      };
    },
    result: (sql, { refused, conversation_id, message_id }) =>
      refused || is_still_uncertain(sql, conversation_id, message_id)
        ? null
        : { text: 'The Boss got this message.', final: true },
    async press(source) {
      const { conversation_id, sequence } = source;
      const said = content(source);
      await send(
        {
          text: message_content_text(said),
          files: stored_files(db_path, conversation_id, said),
        },
        { reconciles_sequence: sequence },
      );
      return { answered: 'I sent it again.' };
    },
  };
}
