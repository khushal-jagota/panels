/** Does what a command says. */
import { is_task_notice } from '../../conversation/logic/held_line.ts';
import { OWNER, CHIEF } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { read_queue } from '../../message_delivery/data/messages.ts';
import { request_recap } from '../../message_delivery/recap_request.ts';
import { current_conversation } from '../data.ts';
import type { CommandName, SendingCommand } from '../logic/commands.ts';
import type { Answer, CardServices, CardSource, PageName } from './contracts.ts';

export const page = (name: PageName, id?: string): CardSource => ({
  kind: 'page',
  page: name,
  ...(id === undefined ? {} : { id }),
});
export const waiting_messages = (sql: ReadSql, conversation_id: string) =>
  read_queue(sql, conversation_id).filter((message) => !is_task_notice(message));

export async function run_command(
  services: CardServices,
  name: Exclude<CommandName, SendingCommand>,
): Promise<Answer> {
  const { database, core, clock } = services;
  const conversation_id = database.read(current_conversation);
  if (name === 'stop') {
    if (conversation_id === null || !(await core.is_running(conversation_id)))
      return { notice: 'The Boss does not work now.' };
    await core.interrupt(conversation_id, { reason: 'explicit_interrupt', principal: OWNER });
    return { notice: 'Stopped.' };
  }
  if (name === 'waiting') {
    const waiting =
      conversation_id === null
        ? []
        : database.read((sql) => waiting_messages(sql, conversation_id));
    if (conversation_id === null || !waiting.length) return { notice: 'No message waits.' };
    return {
      open: waiting.map(({ sender_message_id }) => ({
        kind: 'held_message',
        conversation_id,
        message_id: sender_message_id!,
      })),
    };
  }
  if (name === 'update') {
    const context = { principal: OWNER, conversationId: null };
    await request_recap(core, database, clock, context, CHIEF);
    return { notice: 'I asked for a new recap. The menu shows it.' };
  }
  return { open: [page(name)] };
}
