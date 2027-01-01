/** A message of the User that waits until The Boss can take it. */
import { randomUUID } from 'node:crypto';
import { message_content_text } from '../../../conversation/message_content.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { stored_files } from '../../content.ts';
import type { PlaceMessage } from '../../place.ts';
import { waiting_messages } from '../commands.ts';
import type { CardKind, CardServices, SourceOf } from '../contracts.ts';
import { code, paragraphs } from '../logic.ts';

export type SendAgain = (
  message: Pick<PlaceMessage, 'text' | 'files'>,
  options?: { mode?: 'queue' | 'steer'; reconciles_sequence?: number },
) => Promise<void>;
const GONE = { notice: 'This message does not wait any more.' };

export function held_message_kind(
  { database, db_path, core }: CardServices,
  send: SendAgain,
): CardKind<SourceOf<'held_message'>> {
  const read = (sql: ReadSql, { conversation_id, message_id }: SourceOf<'held_message'>) =>
    waiting_messages(sql, conversation_id).find((one) => one.sender_message_id === message_id);
  return {
    async view(source) {
      const { conversation_id } = source;
      const held = database.read((sql) => read(sql, source));
      const { backend_key } = core.options.store.read_conversation(conversation_id)!;
      const steers =
        core.supports_active_steering(backend_key) && (await core.is_running(conversation_id));
      const files = held ? stored_files(db_path, conversation_id, held.content) : [];
      return {
        text: paragraphs(
          '**This message waits**',
          held && code(message_content_text(held.content)),
          files.length > 0 && `Files: ${files.map(({ name }) => name).join(', ')}`,
        ),
        files: [],
        buttons: [
          ...(steers ? [{ id: 'steer', label: 'Steer' }] : []),
          { id: 'send_now', label: 'Send now', look: 'yes' },
          { id: 'edit', label: 'Edit' },
          { id: 'remove', label: 'Remove', look: 'no' },
        ],
        link: null,
      };
    },
    result: (sql, source) => (read(sql, source) ? null : { text: GONE.notice, final: true }),
    async press(source, button_id, values) {
      const { conversation_id, message_id } = source;
      const held = database.read((sql) => read(sql, source));
      if (!held) return GONE;
      if (button_id === 'remove') {
        const removed = await core.discard_held_prompt(conversation_id, message_id);
        return removed ? { answered: 'Removed.' } : GONE;
      }
      if (button_id === 'edit') {
        const words = message_content_text(held.content);
        if (!values)
          return {
            form: {
              title: 'Edit the message',
              submit: 'Send',
              fields: [
                {
                  id: 'text',
                  label: 'Your message',
                  choices: [],
                  several: false,
                  words: true,
                  files: false,
                  optional: true,
                  initial: words,
                },
              ],
            },
          };
        const files = stored_files(db_path, conversation_id, held.content);
        if (!(await core.discard_held_prompt(conversation_id, message_id, true, randomUUID())))
          return GONE;
        await send({ text: values.text!.words, files }, { mode: 'queue' });
        return { answered: `Changed to:\n\n${code(values.text!.words)}` };
      }
      const mode = button_id === 'steer' ? 'steer' : 'send_now';
      const fate = await core.promote_held_prompt(conversation_id, message_id, mode, {
        reason: 'held_prompt_promotion',
        principal: OWNER,
      });
      return fate === null ? GONE : { answered: 'Sent.' };
    },
  };
}
