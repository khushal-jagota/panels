/** Reads finished work from the records of Regular Staff. A model has no part in who said what. */
import { pages_of_event } from '../../conversation/message_pages/data.ts';
import { page_file_id } from '../../shared/message_pages.ts';
import { event_json } from '../../conversation/record/data/tool_results.ts';
import { actor_name } from '../../agent_identity/data.ts';
import { is_record } from '../../core/records.ts';
import { proposal_text } from './files.ts';
import { clean_record, clean_text } from '../secrets.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { conversation_event_payload_from_canonical_json } from '../../conversation/record/codec.ts';
import {
  message_content_text,
  MessageText,
  type MessageContent,
} from '../../conversation/message_content.ts';
import type { ConversationEventKind } from '../../conversation/events.ts';
import { CHIEF_ID } from '../../managers/supervisors.ts';
import { reviewerLabel, type PrincipalValue } from '../../shared/identity.ts';
import type { Ticket } from '../../tickets/contracts.ts';
import { read_ticket } from '../../tickets/data/index.ts';
import { brief_field } from '../../tickets/logic/rules/rounds.ts';
import type { StageDefinition } from '../../worker_types/contracts.ts';
import { day_bounds, local_time } from '../night.ts';
import { answered_proposal, answered_question, OpenWords, QUESTION } from './answered.ts';
import { without, type LeftOut } from './left_out.ts';
import type { Line, Said, Speaker, Work, WorkStage } from './contracts.ts';

const LONG_WAIT_SECONDS = 600;
/** So far back a day looks for what its first messages answer. */
const EARLIER_SECONDS = 7 * 86_400;
const TROUBLE_LIMIT = 60;
const TROUBLE_TEXT = 400;
const LINE_KINDS = [
  'prompt',
  'agent_message',
  'message_to_owner',
  'message_to_agent',
  'user_input_requested',
  'user_input_answered',
  'model_changed',
];

const SPEAKERS: Readonly<Record<string, Speaker>> = {
  owner: 'user',
  chief: 'boss',
  manager: 'manager',
  ticket: 'worker',
};
const OWN_NAMES: Partial<Record<Speaker, string>> = {
  boss: 'The Boss',
  manager: 'the Manager',
  worker: 'the Worker',
};
const speaker = (sender: PrincipalValue | null): Speaker =>
  SPEAKERS[sender?.kind ?? ''] ?? 'system';

function content_text(content: MessageContent): string {
  const files = content.filter((piece) => !(piece instanceof MessageText)).length;
  return [message_content_text(content), files ? `[${files} attached]` : '']
    .filter(Boolean)
    .join('\n');
}
/** A line, with the one text that it surely answers. */
export type Attachment = {
  conversation_id: string;
  stored_file_id: string;
  name: string;
  packed?: true;
  where: string;
  words: string;
  at: number;
};
interface TalkLine extends Line {
  /** Null when nobody can know the text of the proposal any more. */
  readonly proposal?: string | null;
  readonly question?: Line;
  /** The stage whose proposal is decided with this line. */
  readonly settles?: string;
  readonly reviewed_field?: string;
}
const plain_line = ({
  proposal: _,
  question: __,
  settles: ___,
  reviewed_field: _field,
  ...line
}: TalkLine): Line => line;
interface EventRow {
  readonly kind: string;
  readonly payload: string;
  readonly created_at: number;
}
type Inline = (text: string, at: number, where: string, field?: string) => void;
interface SharedFiles {
  readonly messages: Attachment[];
  readonly inline: Inline;
}
/** Files wait here until it is clear which messages the User does not want saved. */
function held_files() {
  const messages: Attachment[] = [];
  const texts: Parameters<Inline>[] = [];
  return {
    messages,
    inline: (...text: Parameters<Inline>) => void texts.push(text),
    pass(media: SharedFiles | undefined, silent: ReadonlySet<number>) {
      media?.messages.push(...messages.filter(({ at }) => !silent.has(at)));
      for (const text of texts) if (!silent.has(text[1])) media?.inline(...text);
    },
  };
}
/** The words of one conversation, without its tool steps. `own` is the agent that it belongs to. */
function conversation_lines(
  sql: ReadSql,
  conversation_id: string,
  own: Speaker,
  from = 0,
  until = Number.MAX_SAFE_INTEGER,
  attachments?: Attachment[],
  shared?: (text: string, at: number, where: string) => void,
): TalkLine[] {
  const rows = sql.all<EventRow & { sequence: number }>(
    `SELECT sequence,kind,payload,created_at FROM conversation_events
     WHERE conversation_id=? AND kind IN (${LINE_KINDS.map(() => '?').join(',')})
       AND created_at>=? AND created_at<? ORDER BY sequence`,
    [conversation_id, ...LINE_KINDS, from, until],
  );
  const questions = new Map<string, Line>();
  return rows.flatMap(({ kind, payload, sequence, created_at: at }): TalkLine[] => {
    const event = conversation_event_payload_from_canonical_json(
      kind as ConversationEventKind,
      payload,
    );
    if (
      attachments &&
      'content' in event &&
      Array.isArray(event.content) &&
      (event.kind === 'message_to_owner' ||
        (event.kind === 'prompt' && !event.system_generated && speaker(event.sender) === 'user'))
    ) {
      const where =
        (event.kind === 'prompt' ? 'From the User' : 'To the User') +
        ' in message ' +
        conversation_id +
        '/' +
        sequence;
      const words = message_content_text(event.content);
      shared?.(words, at, where);
      for (const piece of event.content as MessageContent)
        if (!(piece instanceof MessageText))
          attachments.push({
            conversation_id,
            stored_file_id: piece.stored_file_id,
            where,
            words,
            name: piece.file_name || 'image.' + piece.media_type.split('/')[1],
            at,
          });
    }
    if (event.kind === 'message_to_owner') {
      if (attachments)
        for (const place of pages_of_event(event).keys())
          attachments.push({
            conversation_id,
            stored_file_id: page_file_id({ sequence, place }),
            name: 'message.html',
            packed: true,
            where: 'To the User in message ' + conversation_id + '/' + sequence,
            words: message_content_text(event.content),
            at,
          });
    }
    switch (event.kind) {
      case 'prompt': {
        // A step text repeats a decision, and the record of the decision has it.
        if (event.system_generated) return [];
        const by = speaker(event.sender);
        const text = clean_text(content_text(event.content));
        if (by === 'system') return [];
        return by === 'user'
          ? [{ at, by, text }]
          : [{ at, by: by === own ? 'another' : by, text, about: `message to ${OWN_NAMES[own]}` }];
      }
      case 'agent_message':
        return [{ at, by: own, text: clean_text(content_text(event.content)) }];
      case 'message_to_owner':
        return [
          {
            at,
            by: own,
            text: clean_text(content_text(event.content)),
            about: 'message to the User',
            to_user: true,
          },
        ];
      case 'message_to_agent':
        return [
          {
            at,
            by: own,
            text: clean_text(content_text(event.content)),
            about: `message to ${reviewerLabel(event.recipient)}`,
          },
        ];
      case 'user_input_requested':
        return event.questions.map(({ question_id, question }) => {
          const line = {
            at,
            by: own,
            text: clean_text(question),
            about: QUESTION,
            to_user: true,
          } as const;
          questions.set(question_id, line);
          return line;
        });
      case 'user_input_answered':
        return event.answers.map(({ question_id, answers }) => ({
          at,
          by: event.answered_by ? speaker(event.answered_by) : 'unknown',
          text: clean_text(answers.join('\n')),
          about: `answer to: ${questions.get(question_id)?.text ?? 'a question'}`,
          question: questions.get(question_id),
        }));
      case 'model_changed':
        return [{ at, by: 'system', text: `The model changed to ${event.model}`, about: 'model' }];
      default:
        return [];
    }
  });
}

const work_stage = (stage: StageDefinition, has_type: boolean): WorkStage => ({
  id: stage.id,
  label: stage.label,
  version: has_type ? (stage.version ?? 1) : null,
  guidance: [stage.learned, stage.instructions].filter(Boolean).join('\n\n'),
  questions: stage.review_questions ?? [],
});
/**
 * Each proposal that the Worker filed, with the text that its event saved. For an older event, the
 * Ticket keeps the last text of a field. An edit takes away the approval, and a very old result has
 * none, so that text is not surely the filed one.
 */
function filed_lines(sql: ReadSql, ticket: Ticket): TalkLine[] {
  const rows = sql.all<EventRow>(
    `SELECT e.kind,e.payload,e.created_at FROM conversation_events e INDEXED BY conversation_event_kind JOIN ticket_conversations c USING(conversation_id)
     WHERE c.ticket_id=? AND e.kind='proposal_filed' ORDER BY e.created_at,e.rowid`,
    [ticket.id],
  );
  const filed = rows.flatMap(({ payload, created_at: at }) => {
    const event = conversation_event_payload_from_canonical_json('proposal_filed', payload);
    return event.kind === 'proposal_filed' && event.ticket_id === ticket.id ? [{ at, event }] : [];
  });
  return filed.map(({ at, event }, index) => {
    const label = event.field_label;
    const field = ticket.workflow.fields.find((one) => one.label === label)?.id ?? '';
    const approval = ticket.field_approvals[field];
    const is_last = !filed.slice(index + 1).some((later) => later.event.field_label === label);
    const now = is_last ? ticket.field_values[field] : undefined;
    const is_unsure = !approval || approval.method === 'unknown';
    const text = (event.text === undefined ? !is_unsure && now : event.text) || '';
    return {
      at,
      by: 'worker',
      text,
      about: `proposal for ${label}`,
      to_user: true,
      proposal_for: label,
      ...(text && is_unsure && now !== undefined && now !== text ? { is_changed: true } : {}),
      ...(is_last && approval?.method === 'auto_accept' ? { settles: label } : {}),
    };
  });
}
/** Each decision has the text that it read. */
function decision_lines(sql: ReadSql, ticket: Ticket): TalkLine[] {
  const rows = sql.all<{
    operation_id: string;
    actor_kind: string;
    actor_id: string;
    command_json: string;
    created_at: number;
  }>(
    `SELECT operation_id,actor_kind,actor_id,command_json,created_at FROM api_operations
     WHERE ticket_id=? AND json_extract(receipt_json,'$.outcome')='applied' ORDER BY created_at,rowid`,
    [ticket.id],
  );
  const decisions = rows.flatMap(({ command_json, ...row }) => {
    const command: unknown = JSON.parse(command_json);
    return is_record(command) && typeof command.field === 'string'
      ? [{ ...row, command, field: command.field }]
      : [];
  });
  return decisions.map(({ command, field, ...row }, index) => {
    const stage = ticket.workflow.stages.find((one) => one.gating_field === field);
    const is_sent_back = command.decision === 'send_back';
    const { sent_back } = ticket.field_approvals[field] ?? {};
    // A send back keeps its proposal in a round of its own. Older work kept only the last text.
    const has_its_text = is_sent_back
      ? sent_back?.operation_id === row.operation_id
      : !sent_back && !decisions.slice(index + 1).some((later) => later.field === field);
    return {
      at: row.created_at,
      reviewed_field: field,
      by: speaker({ kind: row.actor_kind, id: row.actor_id }),
      text: typeof command.message === 'string' ? command.message : '',
      about: `review of ${stage?.label ?? field}, ${is_sent_back ? 'sent back' : 'approved'}`,
      settles: ticket.workflow.fields.find(({ id }) => id === field)?.label ?? field,
      ...(stage ? { stage_id: stage.id } : {}),
      proposal: (has_its_text && ticket.field_values[field]) || null,
    };
  });
}
/** Steps that failed and steps that took long. The words of the Worker are in its lines. */
function troubles(sql: ReadSql, conversation_id: string): string[] {
  const steps = sql.all<{
    title: string | null;
    sequence: number;
    payload: string;
    failed: number;
    seconds: number;
  }>(
    `SELECT json_extract(s.payload,'$.title') AS title, f.sequence,f.payload,
       json_extract(f.payload,'$.tool_call_status')='failed' AS failed, f.created_at-s.created_at AS seconds
     FROM conversation_events f JOIN conversation_events s ON s.conversation_id=f.conversation_id
       AND s.kind='tool_call_started'
       AND json_extract(s.payload,'$.tool_call_id')=json_extract(f.payload,'$.tool_call_id')
     WHERE f.conversation_id=? AND f.kind='tool_call_finished'
       AND (json_extract(f.payload,'$.tool_call_status')='failed' OR f.created_at-s.created_at>?)
     ORDER BY f.sequence LIMIT ?`,
    [conversation_id, LONG_WAIT_SECONDS, TROUBLE_LIMIT],
  );
  return steps.map(({ title, sequence, payload, failed, seconds }) => {
    const detail = failed
      ? JSON.parse(event_json(sql, { conversation_id, sequence }, 'tool_call_finished', payload))
          .detail
      : null;
    const step = clean_text(title ?? 'a step').slice(0, TROUBLE_TEXT);
    const wait = seconds > LONG_WAIT_SECONDS ? `, ${Math.round(seconds / 60)} minutes` : '';
    return failed
      ? `failed (${step}${wait}): ${clean_text(detail ?? '').slice(0, TROUBLE_TEXT)}`
      : `took long (${step}${wait})`;
  });
}

function said_in(
  lines: readonly TalkLine[],
  first_model: string | null,
  stage_of: (line: Line) => WorkStage | null,
): Said[] {
  let model = first_model;
  const open = new OpenWords();
  return lines.flatMap((line, index): Said[] => {
    if (line.about === 'model') model = line.text.replace('The model changed to ', '');
    if (line.question) open.closed(line.question);
    if (line.by !== 'user') open.heard(line);
    if (line.settles) open.settled(line.settles);
    if (line.by !== 'user') return [];
    if (!line.text.trim()) return [];
    const answers =
      line.proposal !== undefined
        ? answered_proposal(line.proposal)
        : line.about
          ? answered_question(line.question)
          : open.take();
    return [
      {
        at: line.at,
        text: line.text,
        about: line.about ?? 'message',
        answers,
        next: lines.slice(index + 1).find(({ to_user, text }) => to_user && text.trim()) ?? null,
        stage: stage_of(line),
        model,
      },
    ];
  });
}

/** One finished Ticket, with each conversation that its Worker had. */
export function read_ticket_work(
  sql: ReadSql,
  ticket_id: string,
  time_zone: string,
  left_out: readonly LeftOut[],
  media?: SharedFiles,
): Work {
  const ticket = read_ticket(sql, ticket_id);
  const { workflow, worker_type, field_values } = ticket;
  const conversations = sql.all<{ conversation_id: string; model: string | null }>(
    `SELECT c.conversation_id,c.model FROM ticket_conversations t JOIN conversations c USING(conversation_id)
     WHERE t.ticket_id=? ORDER BY c.created_at`,
    [ticket_id],
  );
  const stages = clean_record(
    workflow.stages
      .filter((stage) => !stage.is_terminal)
      .map((stage) => work_stage(stage, worker_type !== null)),
  );
  const steps = sql.all<{ stage: string; opened_at: number }>(
    'SELECT stage,opened_at FROM ticket_step_attempts WHERE ticket_id=? ORDER BY opened_at',
    [ticket_id],
  );
  const stage_of = ({ at, stage_id }: Line) => {
    const id = stage_id ?? steps.findLast(({ opened_at }) => opened_at <= at)?.stage;
    return stages.find((stage) => stage.id === id) ?? null;
  };
  const shared = held_files();
  const filed = filed_lines(sql, ticket);
  const decisions = decision_lines(sql, ticket);
  for (const decision of decisions) {
    if (decision.by !== 'user' || !decision.settles) continue;
    const previous = filed.findLast(
      (line) => line.at <= decision.at && line.proposal_for === decision.settles,
    );
    const text = previous?.text || decision.proposal;
    if (text)
      shared.inline(
        text,
        decision.at,
        decision.about!,
        text === decision.proposal ? decision.reviewed_field : undefined,
      );
  }
  const all_lines: TalkLine[] = [
    ...clean_record(
      filed.map((line) => {
        return { ...line, text: proposal_text(line.text) };
      }),
    ),
    ...conversations.flatMap(({ conversation_id }) =>
      conversation_lines(
        sql,
        conversation_id,
        'worker',
        0,
        undefined,
        shared.messages,
        shared.inline,
      ),
    ),
    ...clean_record(decisions),
  ].sort((a, b) => a.at - b.at);
  const silent = new Set<number>();
  const lines = without(all_lines, left_out, silent);
  shared.pass(media, silent);
  const proposals = workflow.stages.flatMap(({ gating_field: field, label, id, version }) => {
    const text = field === null ? undefined : field_values[field];
    return text
      ? [
          clean_record({
            field: field!,
            label,
            stage: { id, version: worker_type === null ? null : (version ?? 1) },
            text: proposal_text(text),
          }),
        ]
      : [];
  });
  const row = sql.get<{ done_at: number | null; machine: string | null }>(
    `SELECT t.done_at,m.name AS machine FROM tickets t
     LEFT JOIN machines m USING(machine_id) WHERE t.id=?`,
    [ticket_id],
  )!;
  const model = ticket.employee_launch_model || conversations[0]?.model || null;
  const said = said_in(lines, model, stage_of);
  const last_said = said.at(-1)?.at ?? row.done_at ?? ticket.updated_at;
  const brief = proposals.find(({ field }) => field === brief_field(ticket));
  const models = [...new Set([model, ...said.map((one) => one.model)].filter(Boolean))];
  const effort = ticket.employee_launch_reasoning_effort;
  const blockers = sql.all<{ title: string }>(
    `SELECT t.title FROM ticket_blocks b JOIN tickets t ON t.id=b.blocking_ticket_id
     WHERE b.blocked_ticket_id=?`,
    [ticket_id],
  );
  return {
    subject: 'ticket',
    id: ticket_id,
    title: clean_text(ticket.title),
    date: local_time(new Date(last_said * 1000), time_zone).date,
    worker_type,
    brief: brief ? { text: brief.text, by: clean_text(brief_writer(sql, ticket)) } : null,
    stages,
    proposals,
    said,
    lines: lines.filter(({ text, about }) => text || about).map(plain_line),
    facts: [
      `Workflow: ${workflow.label}${worker_type === null ? ', made for this Ticket only' : ''}.`,
      `Model: ${models.join(', ') || 'the default of the agent'}. Agent: ${ticket.employee_backend}.${effort ? ` Effort: ${effort}.` : ''}`,
      ...(row.machine ? [`Machine: ${row.machine}.`] : []),
      `Supervisor: ${actor_name(sql, supervisor(ticket.manager_id))}.`,
      ...(blockers.length
        ? [`It waited for: ${blockers.map(({ title }) => title).join(', ')}.`]
        : ['It was not blocked by another Ticket.']),
    ].map(clean_text),
    troubles: conversations.flatMap(({ conversation_id }) => troubles(sql, conversation_id)),
  };
}
export const supervisor = (id: string) =>
  id === CHIEF_ID ? ({ kind: 'chief', id: 'chief' } as const) : ({ kind: 'manager', id } as const);
/** The conversation of the supervisor shows each Ticket that it made. */
function brief_writer(sql: ReadSql, ticket: Ticket): string {
  const name = actor_name(sql, supervisor(ticket.manager_id));
  const made = supervisor_conversations(sql, ticket.manager_id).some((conversation_id) =>
    sql.get(
      `SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='ticket_created'
         AND json_extract(payload,'$.ticket_id')=?`,
      [conversation_id, ticket.id],
    ),
  );
  return made ? name : `the User or an agent, for ${name}`;
}
function supervisor_conversations(sql: ReadSql, manager_id: string): string[] {
  return sql
    .all<{ conversation_id: string }>(
      `SELECT conversation_id FROM conversation_history_catalog WHERE owner_kind='manager' AND owner_id=?
       UNION SELECT conversation_id FROM agents WHERE agent_key='manager_'||? AND conversation_id IS NOT NULL`,
      [manager_id, manager_id],
    )
    .map(({ conversation_id }) => conversation_id);
}

export interface Supervisor {
  readonly id: string;
  readonly title: string;
}
/** The Boss and each Manager that the User talked to on this day, also one that is settled now. */
export function supervisors_of_day(sql: ReadSql, date: string, time_zone: string): Supervisor[] {
  const { from, until } = day_bounds(date, time_zone);
  const at_work = conversations_at_work(sql, from, until);
  return sql
    .all<Supervisor>('SELECT id,title FROM managers')
    .filter(({ id }) =>
      supervisor_conversations(sql, id).some(
        (conversation_id) =>
          at_work.has(conversation_id) &&
          has_words_or_files(sql, conversation_id, 'manager', from, until),
      ),
    );
}
/**
 * The finished Tickets that the memory knows and that the User wrote in on this day, after the end.
 * A word in the second of the end is the approval itself.
 */
export function tickets_with_later_words(sql: ReadSql, date: string, time_zone: string): string[] {
  const { from, until } = day_bounds(date, time_zone);
  const ids = [...conversations_at_work(sql, from, until)].flatMap((conversation_id) => {
    const ticket = sql.get<{ id: string; done_at: number }>(
      `SELECT t.id,t.done_at FROM tickets t JOIN ticket_conversations c ON c.ticket_id=t.id
       WHERE c.conversation_id=? AND t.done_at<? AND EXISTS
         (SELECT 1 FROM learning_work WHERE kind='ticket' AND subject_id=t.id)`,
      [conversation_id, until],
    );
    if (!ticket) return [];
    const after = Math.max(ticket.done_at + 1, from);
    return has_words_or_files(sql, conversation_id, 'worker', after, until) ? [ticket.id] : [];
  });
  return [...new Set(ids)];
}
/** A question of an agent gets its answer in a turn, so a turn or a prompt shows each one. */
function conversations_at_work(sql: ReadSql, from: number, until: number): ReadonlySet<string> {
  const rows = sql.all<{ conversation_id: string }>(
    `SELECT DISTINCT conversation_id FROM conversation_events
     WHERE kind IN ('prompt','agent_turn_started','message_to_owner','message_to_agent','agent_message') AND created_at>=? AND created_at<?`,
    [from, until],
  );
  return new Set(rows.map(({ conversation_id }) => conversation_id));
}
const has_words_or_files = (
  sql: ReadSql,
  conversation_id: string,
  own: Speaker,
  from: number,
  until: number,
): boolean => {
  const attachments: Attachment[] = [];
  return (
    conversation_lines(sql, conversation_id, own, from, until, attachments).some(
      ({ by, text, about }) => (by === 'user' || about === 'message to the User') && text.trim(),
    ) || attachments.length > 0
  );
};
export function read_day_work(
  sql: ReadSql,
  manager_id: string,
  date: string,
  time_zone: string,
  left_out: readonly LeftOut[],
  media?: SharedFiles,
): Work {
  const { from, until } = day_bounds(date, time_zone);
  const own: Speaker = manager_id === CHIEF_ID ? 'boss' : 'manager';
  const conversations = supervisor_conversations(sql, manager_id);
  // A message in the morning can answer a text of the day before.
  const shared = held_files();
  const all_lines = conversations
    .flatMap((conversation_id) =>
      conversation_lines(
        sql,
        conversation_id,
        own,
        from - EARLIER_SECONDS,
        until,
        shared.messages,
        (text, at, where) => {
          if (at >= from) shared.inline(text, at, where);
        },
      ),
    )
    .sort((a, b) => a.at - b.at);
  const silent = new Set<number>();
  const talk = without(all_lines, left_out, silent);
  shared.pass(media, silent);
  const is_today = ({ at }: { readonly at: number }) => at >= from;
  const name = clean_text(actor_name(sql, supervisor(manager_id)));
  const launch = sql.get<{ model: string; backend: string }>(
    'SELECT manager_model AS model,manager_backend AS backend FROM managers WHERE id=?',
    [manager_id],
  );
  return {
    subject: 'day',
    id: manager_id,
    title: `${name}, ${date}`,
    date,
    worker_type: null,
    brief: null,
    stages: [],
    proposals: [],
    said: said_in(talk, launch?.model || null, () => null).filter(is_today),
    lines: talk.filter((line) => is_today(line) && (line.text || line.about)).map(plain_line),
    facts: [
      `The User talked with ${name}. No stage and no guidance of a Worker is part of this.`,
      ...(launch
        ? [`Model: ${launch.model || 'the default of the agent'}. Agent: ${launch.backend}.`]
        : []),
    ],
    troubles: [],
  };
}
