/** A card of Connections: an action, a script, a command, a sub-agent, a sign-in or a changed permission. */
import { connection_card } from '../../../connections/waiting.ts';
import {
  cardAnswers,
  cardParts,
  visible,
  type CardAnswer,
} from '../../../shared/connection_answers.ts';
import type { ConnectionCardRowBody } from '../../../shared/conversationView.ts';
import { personal_reply } from '../../../shared/message_replies.ts';
import type { CardButton } from '../../place.ts';
import { asker, asker_url } from '../asker.ts';
import {
  DECLINE,
  NOT_WAITING,
  type CardKind,
  type CardServices,
  type SourceOf,
} from '../contracts.ts';
import { code, NOT_DELIVERED, paragraphs, RETRY } from '../logic.ts';

const UNDO: CardButton = { id: 'undo', label: 'Undo' };

export function connection_card_kind({
  database,
  origin,
  connections,
}: CardServices): CardKind<SourceOf<'connection_card'>> {
  return {
    async view({ id, conversation_id }) {
      return database.read((sql) => {
        const body = connection_card(sql, id)!;
        const needs_the_app = body.card.type === 'sign_in' || body.card.type === 'cloud_setup';
        return {
          text: card_text(asker(sql, conversation_id, origin), body, origin),
          files: [],
          buttons: buttons_of(body),
          link:
            needs_the_app && origin
              ? {
                  label: body.card.type === 'sign_in' ? 'Connect in the app' : 'Set up in the app',
                  url: asker_url(sql, conversation_id, origin),
                }
              : null,
        };
      });
    },
    result(sql, { id }) {
      const body = connection_card(sql, id);
      if (!body) return NOT_WAITING;
      const { card, words, state, delivery } = body;
      if (words.settled === null) return null;
      // A card that was allowed can still say later what came of it.
      const goes_on =
        card.type === 'action' &&
        state.includes('allowed') &&
        (card.done_by === 'agent'
          ? !card.used
          : card.outcome === null || card.outcome === 'running');
      const result = paragraphs(
        words.settled,
        words.detail && !words.settled.includes(words.detail) && words.detail,
      );
      if (delivery?.status === 'refused')
        return {
          text: paragraphs(result, NOT_DELIVERED),
          final: false,
          buttons: [RETRY],
        };
      return { text: result, final: !goes_on && delivery?.status !== 'pending' };
    },
    async press({ id }, button_id) {
      if (button_id === RETRY.id) await connections.cards.retry_delivery(id);
      else if (button_id === UNDO.id) await connections.permissions.undo(id);
      else await connections.permissions.answer(id, button_id as CardAnswer);
      return 'done';
    },
  };
}
function buttons_of(body: ConnectionCardRowBody): CardButton[] {
  const { type } = body.card;
  if (type === 'permission_change') return [UNDO];
  if (type === 'sign_in' || type === 'cloud_setup') return [{ ...DECLINE, label: 'No' }];
  return cardAnswers(body).map(({ value, label }, index) => ({
    id: value,
    label,
    ...(value === 'decline' ? { look: 'no' } : index === 0 && { look: 'yes' }),
  }));
}
function card_text(who: string, body: ConnectionCardRowBody, origin: string | null): string {
  const { card, words } = body;
  const heading = [`**${words.title}**`, words.line, who].filter(Boolean).join('\n');
  if (card.type === 'action' && personal_reply(card)) {
    const reply = JSON.parse(card.input) as Record<string, string>;
    const file =
      reply.fileId && `${reply.format === 'photo' ? 'Photo' : 'File'}: ${reply.filename}`;
    return paragraphs(
      heading,
      reply.message &&
        code(visible(`${reply.author || reply.name || reply.to}: ${reply.original}`)),
      file &&
        (origin
          ? `[${visible(file)}](${origin}/files/connections/${reply.fileId})`
          : visible(file)),
      reply.reply && code(visible('You: ' + reply.reply)),
    );
  }
  const lines = (words.parts ?? cardParts(card)).map(
    (part) =>
      part.code ??
      part.strong ??
      (part.row !== undefined
        ? `${part.row}: ${part.v}`
        : `\n${part.label ? part.label + ':\n' : ''}${part.text}`),
  );
  return paragraphs(heading, lines.length > 0 && code(lines.join('\n')));
}
