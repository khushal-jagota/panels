import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Talk } from '../../memory/contracts.ts';
import { subject_of_worker_step } from '../../runtime/logic/worker_step_prompt.ts';
import type { ConversationEventPayload, PromptEventPayload } from '../events.ts';
import { message_content_text } from '../message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../record/codec.ts';
import { from_owner, is_worker_step_opener } from '../views/logic/bodies.ts';
import type { DeliveryServices, Message } from './contracts.ts';
import { dispatch_note } from './messages.ts';
import type { ConversationState } from './state.ts';

/** GBrain's hook reads this many turns after a compaction. */
const TURNS = 20;

/** What the memory brings for the messages that go now, as one more message from Regular Staff. */
export async function bring_memories(
  host: Pick<DeliveryServices, 'options'>,
  state: ConversationState,
  messages: readonly Message[],
): Promise<Message | null> {
  const { bring_memories: bring, store } = host.options;
  if (bring === undefined) return null;
  try {
    const { conversation_id } = state.record;
    const memories = await bring(() => {
      const talk = store.start_admission_database.read((sql) => read_talk(sql, conversation_id));
      const now = turns_of(messages);
      // A notice of Regular Staff alone is about nothing that the memory knows.
      if (talk.moment === 'message' && now.length === 0) return null;
      const turns = [...talk.turns, ...now].slice(-TURNS);
      return turns.length === 0
        ? null
        : {
            ...talk,
            user_message: messages.some(from_owner),
            turns,
            asks_first: !host.options.acts_without_a_yes?.(
              state.record.backend_key,
              state.record.conversation_id,
            ),
          };
    });
    return (
      memories &&
      dispatch_note(messages.at(-1)!, {
        sender_message_id: `memory_pages_${randomUUID().replaceAll('-', '')}`,
        text: memories.text,
        memory_pages: memories.pages,
      })
    );
  } catch (error) {
    console.error('A message went without the memory', error);
    return null;
  }
}

type Said = Pick<PromptEventPayload, 'content' | 'sender' | 'recipient' | 'sender_label'> &
  Partial<Pick<PromptEventPayload, 'step_decisions'>>;
/** Empty for the text that Regular Staff writes itself. The guide of a step is such text. */
function words_of(said: Said): string {
  const text = message_content_text(said.content);
  const step_decisions = said.step_decisions ?? [];
  if (is_worker_step_opener({ ...said, step_decisions }))
    return [
      ...step_decisions.flatMap(({ note }) => (note === null ? [] : [note])),
      subject_of_worker_step(text),
    ].join('\n');
  return said.sender !== null || from_owner(said) ? text : '';
}
function turns_of(said: readonly Said[]): Talk['turns'] {
  return said.flatMap((item) => {
    const text = words_of(item).trim();
    return text ? [{ by: 'user', text }] : [];
  });
}

function read_talk(sql: ReadSql, conversation_id: string): Talk {
  const last = (kind: string) =>
    sql.get<{ sequence: number | null }>(
      'SELECT MAX(sequence) sequence FROM conversation_events WHERE conversation_id=? AND kind=?',
      [conversation_id, kind],
    )?.sequence ?? 0;
  const newest = (kind: 'prompt' | 'agent_message', where = '') =>
    sql
      .all<{ sequence: number; payload: string }>(
        `SELECT sequence,payload FROM conversation_events WHERE conversation_id=? AND kind=? ${where} ORDER BY sequence DESC LIMIT ${TURNS}`,
        [conversation_id, kind],
      )
      .map((row) => ({
        sequence: row.sequence,
        payload: conversation_event_payload_from_canonical_json(kind, row.payload),
      }));
  const compacted = last('context_compacted');
  const prompted = last('prompt');
  const turns = [
    ...newest('prompt', "AND json_extract(payload,'$.memory_pages') IS NULL"),
    ...newest('agent_message'),
  ]
    .sort((one, other) => one.sequence - other.sequence)
    .flatMap(({ payload }) => turn_of(payload));
  const brought = sql
    .all<{ payload: string; created_at: number }>(
      `SELECT payload,created_at FROM conversation_events WHERE conversation_id=? AND kind='prompt' AND sequence>?
       AND json_extract(payload,'$.memory_pages') IS NOT NULL ORDER BY sequence`,
      [conversation_id, compacted],
    )
    .map(({ payload, created_at }) => ({
      created_at,
      text: message_content_text(
        (conversation_event_payload_from_canonical_json('prompt', payload) as PromptEventPayload)
          .content,
      ),
    }));
  const yesterday = Date.now() / 1000 - 86_400;
  return {
    conversation_id,
    moment: prompted === 0 ? 'start' : compacted > prompted ? 'after_compaction' : 'message',
    turns,
    brought: brought.map(({ text }) => text),
    brought_today: brought.flatMap(({ text, created_at }) =>
      created_at > yesterday ? [text] : [],
    ),
  };
}
function turn_of(payload: ConversationEventPayload): Talk['turns'] {
  if (payload.kind === 'prompt') return turns_of([payload]);
  if (payload.kind !== 'agent_message') return [];
  return [{ by: 'assistant', text: message_content_text(payload.content) }];
}
