import type { ReadSql } from '../../core/database/contracts.ts';
import { answered_pages } from '../message_pages/data.ts';
import { message_content_text } from '../message_content.ts';
import { STATUS_INLINE_BODY_BYTES } from './configuration.ts';
import type {
  ConversationViewLens,
  ConversationViewStatus,
  ViewBackgroundTask,
  ViewBodyChunk,
  ViewBodyReference,
  ViewLiveOutput,
  ViewPlanProgress,
  ViewRequestIdentity,
  ViewRestEvent,
  ViewRestTool,
} from './contracts.ts';
import { diagnostics_expired } from './omissions.ts';
import { Selection } from './data/selection.ts';
import { shown_in, turn_drawn_in, type RowRecord, type Segment } from './logic/layout.ts';
import {
  agent_message_excerpt,
  excerpt,
  owner_message_preview,
  event_has_rest_text,
} from './logic/rest.ts';
import { conversations_waiting_for_checks } from '../../github/check_waits/waiting.ts';
import { conversation_activity } from '../activity.ts';
import type { ConversationAttention, OpenQuestion } from '../contracts.ts';
import { shown_of_each_kind } from '../publication/questions.ts';
import { _body, _body_reference, _payload, encode_wire, read_turn } from './data/storage.ts';
interface LiveOutput {
  readonly runtime_epoch: string;
  output(conversation_id: string): ViewLiveOutput | null;
  read_chunk(conversation_id: string, reference: ViewBodyReference, offset: number): ViewBodyChunk;
  head_text?(conversation_id: string): string | null;
  status(conversation_id: string): readonly [number, number | null, number];
  latest_tool_id(conversation_id: string): string | null;
  progress(conversation_id: string): ViewBodyReference | null;
  waiting_for_program(conversation_id: string): boolean;
}
/** What only the memory of the server knows, as plain values that can go to a reader thread. */
export interface LiveOutputFacts {
  readonly runtime_epoch: string;
  readonly status: readonly [number, number | null, number];
  readonly output: ViewLiveOutput | null;
  /** The start of the text in `output`. */
  readonly text: string | null;
  readonly latest_tool_id: string | null;
  readonly progress: ViewBodyReference | null;
  readonly waiting_for_program?: boolean;
}
/** Take these before the database read. A later event then has a higher revision than the answer,
 * so the client accepts the update that follows. */
export function live_output_facts(
  live: LiveOutput,
  conversation_id: string,
  lens: ConversationViewLens,
): LiveOutputFacts {
  const output = lens === 'full' ? live.output(conversation_id) : null;
  return {
    runtime_epoch: live.runtime_epoch,
    status: live.status(conversation_id),
    output,
    text: output?.byte_count
      ? live.head_text
        ? live.head_text(conversation_id)
        : live.read_chunk(conversation_id, output.reference, 0).text
      : null,
    latest_tool_id: live.latest_tool_id(conversation_id),
    progress: live.progress(conversation_id),
    waiting_for_program: live.waiting_for_program(conversation_id),
  };
}
/** Apply an in-memory live-output delta onto the last durable status without re-reading SQLite. */
export function patch_live_status(
  base: ConversationViewStatus,
  live: LiveOutputFacts,
): ConversationViewStatus {
  const [revision, activity_at, waiting_messages_revision] = live.status;
  let rest = base.rest;
  if (live.text !== null && !base.stopped_without_ending) {
    const excerpt_text = agent_message_excerpt(live.text, true);
    const prev = base.rest.latest_happened;
    if (
      prev?.kind !== 'streaming_agent_message' ||
      prev.sender_label !== null ||
      prev.excerpt !== excerpt_text
    ) {
      rest = {
        ...base.rest,
        latest_happened: {
          kind: 'streaming_agent_message',
          sender_label: null,
          excerpt: excerpt_text,
        },
      };
    }
  }
  const next: ConversationViewStatus = {
    ...base,
    runtime_epoch: live.runtime_epoch,
    revision,
    activity_at_unix_milliseconds: activity_at,
    waiting_messages_revision,
    rest,
    live_output: live.output,
    live_tool_key: live.latest_tool_id,
    live_tool_progress: live.progress,
  };
  if (live.waiting_for_program) {
    next.waiting_for_program = true;
  } else {
    delete next.waiting_for_program;
  }
  return next;
}
function rest_event(sql: ReadSql, conversation_id: string, row: RowRecord): ViewRestEvent | null {
  const body = _body(sql, conversation_id, row);
  if (body.kind === 'agent_turn_started') {
    return { kind: body.kind, sender_label: null, excerpt: excerpt(body.reason) };
  }
  if (body.kind === 'prompt' || body.kind === 'agent_message') {
    const source = row.payload;
    if (
      source.kind !== 'prompt' &&
      source.kind !== 'agent_message' &&
      source.kind !== 'message_to_owner'
    ) {
      throw new Error('Message row source does not match its kind');
    }
    const words = message_content_text(source.content);
    const text = source.kind === 'prompt' ? excerpt(words) : agent_message_excerpt(words);
    if (!text) {
      return null;
    }
    return {
      kind: body.kind,
      sender_label: source.kind === 'prompt' ? source.sender_label : null,
      excerpt: text,
    };
  }
  if (body.kind === 'prompt_refused') {
    return {
      kind: 'prompt_refused',
      sender_label: body.sender_label,
      refusal_reason: body.reason,
      refusal_detail_excerpt: excerpt(body.refusal_detail ?? '') || null,
    };
  }
  if (body.kind === 'prompt_uncertain' || body.kind === 'prompt_discarded') {
    return {
      kind: body.kind,
      sender_label: body.sender_label,
      refusal_reason: null,
      refusal_detail_excerpt: null,
    };
  }
  if (body.kind === 'tool_call') {
    const encoded = Buffer.from(encode_wire(body), 'utf8');
    return {
      kind: 'tool_call',
      tool_call_id: body.tool_call_id,
      title: excerpt(body.title),
      tool_kind: body.tool_kind,
      body:
        encoded.byteLength <= STATUS_INLINE_BODY_BYTES
          ? { kind: 'inline', value: body }
          : { kind: 'deferred', reference: _body_reference(row, encoded) },
    };
  }
  if (body.kind === 'turn_ended' && body.ending !== 'completed') {
    return { ...body, error_summary: excerpt(body.error_summary ?? '') || null };
  }
  return null;
}
// Follow the task ID to its own turn. A later prompt can arrive before it ends.
function background_work(
  view: Selection,
  tasks: ViewBackgroundTask[],
  after: number | undefined,
): ConversationViewStatus['rest']['background_work'] {
  const { sql, id: conversation_id } = view;
  const ids = tasks.map((task) => task.task_id);
  let end: number | null = null;
  if (!ids.length) {
    if (after === undefined) return;
    const last = sql.get<{ task_id: string; created_at: number }>(
      `SELECT json_extract(payload,'$.task_id') AS task_id,created_at
       FROM conversation_events
       WHERE conversation_id=? AND sequence>? AND kind='background_task_ended'
       ORDER BY sequence DESC LIMIT 1`,
      [conversation_id, after],
    );
    if (!last) return;
    ids.push(last.task_id);
    end = last.created_at;
  }
  const start = sql.get<{ sequence: number }>(
    `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='background_task_started'
    AND json_extract(payload,'$.task_id') IN (SELECT value FROM json_each(?)) ORDER BY sequence DESC LIMIT 1`,
    [conversation_id, JSON.stringify(ids)],
  );
  if (!start) return;
  const sequence = view.task_start(start.sequence);
  const segment = view.at(sequence);
  const turn = segment?.turn;
  if (!turn || segment.rows.get(sequence)?.turn_key !== turn.key) return;
  return {
    key: turn.key,
    started_at_unix_milliseconds: turn.started_at_milliseconds,
    duration_seconds:
      end === null
        ? null
        : Math.max(0, Math.floor((end * 1000 - turn.started_at_milliseconds) / 1000)),
    hidden_in_focus: !turn_drawn_in(segment, 'focus'),
  };
}

export function read_status(
  sql: ReadSql,
  conversation_id: string,
  lens: ConversationViewLens,
  live: LiveOutputFacts,
  options: {
    running: boolean | null;
    /** What the conversation published. Absent means that nothing waits and nothing failed. */
    attention?: ConversationAttention;
  },
  view = new Selection(sql, conversation_id),
): ConversationViewStatus {
  const { running, attention } = options;
  let newest: Segment | undefined,
    head: Segment | undefined,
    full: RowRecord | undefined,
    focus: RowRecord | undefined,
    boundary: RowRecord | undefined;
  for (const segment of view.recent(lens)) {
    newest ??= segment;
    if (!head && segment.turn && (lens === 'full' || segment.turn.focus_head)) head = segment;
    for (const row of [...segment.rows.values()].reverse()) {
      if (!boundary && ['prompt', 'agent_turn_started', 'turn_ended'].includes(row.row_kind))
        boundary = row;
      if ((!full || !focus) && event_has_rest_text(row.payload)) {
        full ??= row;
        if (shown_in(row.effect, lens)) focus ??= row;
      }
    }
    if (head && boundary && (lens === 'full' ? full : focus)) break;
  }
  const happened = lens === 'full' ? full : focus;
  const turn_key = newest?.turn && !newest.turn.ending_sequence ? newest.turn.key : null;
  const stopped = running === false && turn_key !== null;
  const latest_turn = head?.turn ? read_turn(head.turn, lens, head.turn.key, { stopped }) : null;
  let latest_happened: ViewRestEvent | null = happened
    ? rest_event(sql, conversation_id, happened)
    : null;
  if (stopped) {
    latest_happened = { kind: 'turn_stopped' };
  }
  if (live.text !== null && !stopped) {
    latest_happened = {
      kind: 'streaming_agent_message',
      sender_label: null,
      excerpt: agent_message_excerpt(live.text, true),
    };
  }
  let latest_tool: ViewRestTool | null = null;
  if (head?.turn) {
    const tool = [...head.rows.values()].findLast(
      (r) => r.turn_key === head.turn?.key && r.row_kind === 'tool_call',
    );
    if (tool && (tool === full || tool === focus || tool.turn_key === turn_key)) {
      const found = rest_event(sql, conversation_id, tool);
      latest_tool = found?.kind === 'tool_call' ? found : null;
    }
  }
  const waiting = shown_of_each_kind(running ? attention : undefined);
  const request = (question: OpenQuestion | null): ViewRequestIdentity | null =>
    question && {
      kind: question.kind,
      request_id: question.request_id,
      row_key: `e${question.sequence}`,
      source_sequence: question.sequence,
    };
  const permission = request(waiting.permission);
  const user_input = request(waiting.user_input);
  const ask = permission ? _payload(sql, conversation_id, permission.source_sequence) : null;
  const permission_title =
    ask?.kind === 'permission_asked' ? excerpt(ask.title) || excerpt(ask.detail ?? '') : null;
  let plan_reference: ViewBodyReference | null = null;
  let progress: ViewPlanProgress = {
    total_count: 0,
    completed_count: 0,
    current_position: null,
    current_text_excerpt: null,
    has_unfinished_entry: false,
  };
  const plan = sql.get<{ sequence: number }>(
    "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='plan_updated' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  if (plan) {
    const source = _payload(sql, conversation_id, plan.sequence);
    if (source.kind === 'plan_updated') {
      const { entries } = source;
      const current = entries.findIndex((e) => e.status === 'in_progress');
      progress = {
        total_count: entries.length,
        completed_count: entries.filter((e) => e.status === 'completed').length,
        current_position: current < 0 ? null : current + 1,
        current_text_excerpt: current < 0 ? null : excerpt(entries[current].text),
        has_unfinished_entry: entries.some((e) => e.status !== 'completed'),
      };
      plan_reference = {
        body_id: `plan:${plan.sequence}`,
        version: String(plan.sequence),
        byte_count: Buffer.byteLength(encode_wire({ entries })),
        media_type: 'application/json',
      };
    }
  }
  const owner_message = sql.get<{ sequence: number }>(
    "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='message_to_owner' AND json_extract(payload,'$.recipient.kind')='owner' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  const message = owner_message ? _payload(sql, conversation_id, owner_message.sequence) : null;
  const failed = attention?.last_turn_failed ?? false;
  const background_tasks = sql.all<ViewBackgroundTask>(
    'SELECT task_id,task_description FROM conversation_background_tasks WHERE conversation_id=? ORDER BY rowid',
    [conversation_id],
  );
  const work =
    running === false
      ? background_work(
          view,
          background_tasks,
          boundary?.row_kind === 'turn_ended' && boundary.sequence < view.latest
            ? boundary.sequence
            : undefined,
        )
      : undefined;
  const waiting_for_checks = conversations_waiting_for_checks(sql, [conversation_id]).size > 0;
  const [revision, activity_at, waiting_messages_revision] = live.status;
  return {
    runtime_epoch: live.runtime_epoch,
    revision,
    activity_at_unix_milliseconds: activity_at,
    waiting_messages_revision,
    rest: {
      latest_happened,
      latest_turn,
      ...(work && { background_work: work }),
      latest_tool,
      permission_title_excerpt: permission_title,
      latest_owner_message_sequence: owner_message?.sequence ?? 0,
      latest_owner_message_preview:
        message?.kind === 'message_to_owner'
          ? owner_message_preview(message_content_text(message.content))
          : null,
      last_boundary_failed: failed,
      plan_progress: progress,
    },
    authority: running === null ? 'unknown' : 'current',
    activity:
      running === null
        ? null
        : conversation_activity({
            turn_running: running,
            open_ask: permission !== null || user_input !== null,
            turn_starting:
              sql.get(
                "SELECT 1 FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='turn' AND status='intent' LIMIT 1",
                [conversation_id],
              ) !== undefined,
            live_background_task: background_tasks.length > 0,
            waiting_for_checks,
            last_turn_failed: failed,
          }),
    diagnostics_expired: diagnostics_expired(sql, conversation_id),
    turn_key,
    turn_running: running,
    stopped_without_ending: stopped,
    background_tasks,
    waiting_for_checks,
    ...(live.waiting_for_program ? { waiting_for_program: true as const } : {}),
    pending_permission: permission,
    pending_user_input: user_input,
    plan: plan_reference,
    live_output: live.output,
    live_tool_key: live.latest_tool_id,
    live_tool_progress: live.progress,
    answered_pages: answered_pages(sql, conversation_id),
  };
}
