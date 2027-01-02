/** Backend news from the machine, serialized behind accepted prompt and steer receipts. */
import { account_name_to_show } from '../../agent_accounts/index.ts';
import { doubt_unproven_steers } from './interrupted_steers.ts';
import {
  AgentTurnStarted,
  BackendStreamEnded,
  BackgroundTaskEnded,
  BackgroundTaskStarted,
  ComposerCatalogReported,
  NativeTimersReported,
  SystemNoticeReported,
  PermissionAskRaised,
  TurnEnded,
  UserInputRequested,
  VendorSessionCursorRebound,
  AgentMessageDelta,
  ModelThinkingHappened,
  ToolCallProgress,
} from '../backends/contracts.ts';
import type { BackendEventSink, BackendEventValue, TurnToken } from '../backends/contracts.ts';
import { dangerous_mode_is_on } from './access.ts';
import { new_running_turn } from './delivery.ts';
import {
  PermissionAskedEventPayload,
  AgentTurnStartedEventPayload,
  BackgroundTaskStartedEventPayload,
  BackgroundTaskEndedEventPayload,
  TurnEndedEventPayload,
} from '../events.ts';
import { LifecycleOperation as O, LifecycleStatus as S } from '../record/lifecycle.ts';
import { ConversationRecord } from '../record/contracts.ts';
import { LifecycleKind as K } from '../record/lifecycle.ts';
import { interpret_backend_event, is_late_turn_event } from '../logic/backend_events.ts';
import { ACCOUNT_HANDOVER } from '../record/data/model_notice.ts';
import { text_message_content } from '../message_content.ts';
import { account_limit_message } from '../logic/account_limit.ts';
import type { SelectionChange } from '../logic/run_choice.ts';
import type { InterpretedBackendEvent } from '../logic/backend_events.ts';
import type { AcceptedRecordEvent, RecordCommitParticipant } from '../record/contracts.ts';
import type { JsonObject } from '../../executor/wire.generated.ts';
import type { Message, RuntimeMutation } from './contracts.ts';
import { field_mutation, RemoteEventPrediction } from './save_attempt.ts';
import { acquire_after_steers } from './synchronization.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { home_machine_id } from '../../machines/home.ts';
import {
  cancel_no_turn_fallback,
  turn_is_maintenance,
  same_turn,
  set_phase,
  own_settlement,
} from './state.ts';
import type { ConversationState } from './state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import {
  BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
  MODEL_THINKING_PULSE_INTERVAL_SECONDS,
} from './configuration.ts';
import { queue_notice, read_queue } from '../../message_delivery/data/messages.ts';
import { replace_model } from '../backend_state.ts';
import { built_in_driver_of } from '../../drivers/built_in_manifests.ts';
import {
  model_replaced_notice,
  server_notice,
  task_completion_notice,
  tell_agent_about_lost_background_tasks,
  TIMER_RUN_STOPPED_NOTICE,
} from './maintenance.ts';
import * as answers from './answers.ts';
import type { ConversationLiveTailFrame } from '../events.ts';
import { AgentMessageDeltaFrame, ToolCallProgressFrame, ModelThinkingFrame } from '../events.ts';
import { same_reference } from '../../executor/child_reference.ts';
import type { ChildReference } from '../backends/contracts.ts';

export function standard_error_tail(value: string | null): string | null {
  return value === null
    ? null
    : Array.from(value).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS).join('');
}

export async function take_backend_event_with_receipt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken | null,
  event: BackendEventValue,
  options: {
    in_commit?: RecordCommitParticipant<JsonObject>;
    retry_later_at?: number;
    refused_prompt_child?: ChildReference;
  } = {},
): Promise<AcceptedRecordEvent<JsonObject>> {
  // The reserved delivery owns a definite refusal. Receipt of its synthetic ending
  // must not wait for the delivery, which can itself wait for child stop proof.
  if (
    options.refused_prompt_child &&
    options.in_commit &&
    event instanceof TurnEnded &&
    event.ending === 'failed'
  ) {
    const lease = await acquire_after_steers(state, options.retry_later_at);
    try {
      if (
        state.reserved_turn !== null &&
        same_turn(state.reserved_turn.token, token) &&
        same_reference(state.retained_child_reference, options.refused_prompt_child)
      ) {
        return await host.persist(state, () =>
          host.options.store.commit_backend_event<JsonObject>(
            () => ({ result: { applied: false }, written: [] }),
            options.in_commit!,
          ),
        );
      }
    } finally {
      lease.release();
    }
  }
  await host.wait_for_reservation(state, token, options.retry_later_at);
  const lease = await acquire_after_steers(state, options.retry_later_at);
  let replaced_model: { previous: string; selection: SelectionChange } | null = null;
  let accepted: AcceptedRecordEvent<JsonObject> = {
    result: { applied: false },
    taken: false,
    written: [],
  };
  let drain = false;
  let applied = false;
  let lost_background_tasks: readonly string[] = [];
  let dangerous_mode_answer: { ask_id: string; option_id: string } | null = null;
  const background_task_news =
    event instanceof BackgroundTaskStarted ||
    event instanceof BackgroundTaskEnded ||
    event instanceof BackendStreamEnded;
  try {
    if (host.shutting_down) return accepted;
    if (event instanceof AgentTurnStarted) {
      const current_child =
        token === null &&
        !state.being_killed &&
        !state.dispatch_blocked &&
        state.interrupted_session === null;
      const can_start =
        current_child &&
        state.phase === 'idle' &&
        state.running_turn === null &&
        state.reserved_turn === null;
      let started: TurnToken | null = null;
      // The commit allocates the turn number, so the writer sets the turn there. The commit then
      // publishes it. A commit that fails or is refused takes the turn away again.
      const clear_turn = () => {
        state.running_turn = null;
      };
      const in_commit = options.in_commit;
      let timer_run_stopped_by_other_turn = false;
      const result = await host.persist(
        state,
        () =>
          host.options.store.commit_backend_event<JsonObject>(
            (tx) => {
              // A timer turn is Panels-permitted work, so the Ticket rule applies to it.
              const rule_refuses_timer =
                event.native_timer &&
                host.options.store.native_timer_turn_refusal(tx, state.record.conversation_id) !==
                  null;
              // The driver stops a refused timer run. Only another turn stood in its way.
              timer_run_stopped_by_other_turn =
                event.native_timer && current_child && !can_start && !rule_refuses_timer;
              if (!can_start || rule_refuses_timer)
                return { result: { applied: false, turn: null }, written: [] };
              const number = host.options.store.reserve_turn_number_in_transaction(
                tx,
                state.record.conversation_id,
              );
              started = { conversation_id: state.record.conversation_id, turn_number: number };
              const written = host.options.store.append_in_transaction(
                tx,
                state.record.conversation_id,
                [new AgentTurnStartedEventPayload({ turn_number: number, reason: event.reason })],
                {
                  agent_activity: true,
                  lifecycle: [
                    {
                      kind: K.turn,
                      identity: String(number),
                      turn_number: number,
                      operation: O.turn,
                      status: S.running,
                      provider_identity: null,
                    },
                  ],
                },
              );
              state.running_turn = new_running_turn({
                token: started,
                automatic_compaction: false,
                automatic_notice: false,
                memory_notice_only: false,
              });
              return { result: { applied: true, turn: { ...started } }, written };
            },
            in_commit
              ? (tx, take) => {
                  const outcome = in_commit(tx, take);
                  if (can_start && !outcome.taken) clear_turn();
                  return outcome;
                }
              : null,
          ),
        can_start ? [{ apply: () => clear_turn }] : [],
      );
      if (result.taken && started !== null) {
        state.model_thinking_shown_at_monotonic = 0;
        set_phase(state, 'running');
        const last = result.written.at(-1);
        if (last)
          state.record = new ConversationRecord({
            ...state.record,
            latest_agent_activity_at: last.created_at,
            latest_agent_activity_sequence: last.sequence,
          });
        host.note_written(state, result.written);
        host.options.publish_status_changed?.(state.record.conversation_id);
        host.options.emit_change?.();
      }
      if (result.taken && timer_run_stopped_by_other_turn)
        host.agent_notices.enqueue(state, 'native-timer-stopped', TIMER_RUN_STOPPED_NOTICE);
      return result;
    }
    const running = state.running_turn;
    const session =
      token === null &&
      (background_task_news ||
        event instanceof NativeTimersReported ||
        event instanceof VendorSessionCursorRebound ||
        event instanceof ComposerCatalogReported ||
        event instanceof SystemNoticeReported);
    let live =
      session ||
      (running !== null &&
        same_turn(running.token, token) &&
        !running.ended &&
        !running.ending_is_the_cores);
    if (
      running?.callbacks_revoked &&
      (event instanceof PermissionAskRaised || event instanceof UserInputRequested)
    ) {
      live = false;
    }
    // The core ended this turn when its real ending was late. Closing events still belong to it.
    const late = !live && is_late_turn_event(event) && same_turn(state.late_events_turn, token);
    const failed_model = state.record.model;
    const replacement =
      live &&
      event instanceof TurnEnded &&
      event.model_not_found &&
      failed_model &&
      !running?.automatic_compaction
        ? host.options.store.start_admission_database.read((sql) =>
            replace_model(sql, state.record, failed_model),
          )
        : null;
    const limit_message =
      event instanceof TurnEnded && event.ending === 'failed' && event.account_limit
        ? account_limit_message(
            built_in_driver_of(state.record.backend_key)?.client.label ?? state.record.backend_key,
            host.options.store.start_admission_database.read((sql) =>
              account_name_to_show(
                sql,
                state.record.backend_key,
                state.record.account_id,
                conversation_machine_id(sql, state.record.conversation_id) ?? home_machine_id(sql),
              ),
            ),
            event.account_limit,
            new Date(),
          )
        : null;
    const agent_acted = live && token !== null;
    if (agent_acted) {
      await host.accept_automatic_start(state, token!);
    }
    let interpreted: InterpretedBackendEvent =
      live || late
        ? interpret_backend_event(
            token,
            event,
            running,
            event instanceof TurnEnded
              ? host.options.store.open_requests(state.record.conversation_id)
              : [],
            event instanceof PermissionAskRaised && dangerous_mode_is_on(host),
          )
        : {
            payloads: [],
            lifecycle: [],
            predicted: null,
            compacted: false,
            compaction_result: null,
          };
    if (
      interpreted.lifecycle.length > 0 &&
      (event instanceof PermissionAskRaised || event instanceof UserInputRequested)
    ) {
      const identity = interpreted.lifecycle[0].identity;
      if (host.options.store.has_request(state.record.conversation_id, identity)) {
        live = false;
        interpreted = {
          payloads: [],
          lifecycle: [],
          predicted: null,
          compacted: false,
          compaction_result: null,
        };
      }
    }
    if (!live && !late && options.in_commit === undefined) return accepted;
    const predicted = interpreted.predicted;
    const mutations: RuntimeMutation[] = [];
    if (predicted) {
      mutations.push(field_mutation(state, 'running_turn', predicted.ended ? null : predicted));
      if (predicted.ended) {
        mutations.push(field_mutation(state, 'last_ended_turn_token', predicted.token));
        mutations.push(
          field_mutation(
            state,
            'last_ended_turn_was_automatic_compaction',
            predicted.automatic_compaction,
          ),
        );
      }
    }
    const prediction = new RemoteEventPrediction(mutations);
    let ended_task_description: string | null = null;
    let notice: Message | undefined;
    let model_notice: Message | null = null;
    const compaction_confirmed =
      interpreted.compacted ||
      (event instanceof TurnEnded && running?.compaction_confirmed === true);
    const working_turn_compaction_confirmed =
      compaction_confirmed && running !== null && !running.automatic_compaction;
    const result = await host.persist(
      state,
      () =>
        host.options.store.commit_backend_event<JsonObject>(
          (tx) => {
            const conversation_id = state.record.conversation_id;
            let account_handover = false;
            // Held before the ending is recorded, so whoever reads the ending sees that it goes on.
            if (
              live &&
              event instanceof TurnEnded &&
              event.ending === 'failed' &&
              event.account_history_refused &&
              !event.account_limit &&
              !event.sign_in_needed &&
              !event.model_not_found &&
              !state.restart_retired &&
              !state.being_killed
            ) {
              account_handover = queue_notice(
                tx,
                conversation_id,
                {
                  ...server_notice(host, state, ACCOUNT_HANDOVER),
                  sender_label: 'Regular Staff',
                  content: text_message_content(
                    'Continue the last unanswered User message in this chat. The chosen account could not load the saved session.',
                  ),
                },
                { before_all: true },
              );
            }
            if (replacement?.selection && !state.restart_retired && !state.being_killed) {
              model_notice = model_replaced_notice(
                host,
                state,
                replacement.model_name,
                replacement.selection,
              );
              // Before every waiting message, because its model change must reach them too.
              if (!queue_notice(tx, conversation_id, model_notice, { before_all: true }))
                model_notice = null;
            }
            // An agent that was stopped meanwhile does not go on, so it keeps the tool's own words.
            const says_replacement = replacement && (!replacement.selection || model_notice);
            const error_summary = says_replacement ? replacement.message : limit_message;
            let written = host.options.store.append_in_transaction(
              tx,
              conversation_id,
              account_handover || error_summary !== null
                ? interpreted.payloads.map((payload) =>
                    payload instanceof TurnEndedEventPayload
                      ? new TurnEndedEventPayload({
                          ...payload,
                          account_handover,
                          limited_model:
                            event instanceof TurnEnded && event.account_limit?.this_model_only
                              ? failed_model
                              : null,
                          error_summary: error_summary ?? payload.error_summary,
                        })
                      : payload,
                  )
                : interpreted.payloads,
              {
                lifecycle: interpreted.lifecycle,
                agent_activity:
                  interpreted.payloads.length > 0 &&
                  !interpreted.compacted &&
                  running !== null &&
                  !turn_is_maintenance(running),
                automatic_compaction_confirmed: compaction_confirmed,
                working_turn_compaction_confirmed,
                automatic_compaction_result: interpreted.compaction_result,
              },
            );
            if (
              live &&
              !state.reserved_turn?.new_session &&
              event instanceof VendorSessionCursorRebound
            ) {
              host.options.store.update_session_in_transaction(tx, conversation_id, {
                vendor_session_cursor: event.vendor_session_cursor,
              });
            } else if (
              live &&
              !state.reserved_turn?.new_session &&
              event instanceof ComposerCatalogReported
            ) {
              host.options.store.update_session_in_transaction(tx, conversation_id, {
                composer_catalog: event.composer_catalog,
              });
            } else if (live && event instanceof BackgroundTaskStarted) {
              host.options.store.record_background_task_started_in_transaction(
                tx,
                conversation_id,
                event.task_id,
                event.task_description,
              );
            } else if (live && event instanceof BackgroundTaskEnded) {
              ended_task_description =
                host.options.store.record_background_task_ended_in_transaction(
                  tx,
                  conversation_id,
                  event.task_id,
                  event.run_id,
                );
              const entry = host.options.backend_registry.get(state.record.backend_key);
              const driver = entry?.kind === 'live' ? entry.instance : entry?.driver;
              if (
                ended_task_description !== null &&
                !state.restart_retired &&
                !state.being_killed &&
                BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN.has(event.task_status) &&
                driver?.capabilities.turns.wakesOnBackgroundCompletion === false
              ) {
                // The drain removes its batch under this same lock before it starts delivery.
                notice = task_completion_notice(
                  host,
                  state,
                  event,
                  ended_task_description,
                  read_queue(tx, conversation_id).find(
                    (held) => held.internal_task_notice && held.selection_change === null,
                  ),
                );
                if (!queue_notice(tx, conversation_id, notice)) notice = undefined;
              }
            } else if (live && event instanceof NativeTimersReported) {
              if (event.timers_can_fire)
                host.options.store.reserve_native_timer_slot_in_transaction(tx, conversation_id);
              else host.options.store.release_native_timer_slot_in_transaction(tx, conversation_id);
            } else if (live && event instanceof BackendStreamEnded) {
              host.options.store.release_native_timer_slot_in_transaction(tx, conversation_id);
              lost_background_tasks = [
                ...(agent_acted
                  ? []
                  : state.background_tasks_stopped_since_the_agent_last_acted.values()),
                ...host.options.store.take_background_tasks_in_transaction(tx, conversation_id),
              ];
            }
            if (live && event instanceof BackgroundTaskStarted)
              written = [
                ...written,
                ...host.options.store.append_in_transaction(tx, conversation_id, [
                  new BackgroundTaskStartedEventPayload(event),
                ]),
              ];
            if (live && event instanceof BackgroundTaskEnded && ended_task_description !== null)
              written = [
                ...written,
                ...host.options.store.append_in_transaction(tx, conversation_id, [
                  new BackgroundTaskEndedEventPayload({
                    ...event,
                    task_description: ended_task_description,
                  }),
                ]),
              ];
            return { result: { applied: live || late }, written };
          },
          options.in_commit === undefined
            ? null
            : (tx, take) => {
                const outcome = options.in_commit!(tx, take);
                if (!outcome.taken) prediction.rollback();
                return outcome;
              },
          { always_announce: live && background_task_news },
        ),
      mutations.length > 0 ? [prediction] : [],
      options.retry_later_at,
    );
    accepted = result;
    if (!result.taken) return result;
    applied = true;
    const asked = interpreted.payloads[0];
    if (asked instanceof PermissionAskedEventPayload) {
      answers.close_ask_at_its_limit(host, state, asked);
      if (asked.dangerous_mode_option_id !== null)
        dangerous_mode_answer = { ask_id: asked.ask_id, option_id: asked.dangerous_mode_option_id };
    }
    if (agent_acted) state.background_tasks_stopped_since_the_agent_last_acted.clear();
    if (model_notice !== null) {
      replaced_model = { previous: failed_model!, selection: replacement!.selection! };
    }
    host.note_written(state, result.written);
    if (
      live &&
      token !== null &&
      (event instanceof AgentMessageDelta ||
        event instanceof ModelThinkingHappened ||
        event instanceof ToolCallProgress)
    )
      // Durable transport receipts deduplicate replay. The frame stays
      // transient, and only the committed first intake emits it.
      publish_live(host, state, token, event);
    if (live && state.reserved_turn?.new_session && event instanceof VendorSessionCursorRebound) {
      state.reserved_turn.new_session = {
        ...state.reserved_turn.new_session,
        vendor_session_cursor: event.vendor_session_cursor,
      };
    } else if (
      live &&
      state.reserved_turn?.new_session &&
      event instanceof ComposerCatalogReported
    ) {
      state.reserved_turn.new_session = {
        ...state.reserved_turn.new_session,
        composer_catalog: event.composer_catalog,
      };
    } else if (live && event instanceof VendorSessionCursorRebound) {
      state.record = new ConversationRecord({
        ...state.record,
        vendor_session_cursor: event.vendor_session_cursor,
      });
      if (state.stop_hold === 'session_missing') {
        state.stop_hold = null;
        drain = true;
      }
    } else if (live && event instanceof ComposerCatalogReported) {
      state.record = new ConversationRecord({
        ...state.record,
        composer_catalog: event.composer_catalog,
      });
    } else if (live && background_task_news) {
      if (event instanceof BackgroundTaskEnded && ended_task_description !== null) {
        if (event.task_status === 'timed_out') {
          host.agent_notices.enqueue(
            state,
            'background-timeout',
            `Your background command "${ended_task_description}" timed out. Regular Staff stopped it after six hours without reported progress. Check its output before you retry.`,
          );
        } else if (notice) {
          drain = state.phase === 'idle';
        } else if (!BACKGROUND_TASK_ENDINGS_OF_THEIR_OWN.has(event.task_status)) {
          state.background_tasks_stopped_since_the_agent_last_acted.set(
            event.task_id,
            ended_task_description,
          );
        }
      } else if (event instanceof BackendStreamEnded) {
        state.background_tasks_stopped_since_the_agent_last_acted.clear();
      }
      host.options.publish_status_changed?.(state.record.conversation_id);
    }
    if (result.written.length > 0) {
      // The saved record owns activity time and the compaction marks. Memory reads it back.
      state.record =
        host.options.store.read_conversation(state.record.conversation_id) ?? state.record;
    }
    if (predicted?.ended) {
      cancel_no_turn_fallback(state);
      set_phase(state, 'idle');
      host.options.emit_change?.();
      drain = true;
    }
    if (predicted?.ended && event instanceof TurnEnded && event.child_disposition === 'broken')
      await doubt_unproven_steers(host, state, predicted.token);
    if (live && event instanceof TurnEnded && event.ending === 'failed') {
      const sequence = result.written.at(-1)?.sequence ?? null;
      console.error(
        `conversation turn failed conversation_id=${state.record.conversation_id} ` +
          `backend=${state.record.backend_key} sequence=${sequence} ` +
          `error=${JSON.stringify(event.error_summary)} ` +
          `standard_error_tail=${JSON.stringify(standard_error_tail(event.standard_error_tail))}`,
      );
    }
  } finally {
    lease.release();
  }
  if (applied) tell_agent_about_lost_background_tasks(host, state, lost_background_tasks);
  if (replaced_model !== null)
    try {
      host.options.on_model_replaced?.(
        state.record.conversation_id,
        replaced_model.previous,
        replaced_model.selection,
      );
    } catch (error) {
      // The conversation itself goes on. A stale saved choice is replaced on its next refusal.
      console.error(
        `conversation ${state.record.conversation_id} could not save its replaced model`,
        error,
      );
    }
  if (dangerous_mode_answer !== null) answer_by_dangerous_mode(host, state, dangerous_mode_answer);
  if (drain) host.schedule_drain(state);
  return accepted;
}

/** The ask was recorded with Dangerous mode's choice. Answer it after this event's lease. */
function answer_by_dangerous_mode(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  answer: { ask_id: string; option_id: string },
): void {
  const conversation_id = state.record.conversation_id;
  void answers
    .answer_by_dangerous_mode(host, conversation_id, answer.ask_id, answer.option_id)
    .catch((error: unknown) =>
      console.error(
        `dangerous mode release failed conversation_id=${conversation_id} ask_id=${answer.ask_id}`,
        error,
      ),
    );
}

/** Live frames from the machine. Saved events arrive through the inbox instead. */
export function make_sink(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): BackendEventSink {
  const sink: BackendEventSink = {
    report: (token, event) =>
      own_settlement(
        state,
        (async () => {
          if (host.shutting_down || state.child_event_sink !== sink || token === null) return;
          if (!(
            event instanceof AgentMessageDelta ||
            event instanceof ModelThinkingHappened ||
            event instanceof ToolCallProgress
          ))
            throw new TypeError('A saved event must arrive through the machine inbox');
          if (same_turn(state.running_turn?.token ?? null, token) && !state.running_turn?.ended)
            await host.accept_automatic_start(state, token);
          const show = async () => {
            await host.wait_for_reservation(state, token);
            if (
              state.child_event_sink === sink &&
              same_turn(state.running_turn?.token ?? null, token) &&
              !state.running_turn?.ended
            ) {
              await host.accept_automatic_start(state, token);
              publish_live(host, state, token, event);
            }
          };
          if (state.reserved_turn) enqueue_live_frame(host, state, show);
          else publish_live(host, state, token, event);
        })().catch((error: unknown) => {
          state.backend_event_failures += 1;
          throw error;
        }),
      ),
  };
  return sink;
}

function publish_live(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken,
  event: AgentMessageDelta | ModelThinkingHappened | ToolCallProgress,
): void {
  if (host.shutting_down || !same_turn(state.running_turn?.token ?? null, token)) return;
  host.options.require_runtime_ownership?.();
  let frame: ConversationLiveTailFrame;
  if (event instanceof AgentMessageDelta) frame = new AgentMessageDeltaFrame(event);
  else if (event instanceof ToolCallProgress) frame = new ToolCallProgressFrame(event);
  else {
    const now = host.monotonic_now();
    if (now - state.model_thinking_shown_at_monotonic < MODEL_THINKING_PULSE_INTERVAL_SECONDS)
      return;
    state.model_thinking_shown_at_monotonic = now;
    frame = new ModelThinkingFrame();
  }
  host.options.publish_frame?.(state.record.conversation_id, frame);
}

function enqueue_live_frame(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  event: () => Promise<void>,
): void {
  state.backend_events.push(event);
  if (state.backend_event_pump !== null || host.shutting_down) return;
  const pump = async () => {
    try {
      while (state.backend_events.length > 0 && !host.shutting_down) {
        const take = state.backend_events.shift()!;
        try {
          await take();
        } catch (error) {
          state.backend_event_failures += 1;
          console.error(
            `conversation ${state.record.conversation_id} could not show a live frame`,
            error,
          );
        }
      }
    } finally {
      state.backend_event_pump = null;
    }
  };
  // Start after assignment, so a synchronous event cannot clear then overwrite the pump.
  state.backend_event_pump = Promise.resolve().then(pump);
}
