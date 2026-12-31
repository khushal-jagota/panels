/** A card of Connections: an action, a script, a command, a sub-agent, a sign-in or a changed permission. */
import { connection_cards } from '../../../connections/cards/data.ts';
import {
  cardAnswers,
  requestLines,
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
        const body = connection_cards.read(sql, id);
        const needs_the_app = body.card.type === 'sign_in' || body.card.type === 'cloud_setup';
        return {
          text: card_text(asker(sql, conversation_id, origin), body, origin),
          files: [],
          buttons: buttons_of(body),
          link:
            needs_the_app && origin
              ? {
                  label: body.card.type === 'sign_in' ? 'Sign in in the app' : 'Set up in the app',
                  url: asker_url(sql, conversation_id, origin),
                }
              : null,
        };
      });
    },
    result(sql, { id }) {
      const row = sql.get('SELECT 1 FROM connection_cards WHERE card_id=?', [id]);
      if (!row) return NOT_WAITING;
      const { card, words, state, delivery } = connection_cards.read(sql, id);
      if (words.settled === null) return null;
      // A card that was allowed can still say later what came of it.
      const goes_on =
        card.type === 'action' &&
        state.includes('allowed') &&
        (card.done_by === 'agent'
          ? !card.used
          : card.outcome === null || card.outcome === 'running');
      if (delivery?.status === 'refused')
        return {
          text: paragraphs(words.settled, NOT_DELIVERED),
          final: false,
          buttons: [RETRY],
        };
      return { text: words.settled, final: !goes_on && delivery?.status !== 'pending' };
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
  if (type === 'sign_in' || type === 'cloud_setup') return [DECLINE];
  return cardAnswers(body).map(({ value, label }, index) => ({
    id: value,
    label,
    ...(value === 'decline' ? { look: 'no' } : index === 0 && { look: 'yes' }),
  }));
}
function card_text(who: string, body: ConnectionCardRowBody, origin: string | null): string {
  const { card, words } = body;
  const kind =
    card.type === 'permission_change'
      ? '**Permissions changed**'
      : card.type === 'sign_in' || card.type === 'cloud_setup'
        ? `**${words.title}**`
        : '**Allow this?**';
  return paragraphs(
    `${kind} ${who}`,
    kind.includes(words.title) || card.type === 'permission_change' ? null : visible(words.title),
    words.line && visible(words.line),
    card.type === 'sign_in' && visible(card.reason),
    card.type === 'subagent_ask'
      ? card.detail && code(visible(card.detail))
      : words.detail && visible(words.detail),
    card.type === 'command' && code(visible(card.text)),
    card.type === 'action' && action_text(card, origin),
  );
}
function action_text(
  card: Extract<ConnectionCardRowBody['card'], { type: 'action' }>,
  origin: string | null,
): string {
  if (!personal_reply(card)) {
    const lines = requestLines(card.input);
    return lines.length
      ? code(lines.map(({ name, value }) => `${name}: ${value}`).join('\n'))
      : 'This tool gets no data.';
  }
  const reply = JSON.parse(card.input) as Record<string, string>;
  const file = reply.fileId && `${reply.format === 'photo' ? 'Photo' : 'File'}: ${reply.filename}`;
  return paragraphs(
    `From: ${visible(reply.from ?? '')}\nTo: ${[reply.name !== reply.to && reply.name, reply.to]
      .filter(Boolean)
      .map((part) => visible(String(part)))
      .join(' ')}`,
    reply.message &&
      `In reply to ${visible(reply.author ?? '')}:\n${code(visible(reply.original ?? ''))}`,
    file &&
      (origin ? `[${visible(file)}](${origin}/files/connections/${reply.fileId})` : visible(file)),
    reply.reply && code(visible(reply.reply)),
  );
}
