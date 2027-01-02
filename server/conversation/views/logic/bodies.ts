import { with_words } from '../../../connections/waiting.ts';
import { account_handover_notice } from '../../record/data/model_notice.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { readable_tool_call_detail, tool_preview } from '../../tool_detail.ts';
import { launches_subagent } from '../../recognized_tool_calls.ts';
import type { Principal } from '../../../core/contracts.ts';
import {
  WORKER_STEP_SENDER_LABEL,
  type ConversationEventPayload,
  type PromptEventPayload,
  type StepDecision,
} from '../../events.ts';
import type { MessageContent } from '../../message_content.ts';
import {
  MessageFile,
  MessageImage,
  MessageText,
  media_size_entries,
} from '../../message_content.ts';
import {
  SENT_AFTER_ROW_LIMIT_MILLISECONDS,
  SENT_BEFORE_ROW_LIMIT_MILLISECONDS,
  TOOL_DETAIL_CHARACTERS,
} from '../configuration.ts';
import type {
  AskDeadReason,
  PermissionRowBody,
  UserInputRowBody,
  ViewMessagePiece,
  ViewRowBody,
  ViewWorkerStepOpener,
} from '../contracts.ts';
export function content_pieces(content: MessageContent): ViewMessagePiece[] {
  return content.map((piece) => {
    if (piece instanceof MessageText) {
      return { piece: 'text', text: piece.text };
    }
    if (piece instanceof MessageImage) {
      return {
        piece: 'image',
        stored_file_id: piece.stored_file_id,
        media_type: piece.media_type,
        file_name: piece.file_name,
        ...(piece.caption && { caption: piece.caption }),
        ...media_size_entries(piece.media_size),
      };
    }
    if (piece instanceof MessageFile) {
      return {
        piece: 'file',
        stored_file_id: piece.stored_file_id,
        media_type: piece.media_type,
        file_name: piece.file_name,
        byte_count: piece.byte_count,
        ...(piece.caption && { caption: piece.caption }),
        ...media_size_entries(piece.media_size),
      };
    }
    throw new Error('message content contains an unknown piece');
  });
}
export function sent_at_milliseconds(payload: PromptEventPayload, created_at: number): number {
  const written = created_at * 1000;
  const minted = payload.sent_at_unix_milliseconds;
  if (minted === null) {
    return written;
  }
  const difference = minted - written;
  if (
    difference < -SENT_BEFORE_ROW_LIMIT_MILLISECONDS ||
    difference > SENT_AFTER_ROW_LIMIT_MILLISECONDS
  ) {
    return written;
  }
  return minted;
}
/** Whether a decision is one that Focus shows: the owner's, with a note or files. */
function decision_in_focus(decision: StepDecision): boolean {
  return (
    decision.decided_by.kind === 'owner' &&
    (decision.note !== null || decision.attachment_count > 0)
  );
}
type StepOpenerRecord = Pick<
  PromptEventPayload,
  'content' | 'sender' | 'sender_label' | 'step_decisions'
>;
export function is_worker_step_opener(payload: StepOpenerRecord): boolean {
  return payload.sender === null && payload.sender_label === WORKER_STEP_SENDER_LABEL;
}
function opener_words(payload: StepOpenerRecord): string {
  return content_pieces(payload.content)
    .flatMap((piece) => (piece.piece === 'text' ? [piece.text] : []))
    .join('');
}
function decisions_prefix(payload: StepOpenerRecord): string {
  return payload.step_decisions.map((decision) => decision.worker_text + '\n\n').join('');
}
/**
 * The decisions an opener shows. Its words start with each decision's words and a blank line.
 * An opener whose words do not start that way shows none, and is all brief.
 */
function shown_decisions(payload: StepOpenerRecord): readonly StepDecision[] {
  return opener_words(payload).startsWith(decisions_prefix(payload)) ? payload.step_decisions : [];
}
/** The owner's own message, including one recorded before prompts carried their sender. */
export function from_owner(payload: {
  sender: Principal | null;
  recipient: Principal | null;
  sender_label: string;
}) {
  return (
    payload.sender?.kind === 'owner' ||
    (payload.sender === null && payload.recipient === null && payload.sender_label === 'owner')
  );
}
/**
 * Whether Focus shows this event. Focus is what the person said and decided, what was said to
 * them, what needs them, and the work that runs beside the turn: background tasks and subagents.
 * Messages between agents, steps, working notes, Worker briefs, Regular Staff' own system prompts and
 * thread changes stay in Full. The page query and the live tail use this rule for every client.
 */
export function in_focus(payload: ConversationEventPayload, subagent = false): boolean {
  switch (payload.kind) {
    case 'prompt':
      // A Worker step opener shows in Focus for the owner's decisions with a note.
      if (is_worker_step_opener(payload)) return shown_decisions(payload).some(decision_in_focus);
      return from_owner(payload);
    case 'prompt_delivery_refused':
    case 'prompt_delivery_uncertain':
      // A Worker step that did not reach the Worker needs a restart, so Focus shows it.
      return (
        account_handover_notice(payload) || is_worker_step_opener(payload) || from_owner(payload)
      );
    case 'prompt_discarded':
      return from_owner(payload);
    case 'message_to_owner':
      return payload.recipient.kind === 'owner';
    case 'turn_ended':
      return payload.ending !== 'completed';
    case 'tool_call_started':
      return subagent;
    case 'agent_turn_started':
      // Claude's task handback opens a real reply turn. The reason is the
      // same outcome already drawn on the task, including in older history.
      return !/^Background task ".*" (completed|failed|stopped|killed)$/s.test(payload.reason);
    case 'background_task_started':
    case 'background_task_ended':
    case 'command_reply':
    case 'system_notice':
    case 'safety_check_refused':
    case 'ticket_created':
    case 'manager_created':
    case 'manager_setup':
    case 'package_drafted':
    case 'proposal_filed':
    case 'credential_request':
    case 'connection_card':
    case 'permission_asked':
    case 'permission_answered':
    case 'user_input_requested':
    case 'user_input_answered':
    case 'user_input_failed':
      return true;
    default:
      return false;
  }
}
function from_agent(payload: { sender: Principal | null }) {
  return payload.sender !== null && payload.sender.kind !== 'owner';
}
/**
 * Whether Team shows this event. Team is Focus with the messages between this agent and other
 * agents, memory updates, and the decisions this agent made. Decisions it received keep Focus's rule.
 */
export function in_team(payload: ConversationEventPayload, subagent = false): boolean {
  switch (payload.kind) {
    case 'prompt':
      if (payload.memory_pages !== null) return true;
      if (is_worker_step_opener(payload)) return in_focus(payload);
      return from_owner(payload) || from_agent(payload);
    case 'prompt_delivery_refused':
    case 'prompt_delivery_uncertain':
      return in_focus(payload) || from_agent(payload);
    case 'prompt_discarded':
      return from_owner(payload) || from_agent(payload);
    case 'message_to_agent':
    case 'proposal_decided':
      return true;
    default:
      return in_focus(payload, subagent);
  }
}
/**
 * Whether a turn's opening row lets Focus show the turn and its "Worked for" line. This is
 * the rule Focus used for opening rows before agent messages and decisions had their own
 * rules, kept so that those rules move no turn line: any message from a person or an agent.
 */
export function opens_focus_turn(payload: ConversationEventPayload | undefined): boolean {
  if (payload?.kind === 'prompt')
    return (
      payload.sender !== null || (payload.recipient === null && payload.sender_label === 'owner')
    );
  return payload?.kind === 'agent_turn_started' && in_focus(payload);
}
/**
 * An opener's decisions and the brief after them. Its pictures and files belong to the
 * decisions, in order, by each one's count. An opener recorded before decisions were recorded
 * is all brief, with all its files.
 */
function worker_step_opener(source: StepOpenerRecord): ViewWorkerStepOpener {
  const shown = shown_decisions(source);
  const words = opener_words(source);
  const files = content_pieces(source.content).filter((piece) => piece.piece !== 'text');
  const decisions = shown.map((decision) => ({
    decision: decision.decision,
    field_label: decision.field_label,
    decided_by: decision.decided_by,
    decided_by_label: decision.decided_by_label,
    note: decision.note,
    attachments: files.splice(0, decision.attachment_count),
    in_focus: decision_in_focus(decision),
  }));
  return {
    decisions,
    brief: shown.length ? words.slice(decisions_prefix(source).length) : words,
    brief_attachments: files,
  };
}
export interface RowBodyOptions {
  created_at: number;
  settlement?: ConversationEventPayload | null;
  settlement_sequence?: number | null;
  dead_reason?: AskDeadReason | null;
  full_tool_detail?: boolean;
  backend_key?: BackendInstanceId | null;
}
export function row_body(
  source: ConversationEventPayload,
  options: RowBodyOptions,
): ViewRowBody | null {
  const {
    created_at,
    settlement = null,
    settlement_sequence = null,
    dead_reason = null,
    full_tool_detail = false,
    backend_key = null,
  } = options;
  switch (source.kind) {
    case 'credential_request':
      return settlement?.kind === 'credential_request' ? settlement.request : source.request;
    case 'connection_card': {
      const body = settlement?.kind === 'connection_card' ? settlement.card : source.card;
      return body.words.parts ? body : with_words(body);
    }
    case 'agent_turn_started':
      return { kind: source.kind, reason: source.reason };
    case 'background_task_started':
      return {
        kind: source.kind,
        task_id: source.task_id,
        task_description: source.task_description,
        task_status: settlement?.kind === 'background_task_ended' ? settlement.task_status : null,
        launches_subagent: launches_subagent(source, backend_key),
      };
    case 'background_task_ended':
      return {
        kind: source.kind,
        task_id: source.task_id,
        task_description: source.task_description,
        task_status: source.task_status,
      };
    case 'prompt':
      return {
        kind: 'prompt',
        content: content_pieces(source.content),
        sender_label: source.sender_label,
        sender: source.sender,
        mode: source.mode,
        sent_at_unix_milliseconds: sent_at_milliseconds(source, created_at),
        ...(is_worker_step_opener(source) ? { worker_step: worker_step_opener(source) } : {}),
        ...(source.memory_pages === null ? {} : { memory_pages: source.memory_pages }),
      };
    case 'prompt_delivery_refused':
      return {
        kind: 'prompt_refused',
        content: content_pieces(source.content),
        sender_label: source.sender_label,
        sender: source.sender,
        reason: source.refusal_reason,
        ...(source.requested_mode === null ? {} : { requested_mode: source.requested_mode }),
        refusal_detail: source.refusal_detail,
        ...(source.refusal_code === undefined ? {} : { refusal_code: source.refusal_code }),
        ...(source.saved_session_missing ? { saved_session_missing: true as const } : {}),
        ...(is_worker_step_opener(source) ? { worker_step: worker_step_opener(source) } : {}),
      };
    case 'prompt_delivery_uncertain':
      return {
        kind: 'prompt_uncertain',
        content: content_pieces(source.content),
        sender_label: source.sender_label,
        sender: source.sender,
        ...(is_worker_step_opener(source) ? { worker_step: worker_step_opener(source) } : {}),
      };
    case 'prompt_discarded':
      return {
        kind: 'prompt_discarded',
        content: content_pieces(source.content),
        sender_label: source.sender_label,
        sender: source.sender,
      };
    case 'agent_message':
    case 'message_to_owner':
      return {
        kind: 'agent_message',
        content: content_pieces(source.content),
        to_owner: source.kind === 'message_to_owner',
      };
    case 'message_to_agent':
      return {
        kind: 'message_to_agent',
        content: content_pieces(source.content),
        recipient: source.recipient,
        delivery_failure: source.delivery_failure,
      };
    case 'tool_call_started':
    case 'tool_call_finished': {
      const start = source.kind === 'tool_call_started' ? source : null;
      const finish =
        settlement?.kind === 'tool_call_finished'
          ? settlement
          : source.kind === 'tool_call_finished'
            ? source
            : null;
      const finished_detail =
        finish === null ? null : readable_tool_call_detail(finish.detail, { backend_key });
      const detail = finished_detail ?? start?.detail ?? null;
      const preview =
        finish !== null && detail !== null && !full_tool_detail
          ? tool_preview(detail, TOOL_DETAIL_CHARACTERS)
          : detail;
      return {
        kind: 'tool_call',
        tool_call_id: source.tool_call_id,
        title: start?.title ?? source.tool_call_id,
        tool_kind: start?.tool_kind ?? 'other',
        detail: preview,
        started_detail: start?.detail ?? null,
        capped_detail_sequence: preview !== detail ? settlement_sequence : null,
        status: finish?.tool_call_status ?? 'running',
        launches_subagent: start !== null && launches_subagent(start, backend_key),
      };
    }
    case 'permission_asked': {
      const answer = settlement?.kind === 'permission_answered' ? settlement : null;
      const body = {
        kind: 'permission_ask',
        ask_id: source.ask_id,
        title: source.title,
        detail: source.detail,
        reason: source.reason,
        options: source.options.map((option) => ({ ...option })),
        state: answer !== null ? 'answered' : dead_reason !== null ? 'dead' : 'live',
        dead_reason: answer !== null ? null : dead_reason,
        answered_option_label:
          answer === null
            ? null
            : ([...source.options, ...source.withheld_options].find(
                (option) => option.option_id === answer.option_id,
              )?.label ?? answer.option_id),
      } as PermissionRowBody;
      if (answer?.answer_id) {
        body.answer_fate =
          answer.fate === 'saved' ? (dead_reason !== null ? 'unconfirmed' : 'saved') : 'applied';
      }
      if (answer?.answered_by === 'dangerous_mode') body.answered_by_dangerous_mode = true;
      if (answer?.answered_by === 'time_limit') body.answered_by_time_limit = true;
      return body;
    }
    case 'user_input_requested':
    case 'user_input_failed': {
      // A decline settles with the same answered event, tagged `decline`. The tag, not an
      // empty answer list, tells the two apart.
      const settled = settlement?.kind === 'user_input_answered' ? settlement : null;
      const answer = settled !== null && settled.user_input_action !== 'decline' ? settled : null;
      const declined = settled !== null && settled.user_input_action === 'decline' ? settled : null;
      const failure =
        settlement?.kind === 'user_input_failed'
          ? settlement
          : source.kind === 'user_input_failed'
            ? source
            : null;
      const body = {
        kind: 'user_input',
        request_id: source.request_id,
        ...(source.kind === 'user_input_requested' && source.can_decline
          ? { can_decline: true }
          : {}),
        questions:
          source.kind === 'user_input_requested'
            ? source.questions.map((question) => ({
                ...question,
                options: question.options.map((option) => ({ ...option })),
              }))
            : [],
        state:
          answer !== null
            ? 'answered'
            : declined !== null
              ? 'declined'
              : failure !== null
                ? 'failed'
                : dead_reason !== null
                  ? 'dead'
                  : 'live',
        dead_reason: answer !== null || declined !== null || failure !== null ? null : dead_reason,
        answers:
          answer === null
            ? null
            : answer.answers.map((value) => ({
                question_id: value.question_id,
                answers: [...value.answers],
                ...(value.attachments?.length
                  ? {
                      attachments: content_pieces(value.attachments).filter(
                        (piece) => piece.piece !== 'text',
                      ),
                    }
                  : {}),
              })),
        failure_detail: failure?.detail ?? null,
      } as UserInputRowBody;
      // A decline keeps a distinct applied/saved/unconfirmed fate, like an ordinary answer.
      if (settled?.answer_id) {
        body.answer_fate =
          settled.fate === 'saved' ? (dead_reason !== null ? 'unconfirmed' : 'saved') : 'applied';
      }
      return body;
    }
    case 'model_changed':
      return {
        kind: 'model_changed',
        model: source.model,
        reasoning_effort: source.reasoning_effort,
      };
    case 'token_usage':
      return {
        kind: 'token_usage',
        input_tokens: source.input_tokens,
        output_tokens: source.output_tokens,
        cached_input_tokens: source.cached_input_tokens,
        cost_usd: source.cost_usd,
      };
    case 'context_compacted':
      return { kind: 'context_compacted' };
    case 'safety_check_refused':
      return {
        kind: 'safety_check_refused',
        tool_call_id: source.tool_call_id,
        tool_name: source.tool_name,
        reason: source.reason,
      };
    case 'command_reply':
      return { kind: 'command_reply', reply_text: source.reply_text };
    case 'system_notice':
      return { kind: 'system_notice', notice_text: source.notice_text };
    case 'ticket_created':
      return { kind: source.kind, ticket_id: source.ticket_id, title: source.title };
    case 'manager_created':
    case 'manager_setup':
    case 'package_drafted':
      return { kind: source.kind, manager_id: source.manager_id, title: source.title };
    case 'proposal_filed':
      return {
        kind: source.kind,
        ticket_id: source.ticket_id,
        ticket_title: source.ticket_title,
        field_label: source.field_label,
        ...(source.text ? { text: source.text } : {}),
      };
    case 'proposal_decided':
      return {
        kind: source.kind,
        ticket_id: source.ticket_id,
        ticket_title: source.ticket_title,
        field_label: source.field_label,
        decision: source.decision,
      };
    case 'turn_ended':
      return {
        kind: 'turn_ended',
        ending: source.ending,
        error_summary: source.error_summary,
        ...(source.limited_model ? { limited_model: source.limited_model } : {}),
        automatic_compaction_result: source.automatic_compaction_result,
        ...(source.saved_session_missing ? { saved_session_missing: true as const } : {}),
      };
    default:
      return null;
  }
}
