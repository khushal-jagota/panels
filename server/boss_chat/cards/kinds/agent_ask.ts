/** An Allow or a question from the program of an agent. */
import { randomUUID } from 'node:crypto';
import { AttachmentUploadService } from '../../../conversation/attachment_uploads/service.ts';
import { UserInputAnswer } from '../../../conversation/events.ts';
import type {
  ConversationEventKind,
  PermissionAnsweredEventPayload,
  UserInputAnsweredEventPayload,
} from '../../../conversation/events.ts';
import { keep_answer_attachments } from '../../../conversation/http/user_input.ts';
import { current_attention } from '../../../conversation/publication/attention.ts';
import { read_question } from '../../../conversation/publication/questions.ts';
import { conversation_event_payload_from_canonical_json } from '../../../conversation/record/codec.ts';
import { mutable_conversation } from '../../../conversation/routes.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { sessionAnswer, visible } from '../../../shared/connection_answers.ts';
import type { PendingAsk } from '../../../shared/navigation.ts';
import { keep_files } from '../../files.ts';
import type { CardButton, CardField, FieldValue, FormValues, Pressed } from '../../place.ts';
import { asker } from '../asker.ts';
import {
  DECLINE,
  NOT_WAITING,
  type CardKind,
  type CardServices,
  type SourceOf,
} from '../contracts.ts';
import { code, is_empty, paragraphs } from '../logic.ts';

type AskSource = SourceOf<'permission' | 'user_input'>;
type Permission = Extract<PendingAsk, { kind: 'permission' }>;
type Questions = Extract<PendingAsk, { kind: 'user_input' }>;
const NOT_TAKEN = {
  notice: 'The agent did not take this answer. It does not wait for it any more.',
};

export function agent_asks(services: CardServices): CardKind<AskSource> {
  const { database, db_path, core, origin } = services;

  function read(sql: ReadSql, { kind, conversation_id, request_id }: AskSource) {
    const open = current_attention(sql, [conversation_id]).get(conversation_id)?.open_questions;
    const asked = open?.find((ask) => ask.kind === kind && ask.request_id === request_id);
    return asked && read_question(sql, conversation_id, asked);
  }
  /** An answer names its question, and the stored answers have no order. */
  function asked_questions(sql: ReadSql, { conversation_id, request_id }: AskSource): string[] {
    const row = sql.get<{ payload: string }>(
      `SELECT payload FROM conversation_events INDEXED BY conversation_event_kind
        WHERE conversation_id=? AND kind='user_input_requested'
        AND json_extract(payload,'$.request_id')=? ORDER BY sequence DESC LIMIT 1`,
      [conversation_id, request_id],
    );
    const asked =
      row && conversation_event_payload_from_canonical_json('user_input_requested', row.payload);
    return asked?.kind === 'user_input_requested'
      ? asked.questions.map(({ question_id }) => question_id)
      : [];
  }
  function answered(sql: ReadSql, { kind, conversation_id, request_id }: AskSource) {
    const [event, key] =
      kind === 'permission'
        ? (['permission_answered', 'ask_id'] as const)
        : (['user_input_answered', 'request_id'] as const);
    const row = sql.get<{ kind: ConversationEventKind; payload: string }>(
      `SELECT kind,payload FROM conversation_events INDEXED BY conversation_event_kind
        WHERE conversation_id=? AND kind=? AND json_extract(payload,'$.${key}')=?
        AND json_extract(payload,'$.fate') IS NOT 'refused' ORDER BY sequence DESC LIMIT 1`,
      [conversation_id, event, request_id],
    );
    return row && conversation_event_payload_from_canonical_json(row.kind, row.payload);
  }
  /** The question is closed from here until the agent took the answer. */
  const is_on_its_way = (sql: ReadSql, { conversation_id, request_id }: AskSource) =>
    sql.get(
      `SELECT 1 FROM conversation_lifecycle_facts
        WHERE conversation_id=? AND kind='request' AND identity=? AND status='answering'`,
      [conversation_id, request_id],
    ) !== undefined;
  async function answer(
    source: AskSource,
    questions: Questions,
    values: FormValues,
  ): Promise<Pressed> {
    const { conversation_id, request_id } = source;
    if (questions.questions.some((_, index) => is_empty(values[`q${index}`])))
      return { notice: 'Answer each question first.' };
    const operation_id = randomUUID();
    const answers: UserInputAnswer[] = [];
    const uploads = new Map<string, Awaited<ReturnType<typeof keep_files>>>();
    for (const [index, question] of questions.questions.entries()) {
      const { question_id } = question;
      const value = values[`q${index}`]!;
      answers.push(new UserInputAnswer({ question_id, answers: given(question, value) }));
      const destination = {
        kind: 'conversation' as const,
        id: conversation_id,
        expected_conversation_id: conversation_id,
      };
      uploads.set(question_id, await keep_files(services, destination, value.files));
    }
    const attached = await keep_answer_attachments(
      conversation_id,
      request_id,
      operation_id,
      answers,
      uploads,
      OWNER,
      new AttachmentUploadService(database, db_path),
    );
    try {
      const fate = await core.answer_user_input(
        conversation_id,
        request_id,
        attached.answers,
        operation_id,
        OWNER,
      );
      attached.finish(fate === 'refused' ? 'refused' : 'accepted');
      return fate === 'refused' ? NOT_TAKEN : 'done';
    } catch (error) {
      attached.finish('uncertain');
      throw error;
    }
  }

  return {
    async view(source) {
      return database.read((sql) => {
        const who = asker(sql, source.conversation_id, origin);
        const ask = read(sql, source);
        const card = { files: [], link: null };
        if (ask?.kind === 'permission')
          return { ...card, text: permission_text(who, ask), buttons: permission_buttons(ask) };
        if (ask?.kind === 'user_input')
          return { ...card, text: question_text(who, ask), buttons: question_buttons(ask) };
        throw new Error('The question does not wait any more');
      });
    },
    result(sql, source) {
      const payload = answered(sql, source);
      if (payload?.kind === 'permission_answered')
        return { text: permission_result(sql, source, payload), final: true };
      if (payload?.kind === 'user_input_answered')
        return { text: question_result(payload, asked_questions(sql, source)), final: true };
      return read(sql, source) || is_on_its_way(sql, source) ? null : NOT_WAITING;
    },
    async press(source, button_id, values) {
      const { conversation_id, request_id } = source;
      const ask = database.read((sql) => read(sql, source));
      if (!ask) return NOT_TAKEN;
      mutable_conversation({ record: { database } }, conversation_id);
      if (ask.kind === 'permission') {
        const option = ask.options[Number(button_id.slice(1))]!;
        const fate = await core.answer_permission_ask(
          conversation_id,
          request_id,
          option.option_id,
          randomUUID(),
        );
        return fate === 'refused' ? NOT_TAKEN : 'done';
      }
      if (ask.kind !== 'user_input') return NOT_TAKEN;
      if (button_id === DECLINE.id) {
        const fate = await core.decline_user_input(conversation_id, request_id, randomUUID());
        return fate === 'refused' ? NOT_TAKEN : 'done';
      }
      if (button_id !== 'answer')
        return answer(source, ask, { q0: { chosen: [button_id], words: '', files: [] } });
      if (values) return answer(source, ask, values);
      return {
        form: { title: 'Your answer', submit: 'Send', fields: ask.questions.map(question_field) },
      };
    },
  };
}

/** `Bash` gives JSON here, and other tools give plain text. */
function readable(detail: string): string {
  try {
    const parsed: unknown = JSON.parse(detail);
    return typeof parsed === 'object' ? JSON.stringify(parsed, null, 2) : detail;
  } catch {
    return detail;
  }
}
const permission_text = (who: string, ask: Permission): string =>
  paragraphs(
    [`**${visible(ask.title)}**`, ask.reason && visible(ask.reason), who]
      .filter(Boolean)
      .join('\n'),
    ask.detail?.trim() && code(visible(readable(ask.detail))),
  );
const is_no = ({ option_kind }: { option_kind: string }) => option_kind.startsWith('reject');
const permission_buttons = ({ options }: Permission): CardButton[] =>
  options
    .map((option, index): CardButton & { rank: number } => ({
      id: `o${index}`,
      label: option.label,
      ...(option.option_kind === 'allow_once' ? { look: 'yes' } : is_no(option) && { look: 'no' }),
      rank: option.option_kind === 'allow_once' ? 0 : is_no(option) ? 2 : 1,
    }))
    .sort((one, other) => one.rank - other.rank)
    .map(({ rank: _, ...button }) => button);
function permission_result(
  sql: ReadSql,
  { conversation_id, request_id }: AskSource,
  { option_id, answered_by }: PermissionAnsweredEventPayload,
): string {
  if (answered_by === 'dangerous_mode') return 'Dangerous mode answered this.';
  if (answered_by === 'time_limit') return 'The time for an answer ended. The agent got a no.';
  const row = sql.get<{ payload: string }>(
    `SELECT payload FROM conversation_events INDEXED BY conversation_event_kind
      WHERE conversation_id=? AND kind='permission_asked' AND json_extract(payload,'$.ask_id')=?
      ORDER BY sequence DESC LIMIT 1`,
    [conversation_id, request_id],
  );
  const asked =
    row && conversation_event_payload_from_canonical_json('permission_asked', row.payload);
  const option =
    asked?.kind === 'permission_asked' &&
    asked.options.find((offered) => offered.option_id === option_id);
  const label = option ? option.label : option_id;
  return sessionAnswer(label) ?? `You answered: ${label}`;
}

type Question = Questions['questions'][number];
const takes_words = (question: Question) => question.allow_other || !question.options.length;
const question_text = (who: string, { questions }: Questions): string =>
  paragraphs(
    `**${questions.length === 1 ? 'A question' : `${questions.length} questions`}** ${who}`,
    ...questions.map((question) =>
      paragraphs(
        `**${visible(question.question)}**`,
        question.options
          .map(
            ({ label, description }) =>
              `- ${visible(label)}${description ? `: ${visible(description)}` : ''}`,
          )
          .join('\n'),
      ),
    ),
  );
function question_buttons({ questions, can_decline }: Questions): CardButton[] {
  const [only] = questions.length === 1 ? questions : [];
  const direct = only && !only.multi_select ? only.options : [];
  return [
    ...direct.map(({ label }, index) => ({ id: `o${index}`, label })),
    ...(!direct.length || takes_words(only!)
      ? [{ id: 'answer', label: direct.length ? 'Own words' : 'Answer' }]
      : []),
    ...(can_decline ? [DECLINE] : []),
  ];
}
const question_field = (question: Question, index: number): CardField => ({
  id: `q${index}`,
  label: question.question,
  choices: question.options.map(({ label }, option) => ({ id: `o${option}`, label })),
  several: question.multi_select,
  words: takes_words(question),
  files: takes_words(question) && !question.text_only,
  optional: false,
});
/** Own words take the place of one choice, and stand beside several, as in the app. */
function given(question: Question, { chosen, words }: FieldValue): string[] {
  const labels = chosen.map((id) => question.options[Number(id.slice(1))]!.label);
  const own = words.trim();
  if (!own) return labels;
  return question.multi_select ? [...labels, own] : [own];
}
function question_result(
  { user_input_action, answers, answered_by }: UserInputAnsweredEventPayload,
  asked: readonly string[],
): string {
  if (user_input_action === 'decline') return 'You declined.';
  const place = ({ question_id }: { question_id: string }) => asked.indexOf(question_id);
  const lines = [...answers]
    .sort((one, other) => place(one) - place(other))
    .map(({ answers: values, attachments = [] }) => {
      const count = attachments?.length ?? 0;
      return [...values, ...(count ? [count === 1 ? '1 file' : `${count} files`] : [])].join(', ');
    });
  const by_the_user = !answered_by || answered_by.kind === 'owner';
  return `${by_the_user ? 'You answered' : 'Answered'}: ${lines.join('\n')}`;
}
