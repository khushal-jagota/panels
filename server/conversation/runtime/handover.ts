import { canonical_principal } from '../../agent_identity/data.ts';
import { readable_tool_call_detail } from '../tool_detail.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { unfinished_messages } from '../../message_delivery/data/moved_messages.ts';
import { read_work } from '../../work_moves/data.ts';
import { read_payload } from '../record/data/tool_results.ts';
import { MessageText, type MessageContent } from '../message_content.ts';
import type { ConversationEventKind } from '../events.ts';
import type { ConversationCoreOptions, Message } from './contracts.ts';

import { account_handover_notice } from '../record/data/model_notice.ts';
export function after_account_refusal(message: Message) {
  return message.system_generated && account_handover_notice(message);
}

export async function read_handover(
  { readers, store }: Pick<ConversationCoreOptions, 'readers' | 'store'>,
  conversation_id: string,
  retry: boolean,
): Promise<string> {
  if (!readers)
    return store.start_admission_database.read((sql) => handover(sql, conversation_id, retry));
  const body = await readers.run('conversation_handover', { conversation_id, retry }, 'long');
  return JSON.parse(body.toString());
}

type Row = { sequence: number; kind: ConversationEventKind; payload: string };
const owner =
  "kind='prompt' AND (json_extract(payload,'$.sender.kind')='owner' OR (json_extract(payload,'$.sender') IS NULL AND json_extract(payload,'$.sender_label')='owner'))";

/** Only the new program gets this text. The notebook keeps the original messages. */
export function handover(sql: ReadSql, id: string, retry = false): string {
  const who = canonical_principal(sql, id);
  const path = '/api/conversation/conversations/' + encodeURIComponent(id);
  const words = (content: MessageContent) =>
    content
      .map((piece) =>
        piece instanceof MessageText
          ? piece.text
          : [
              piece.caption,
              '[' +
                (piece.file_name ?? 'Image') +
                '](' +
                path +
                '/files/' +
                encodeURIComponent(piece.stored_file_id) +
                ')',
            ]
              .filter(Boolean)
              .join(' '),
      )
      .join('\n');
  const program =
    sql.get<{ backend_key: BackendInstanceId }>(
      'SELECT backend_key FROM conversations WHERE conversation_id=?',
      [id],
    )?.backend_key ?? null;
  const history = new Map<number, string>();
  // About 16,000 tokens of English. Never cut a User message to fit a gap.
  let room = 64000;
  let omitted = false;
  const take = (row: Row, required = false) => {
    if (history.has(row.sequence)) return true;
    const event = read_payload(
      sql,
      { conversation_id: id, sequence: row.sequence },
      row.kind,
      row.payload,
    );
    let line: string;
    switch (event.kind) {
      case 'prompt':
        if (event.system_generated) return true;
        line =
          (event.sender?.kind === 'owner' ? 'User' : event.sender_label) +
          ': ' +
          words(event.content);
        break;
      case 'message_to_owner':
      case 'message_to_agent':
      case 'agent_message':
        line = 'Agent: ' + words(event.content);
        break;
      case 'user_input_requested':
        line = event.questions
          .map((q) => 'Question ' + q.question_id + ': ' + q.question)
          .join('\n');
        break;
      case 'user_input_answered':
        line =
          'Answer (' +
          event.user_input_action +
          '): ' +
          event.answers
            .map((a) => [a.question_id, ...a.answers, words(a.attachments ?? [])].join(' '))
            .join('\n');
        break;
      case 'proposal_decided':
        line = [event.ticket_title, event.field_label, event.decision].join(' ');
        break;
      case 'command_reply':
        line = 'Command: ' + event.reply_text.slice(-1500);
        break;
      case 'tool_call_finished': {
        const outcome = readable_tool_call_detail(event.detail, { backend_key: program });
        line = 'Tool ' + event.tool_call_status + ': ' + (outcome ?? '').slice(-1500);
        break;
      }
      default:
        return true;
    }
    const text = '[' + row.sequence + '] ' + line + '\n';
    const size = Buffer.byteLength(text);
    if (!required && size > room) {
      omitted = true;
      return false;
    }
    room -= size;
    history.set(row.sequence, text);
    return true;
  };
  const select =
    'SELECT sequence,kind,payload FROM conversation_events WHERE conversation_id=? AND ';
  const first = sql.get<Row>(select + owner + ' ORDER BY sequence LIMIT 1', [id]);
  if (retry) {
    const last = sql.get<Row>(select + owner + ' ORDER BY sequence DESC LIMIT 1', [id]);
    if (last) take(last, true);
  }
  // Read whole User messages newest first, then the most recent outcomes and replies.
  const collect = (condition: string, floor = 0) => {
    let before = Number.MAX_SAFE_INTEGER;
    while (room > floor) {
      const rows = sql.all<Row>(
        select + '(' + condition + ') AND sequence<? ORDER BY sequence DESC LIMIT 32',
        [id, before],
      );
      if (!rows.every((row) => room > floor && take(row)) || rows.length < 32) break;
      before = rows.at(-1)!.sequence;
    }
  };
  collect(owner + " OR kind IN ('user_input_answered','proposal_decided')");
  if (first) take(first);
  const outcomes = "kind IN ('command_reply','tool_call_finished')";
  // Keep the latest command results even when a long series of replies fills the rest.
  collect(outcomes, room - Math.min(8000, room / 4));
  collect(
    "kind IN ('message_to_owner','agent_message','message_to_agent','prompt','user_input_requested') OR " +
      outcomes,
  );
  let record = '';
  if (who && (who.kind === 'ticket' || who.kind === 'manager' || who.kind === 'chief')) {
    const work = read_work(
      sql,
      who.kind === 'chief' ? { kind: 'chief' } : { kind: who.kind, id: who.id },
    );
    const unfinished = unfinished_messages(sql, who).filter((m) => m.conversation_id === id);
    record = JSON.stringify({
      title: work.title,
      recap: work.record.recap,
      ...('stage' in work.record ? { stage: work.record.stage } : {}),
      unfinished: unfinished.map((m) => words(m.content)),
    }).slice(0, 4000);
    if (who.kind === 'ticket')
      record +=
        '\nKeep your current folder, branch, stage and approvals. Read staff ticket show and staff ticket show --decision. Do not start the work again.';
  }
  return [
    'Continue the same chat in a fresh session. Earlier messages below are history. Later User corrections take priority. Check completed work before acting. Do not repeat external actions.',
    record,
    omitted || room <= 0
      ? 'Some history is omitted. Read missing context before acting or asking the User.'
      : '',
    "Read earlier messages with staff api GET '" +
      path +
      "/history?after=0&limit=20&message_rows=1'. Page forward by setting after to the last sequence. Open an attachment with staff file get followed by its quoted path.",
    ...[...history].sort(([a], [b]) => a - b).map(([, line]) => line),
    'End of earlier messages. The current message follows.',
  ]
    .filter(Boolean)
    .join('\n');
}
