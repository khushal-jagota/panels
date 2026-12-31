/** A message of a Worker or a Manager that asks the User something. */
import { randomUUID } from 'node:crypto';
import { canonical_principal } from '../../../agent_identity/data.ts';
import type { MessageContent } from '../../../conversation/message_content.ts';
import { message_content_text } from '../../../conversation/message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../../../conversation/record/codec.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { OwnerSendTarget } from '../../../message_delivery/owner_sends.ts';
import { waitingMessages } from '../../../navigation/data/derivation_helpers.ts';
import { may_hold_pages, message_pages } from '../../../shared/message_pages.ts';
import { message_content } from '../../content.ts';
import { send_words } from '../../send.ts';
import { asker } from '../asker.ts';
import type { CardKind, CardServices, SourceOf } from '../contracts.ts';
import { is_empty, live_line, paragraphs, words_form } from '../logic.ts';

type MessageSource = SourceOf<'message'>;
function content_of(sql: ReadSql, { conversation_id, sequence }: MessageSource): MessageContent {
  const { payload } = sql.get<{ payload: string }>(
    'SELECT payload FROM conversation_events WHERE conversation_id=? AND sequence=?',
    [conversation_id, sequence],
  )!;
  const message = conversation_event_payload_from_canonical_json('message_to_owner', payload);
  return message.kind === 'message_to_owner' ? message.content : [];
}
/** A question mark in its words, or a page. The app shows each other message. */
export function asks_the_user(sql: ReadSql, source: MessageSource): boolean {
  const text = message_content_text(content_of(sql, source));
  const words = text
    .replace(/^(`{3,}|~{3,})[^]*?^\1[`~]*[ \t]*$/gm, '')
    .replace(/`[^`\n]*`|\]\([^)\s]*\)|https?:\/\/\S+/g, '');
  return /[?？؟]/.test(words) || (may_hold_pages(text) && message_pages([text]).length > 0);
}

export function message_kind(services: CardServices, place_id: string): CardKind<MessageSource> {
  const { database, core, clock, origin } = services;
  return {
    async view(source) {
      const { conversation_id } = source;
      const { who, content } = database.read((sql) => ({
        who: asker(sql, conversation_id, origin),
        content: content_of(sql, source),
      }));
      const { text, files, live } = await message_content(services, conversation_id, content);
      return {
        text: paragraphs(`**Message** ${who}`, text, live && live_line(null)),
        files,
        buttons: [
          { id: 'reply', label: 'Reply', look: 'yes' },
          { id: 'read', label: 'Mark read' },
        ],
        link: null,
      };
    },
    result: (sql, { conversation_id, sequence }) =>
      waitingMessages(sql, conversation_id).some((message) => message.sequence === sequence)
        ? null
        : { text: 'You are done with this message.', final: true },
    async press({ conversation_id, sequence }, button_id, values) {
      if (button_id === 'read') {
        await core.options.store.advance_owner_read_through_sequence(conversation_id, 0, [
          sequence,
        ]);
        return { answered: 'Marked as read.' };
      }
      if (!values) return { form: words_form('Reply', 'Send') };
      const { note } = values;
      if (!note || is_empty(note)) return { notice: 'Write some words, or add a file.' };
      const who = database.read((sql) => canonical_principal(sql, conversation_id));
      await send_words(services, {
        id: `${place_id}:reply:${randomUUID()}`,
        text: note.words,
        files: note.files,
        written_at: clock.nowUnix(),
        to: who as OwnerSendTarget,
        conversation_id,
        mode: 'steer',
        read_through: 0,
        finishes: [sequence],
      });
      return { answered: `You replied:\n\n${note.words}`.trim() };
    },
  };
}
