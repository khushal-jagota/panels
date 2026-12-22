import { default_model_refusal } from '../backend_state.ts';
import { start_session } from '../backends/session.ts';
import { RecipientDeliveryStale } from '../../message_delivery/contracts.ts';
import {
  recipient_attempts_for,
  recipient_messages_for_turn,
  mark_recipient_attempt,
  with_recipient_attempts,
} from '../../message_delivery/data/recipient_deliveries.ts';
import { note_pending_owner_sends } from '../record/owner_send_receipts.ts';
import { is_memory_notice_sender_message_id } from '../../runtime/worker_memory.ts';
/** A local prompt crosses the provider boundary once, then settles only its record. */
import {
  BackendPromptRejected,
  BackendSpawnFailed,
  DeliveryCancelled,
  NeedsRebind,
  PromptAttachmentUnsupported,
  PromptWriteRefused,
  PromptWriteFailed,
  RemoteCommandUncertain,
  SavedSessionMissing,
  SessionContinuityFailed,
  SessionLoadFailed,
  BackendAdapterError,
} from '../backends/contracts.ts';
import type { BackendChild, TurnToken } from '../backends/contracts.ts';
import {
  PromptDeliveryRefusalReason as R,
  ResolvedConversationStart,
  PromptDeliveryMode,
  PromptDeliveryUncertain,
  PromptDeliveryQueued,
  PromptDeliverySuppressed,
  PromptDeliveryRefused,
  PromptDeliveryStarted,
} from '../contracts.ts';
import {
  TurnEndedEventPayload,
  SystemNoticeEventPayload,
  PromptDiscardedEventPayload,
  ModelChangedEventPayload,
} from '../events.ts';
import { one_prompt_from } from '../logic/held_line.ts';
import { selection_change_from_wire } from '../logic/run_choice.ts';
import type { BackendSelection } from '../../drivers/core/selection.ts';
import { prefix_message_content_text, text_message_content } from '../message_content.ts';
import { error_text, log_backend_failure } from '../backends/failure_summary.ts';
import { read_safe_backend_failure } from '../backends/safe_failures.ts';
import { recorded_failure_detail } from '../logic/backend_events.ts';
import type { MessageContent } from '../message_content.ts';
import type { DeliveryAttempt, DeliveryServices, Message, ReservedTurn } from './contracts.ts';
import type { ConversationState } from './state.ts';
import { ROLE_TEXT_PROMPT_SEPARATOR } from './configuration.ts';
import { worker_ticket_id } from '../../worker_supervision/logic/worker_launch.ts';
import { Deferred } from '../../core/deferred.ts';
import { same_turn, set_phase } from './state.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';
import {
  LifecycleKind as K,
  LifecycleOperation as O,
  LifecycleStatus as S,
  recovery_refusal,
} from '../record/lifecycle.ts';
import type { RunningTurn, StoredConversationEvent } from '../record/contracts.ts';
import type { PromptDeliveryFate } from '../contracts.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import { uncertain_row, refused_row, prompt_row } from './messages.ts';
import { tell_missing_session_once } from './cancellations.ts';
import { field_mutation } from './save_attempt.ts';
import { ConversationRecord } from '../record/contracts.ts';
import { wait_for_item } from '../../executor/item_budget.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

/** The Dangerous mode setting that each child started with. */
export const child_dangerous_mode = new WeakMap<BackendChild, boolean>();
function result(values: Partial<DeliveryAttempt> = {}): DeliveryAttempt {
  return {
    refusal_reason: null,
    refusal_detail: null,
    record_refusal: false,
    suppression_reason: null,
    composed_content_delivered: true,
    messages: [],
    automatic_notice: false,
    memory_notice_only: false,
    ...values,
  };
}
function owned(host: DeliveryServices, state: ConversationState, reservation: ReservedTurn): void {
  if (
    host.shutting_down ||
    reservation.shutdown_owned ||
    state.reserved_turn !== reservation ||
    (state.last_ended_turn_token !== null &&
      state.last_ended_turn_token.turn_number >= reservation.token.turn_number)
  ) {
    throw new DeliveryCancelled();
  }
}
/** An earlier prompt was delivered, so a start without the identifier would lose that history. */
export function missing_saved_session_identifier(
  store: { has_delivered_prompt(conversation_id: string): boolean },
  record: { vendor_session_cursor: string | null; conversation_id: string },
): boolean {
  return (
    record.vendor_session_cursor === null && store.has_delivered_prompt(record.conversation_id)
  );
}
async function ensure_child(
  host: DeliveryServices,
  state: ConversationState,
  reservation: ReservedTurn,
  message: Message,
): Promise<BackendChild> {
  if (state.dispatch_blocked)
    throw new BackendSpawnFailed(
      'The backend stopped after an earlier failure and was not replaced yet.',
    );
  if (state.child !== null) {
    if (
      state.interrupted_session &&
      (!state.interrupted_session.process_identity ||
        state.child.process_session_identity !== state.interrupted_session.process_identity)
    )
      throw new SessionLoadFailed('The previous backend process is still present.');
    return state.child;
  }
  if (state.interrupted_session && !state.record.vendor_session_cursor)
    throw new SessionLoadFailed('The original session identifier is missing.');
  if (missing_saved_session_identifier(host.options.store, state.record)) {
    // No session was left to recover, so an explicit New conversation must not keep this one.
    if (state.reserved_turn === reservation) state.recovered_failed_child = false;
    throw new SavedSessionMissing();
  }
  const previous = state.record.resolved_start();
  const resolved = new ResolvedConversationStart({
    ...previous,
    ...message.selection_change,
    dangerous_mode: host.options.dangerous_mode?.() ?? false,
  });
  const instance = host.options.backend_registry.require_live(resolved.backend_key);
  const sink = host.make_sink(state);
  state.child_event_sink = sink;
  const child = instance.child_factory({
    resolved_start: resolved,
    event_sink: sink,
    message_files: host.options.message_files,
  });
  child_dangerous_mode.set(child, resolved.dangerous_mode);
  const retained = host.retained_run(state);
  if (retained === null) throw new BackendSpawnFailed('Backend did not retain its run identity');
  state.retained_child_reference = retained.reference;
  state.delivery_uncertain = false;
  state.child = child;
  await host.persist(state, () =>
    host.start_admission.bind_child(
      host.options.store.start_admission_database,
      reservation.token,
      retained.reference,
    ),
  );
  // A machine normally accepts a prompt command before the start result arrives.
  const require_session_load =
    !resolved.model ||
    state.interrupted_session !== null ||
    (state.record.vendor_session_cursor !== null &&
      instance.capabilities.sessions.requiresVerifiedResume);
  state.preparing_child = child;
  try {
    await host.native_operation(() =>
      start_session(child, resolved, {
        vendor_session_cursor: state.record.vendor_session_cursor,
        ...(require_session_load ? { require_session_load: true } : {}),
      }),
    );
    if (
      state.interrupted_session &&
      (!state.interrupted_session.process_identity ||
        child.process_session_identity !== state.interrupted_session.process_identity)
    )
      throw new SessionLoadFailed(
        'Regular Staff cannot confirm that the old turn stopped in this workspace and session.',
      );
  } catch (error) {
    if (require_session_load) {
      state.child = child;
      state.child_is_quarantined = true;
      host.discard_child(state, child);
    }
    throw error;
  } finally {
    if (state.preparing_child === child) state.preparing_child = null;
  }
  if (host.shutting_down || state.reserved_turn !== reservation) {
    if (!host.shutting_down) host.discard_child(state, child);
    throw new DeliveryCancelled();
  }
  state.child = child;
  state.child_selection = {
    child,
    selection: {
      model: resolved.model || child.default_model_ids?.[0] || '',
      reasoning_effort: resolved.reasoning_effort,
    },
  };
  state.last_session_load_refusal_detail = null;
  return child;
}
async function compose(
  host: DeliveryServices,
  state: ConversationState,
  content: MessageContent,
): Promise<MessageContent> {
  const role = state.record.role_text;
  if (role === null || state.has_delivered_prompt) return content;
  const entry = host.options.backend_registry.get(state.record.backend_key);
  const driver = entry?.kind === 'live' ? entry.instance : entry?.driver;
  if (
    driver?.capabilities.sessions.providesWorkerRole &&
    worker_ticket_id(state.record.resolved_start())
  )
    return content;
  if (
    await host.persist(state, () =>
      host.options.store.has_delivered_prompt(state.record.conversation_id),
    )
  ) {
    state.has_delivered_prompt = true;
    return content;
  }
  return prefix_message_content_text(content, role, ROLE_TEXT_PROMPT_SEPARATOR);
}
export async function deliver_prompt(
  host: DeliveryServices,
  state: ConversationState,
  reservation: ReservedTurn,
  batch: readonly Message[],
  queued: boolean,
): Promise<DeliveryAttempt> {
  batch = batch.filter((message) => !message.dispatch_memory_note);
  const requested = batch[0].selection_change?.model ?? state.record.model;
  const refusal =
    requested === null
      ? null
      : host.options.delivery_model_refusal(
          state.record.backend_key,
          requested,
          state.record.conversation_id,
        );
  if (refusal !== null) {
    return result({
      refusal_reason: R.model_resolution_failed,
      refusal_detail: refusal,
      record_refusal: true,
    });
  }
  const first = batch[0];
  const recovery_turn_number = reservation.automatic_compaction
    ? undefined
    : reservation.token.turn_number;
  const decide = (recovery_turn_number?: number) =>
    state.lock.run(async () => {
      const admission = await host.persist(state, () =>
        host.options.store.admit_sender_messages(
          state.record.conversation_id,
          batch.map((message) => new PromptDiscardedEventPayload({ ...message })),
          {
            automatic_compaction: reservation.automatic_compaction,
            recovery_turn_number,
            lifecycle_if_all_suppressed: [
              {
                kind: 'turn',
                identity: String(reservation.token.turn_number),
                turn_number: reservation.token.turn_number,
                operation: 'turn',
                status: 'unavailable',
                provider_identity: null,
              },
              {
                kind: 'attempt',
                identity: `prompt:${reservation.token.turn_number}`,
                turn_number: reservation.token.turn_number,
                operation: 'prompt',
                status: 'suppressed',
                provider_identity: null,
              },
            ],
          },
        ),
      );
      host.note_written(
        state,
        host.options.store.read_events_after(
          state.record.conversation_id,
          state.record.latest_sequence,
        ),
      );
      await host.settle_automatic_ids(
        state,
        batch.flatMap((message, index) =>
          admission.decisions[index].suppression_reason !== null ? [message.sender_message_id] : [],
        ),
      );
      return admission;
    });
  if (
    batch.length > 0 &&
    (reservation.automatic_compaction ||
      batch.every((message) => is_memory_notice_sender_message_id(message.sender_message_id)))
  ) {
    const { decisions: before_preparation } = await decide();
    if (before_preparation.every((decision) => decision.suppression_reason !== null)) {
      return result({
        suppression_reason:
          before_preparation.find((decision) => decision.suppression_reason)?.suppression_reason ??
          null,
      });
    }
  }
  const had_child = state.child !== null;
  if (reservation.automatic_compaction && !had_child)
    return result({ suppression_reason: 'automatic_compaction_child_stopped' });
  // The child's backend may have no live instance on this home. Its driver still says how a
  // running child takes the change.
  const entry = host.options.backend_registry.get(state.record.backend_key);
  const planner = entry?.kind === 'live' ? entry.instance : (entry?.driver ?? null);
  // A normal refusal settles the queue rows. Preserve them on an unverified reload.
  const hold_on_load_failure = (error: unknown) =>
    queued &&
    error instanceof SessionLoadFailed &&
    (error instanceof SessionContinuityFailed ||
      planner?.capabilities.sessions.requiresVerifiedResume);
  let child: BackendChild;
  try {
    child = await ensure_child(host, state, reservation, first);
  } catch (error) {
    if (state.interrupted_session || hold_on_load_failure(error)) throw error;
    if (!(error instanceof BackendSpawnFailed || error instanceof SessionLoadFailed)) throw error;
    if (recovery_turn_number === undefined) return refusal_or_throw(state, error);
    // A definite failure to prepare the child still settles eligible recovery attempts.
    const references = batch.flatMap((message) => message.recovery_references);
    const identities = new Map(
      batch.flatMap((message) =>
        message.sender_message_id === null
          ? []
          : message.recovery_references.map(
              (reference) => [reference.interruption_id, message.sender_message_id!] as const,
            ),
      ),
    );
    await host.persist(state, () =>
      host.options.store.bind_interruption_delivery(
        state.record.conversation_id,
        reservation.token.turn_number,
        references.length === 0 ? null : references,
        identities.size === 0 ? null : identities,
        batch.map((message) => message.sender_message_id),
      ),
    );
    return refusal_or_throw(state, error);
  }
  let { decisions, interruption_notice } = await decide(recovery_turn_number);
  let survivors = batch.filter((_message, index) => decisions[index].suppression_reason === null);
  if (survivors.length === 0) {
    host.discard_child(state, child);
    return result({
      suppression_reason:
        decisions.find((decision) => decision.suppression_reason)?.suppression_reason ?? null,
    });
  }
  let automatic_notice = decisions
    .filter((decision) => decision.suppression_reason === null)
    .every((decision) => decision.is_manager_notice);
  let memory_notice_only = decisions
    .filter((decision) => decision.suppression_reason === null)
    .every((decision) => decision.is_memory_notice);
  // The child's own selection, or the record's for a child started elsewhere (an adopted one).
  // The target is the message's change against it, as the child itself reads the change.
  const selection_of = (target: BackendChild): BackendSelection =>
    state.child_selection?.child === target
      ? state.child_selection.selection
      : { model: state.record.model, reasoning_effort: state.record.reasoning_effort };
  const write = async (target: BackendChild) => {
    const selection = first.selection_change ?? selection_of(target);
    if (!requested) {
      // A fresh home first learns the tool's choice from the session, before any prompt.
      const refusal = host.options.store.start_admission_database.read((sql) =>
        default_model_refusal(
          sql,
          state.record.backend_key,
          state.record.conversation_id,
          target.default_model_ids,
        ),
      );
      if (refusal) {
        host.discard_child(state, target);
        return result({
          refusal_reason: R.model_resolution_failed,
          refusal_detail: refusal,
          record_refusal: true,
        });
      }
    }
    const reference = state.retained_child_reference;
    if (reference !== null)
      await host.persist(state, () =>
        host.start_admission.bind_child(
          host.options.store.start_admission_database,
          reservation.token,
          reference,
        ),
      );
    survivors = survivors.filter((message) => !message.dispatch_memory_note);
    const note = host.options.store.worker_step_memory_note(
      state.record.conversation_id,
      survivors.flatMap((message) =>
        message.sender_message_id === null ? [] : [message.sender_message_id],
      ),
    );
    let note_added = false;
    if (note !== null)
      survivors = survivors.flatMap((message): Message[] => {
        if (note_added || message.sender_message_id !== note.after_sender_message_id)
          return [message];
        note_added = true;
        return [
          message,
          {
            ...message,
            held_prompt_id: '',
            content: text_message_content(note.text),
            sender_label: 'Panels',
            sender_message_id: note.sender_message_id,
            sent_at_unix_milliseconds: null,
            sender: null,
            recipient: null,
            owner_read_through_sequence: null,
            recording_receipt: null,
            recovery_references: [],
            selection_change: null,
            system_generated: true,
            dispatch_memory_note: true,
            step_decisions: [],
          },
        ];
      });
    const sender_content = one_prompt_from(survivors);
    let wire_content = await compose(host, state, sender_content);
    if (interruption_notice !== null)
      wire_content = prefix_message_content_text(wire_content, interruption_notice, '\n\n');
    owned(host, state, reservation);
    await host.persist(state, () =>
      note_pending_owner_sends(
        host.options.store.start_admission_database,
        state.record.conversation_id,
        survivors,
        reservation.mode,
        true,
      ),
    );
    owned(host, state, reservation);
    host.start_admission.bind_source(reservation.token, target);
    reservation.messages = survivors;
    reservation.prompt_write_attempted = true;
    const recipient_attempts = mark_recipient_attempt(
      host.options.store.start_admission_database,
      state.record.conversation_id,
      survivors,
      reservation.token.turn_number,
    );
    const accepted = await with_recipient_attempts(recipient_attempts, () =>
      host.native_operation(() =>
        target.write_prompt(reservation.token, wire_content, {
          sender_label: survivors[0].sender_label,
          sender_content,
          sender_message_count: survivors.length,
          mode: reservation.mode,
          selection_change: first.selection_change,
          automatic_compaction: reservation.automatic_compaction,
        }),
      ),
    );
    state.child_selection = { child: target, selection };
    state.interrupted_session = null;
    reservation.prompt_accepted = true;
    if (accepted.agent_acceptance_proven && state.child === target)
      await host.accept_automatic_start(state, reservation.token);
    return result({
      messages: survivors,
      automatic_notice,
      memory_notice_only,
      composed_content_delivered: accepted.composed_content_delivered,
    });
  };
  let rebound = false;
  try {
    // A child that fixed Dangerous mode at its start restarts before this message when the
    // switch changed since, or when it was adopted with no record of its setting. These
    // backends take no steer, so this message opens a new turn and no turn is cut short.
    if (
      had_child &&
      planner?.capabilities.sessions.fixesDangerousModeAtStart &&
      child_dangerous_mode.get(child) !== (host.options.dangerous_mode?.() ?? false)
    )
      throw new NeedsRebind(`${planner.driver_kind} restarts so the Dangerous mode switch applies`);
    if (had_child && planner !== null) {
      const current = selection_of(child);
      const plan = planner.plan_selection_transition({
        current,
        target: first.selection_change ?? current,
        session_capabilities: planner.capabilities,
      });
      if (plan.type === 'restart_session')
        throw new NeedsRebind(
          `${planner.driver_kind} needs a fresh child for this model or reasoning effort`,
        );
      if (plan.type === 'reject')
        return result({
          refusal_reason: R.backend_rejected_prompt,
          refusal_detail: plan.reason,
          record_refusal: true,
        });
    }
    return await write(child);
  } catch (error) {
    if (!(error instanceof NeedsRebind)) return refusal_or_throw(state, error);
    if (state.interrupted_session) {
      // Only a proven pre-write refusal can return this batch to the queue.
      reservation.prompt_write_attempted = false;
      throw error;
    }
    if (reservation.automatic_compaction)
      return result({ suppression_reason: 'automatic_compaction_child_requires_rebind' });
    // A failed child is a backend failure even when a fresh child takes the prompt.
    if (error.failed_child_recovery) {
      state.recovered_failed_child = true;
      log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
    }
    reservation.prompt_write_attempted = false;
    host.start_admission.bind_source(reservation.token, null);
    rebound = true;
    // Until ensure_child returns, `child` still names the retired child. Never discard that one again.
    let replacement: BackendChild | null = null;
    await state.lock.run(() => {
      owned(host, state, reservation);
      if (state.child !== child) throw new DeliveryCancelled();
      state.child_is_quarantined = true;
    });
    if (!(await host.retire_child_for_rebind(state, child)))
      return result({
        refusal_reason: R.write_to_backend_failed,
        refusal_detail: recorded_failure_detail(error.message),
      });
    const ready = await state.lock.run(() => {
      owned(host, state, reservation);
      return state.child === null && !state.child_is_quarantined;
    });
    if (!ready)
      return result({
        refusal_reason: R.write_to_backend_failed,
        refusal_detail: recorded_failure_detail(error.message),
      });
    try {
      // The refused write advanced recipient attempts. The replacement start must
      // bind to those current attempts, not the pre-write async context.
      child = await with_recipient_attempts(
        recipient_attempts_for(
          host.options.store.start_admission_database,
          state.record.conversation_id,
          batch,
        ),
        () => ensure_child(host, state, reservation, first),
      );
      replacement = child;
      owned(host, state, reservation);
      // Preparation can outlive an owner decision. Recheck the original envelopes.
      ({ decisions, interruption_notice } = await decide(recovery_turn_number));
      survivors = batch.filter((_message, index) => decisions[index].suppression_reason === null);
      if (survivors.length === 0) {
        host.discard_child(state, child);
        return result({
          suppression_reason:
            decisions.find((decision) => decision.suppression_reason)?.suppression_reason ?? null,
        });
      }
      automatic_notice = decisions
        .filter((decision) => decision.suppression_reason === null)
        .every((decision) => decision.is_manager_notice);
      memory_notice_only = decisions
        .filter((decision) => decision.suppression_reason === null)
        .every((decision) => decision.is_memory_notice);
      owned(host, state, reservation);
      return await write(child);
    } catch (next) {
      if (next instanceof NeedsRebind) reservation.prompt_write_attempted = false;
      if (next instanceof PromptWriteFailed || hold_on_load_failure(next)) throw next;
      // A refused ensure_child built no replacement, or already quarantined and discarded it. The
      // exception is a remote child whose start failed: it stays assigned in state.child.
      if (
        replacement === null &&
        !host.shutting_down &&
        state.reserved_turn === reservation &&
        !state.child_is_quarantined
      )
        replacement = state.child;
      if (replacement !== null) host.discard_child(state, replacement);
      if (next instanceof NeedsRebind && read_safe_backend_failure(next.message) !== null)
        return backend_refusal(
          state,
          unwritten_refusal_reason(next),
          next,
          error.failed_child_recovery,
        );
      if (next instanceof NeedsRebind)
        // A failed first child was logged above, so the log line names only the fresh one.
        return backend_refusal(
          state,
          R.write_to_backend_failed,
          next,
          error.failed_child_recovery,
          `${error.message}; the fresh agent also needed a restart: ${next.message}`,
          error.failed_child_recovery ? next.message : undefined,
        );
      const attempt = refusal_or_throw(state, next);
      return { ...attempt, record_refusal: attempt.record_refusal || error.failed_child_recovery };
    } finally {
      if (
        rebound &&
        replacement !== null &&
        !same_turn(state.reserved_turn?.token ?? null, reservation.token)
      ) {
        // The replacement belongs only to this exact admitted delivery.
        host.discard_child(state, replacement);
      }
    }
  }
}
/** A fixed cause ended the agent before the prompt. A Worker step then stops, and does not start again. */
export function unwritten_refusal_reason(error: Error) {
  return read_safe_backend_failure(error.message) === null
    ? R.write_to_backend_failed
    : R.backend_did_not_start;
}
/** A backend refusal keeps the backend's own text, redacted, as its detail, and is logged once here. */
function backend_refusal(
  state: ConversationState,
  refusal_reason: NonNullable<DeliveryAttempt['refusal_reason']>,
  error: Error,
  record_refusal: boolean,
  text: string = error.message,
  logged_text: string = text,
): DeliveryAttempt {
  log_backend_failure(state.record.conversation_id, state.record.backend_key, error, logged_text);
  return result({ refusal_reason, refusal_detail: recorded_failure_detail(text), record_refusal });
}
function refusal_or_throw(state: ConversationState, error: unknown): DeliveryAttempt {
  if (error instanceof RecipientDeliveryStale)
    return result({
      refusal_reason: R.no_such_conversation,
      refusal_detail: error.message,
      record_refusal: true,
    });
  // An unsupported attachment refusal carries only its reason, which the client turns into a
  // fixed actionable sentence. The backend text is logged but never becomes refusal_detail, so no
  // file name or backend detail reaches the client on the direct, queued or executor path.
  if (error instanceof PromptAttachmentUnsupported) {
    log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
    return result({ refusal_reason: R.attachment_not_supported, record_refusal: false });
  }
  // A direct send's caller decides whether to record this refusal. The log keeps its text.
  if (error instanceof PromptWriteRefused)
    return backend_refusal(state, unwritten_refusal_reason(error), error, false);
  if (error instanceof BackendPromptRejected)
    return backend_refusal(state, R.backend_rejected_prompt, error, true);
  if (error instanceof SessionContinuityFailed)
    return {
      ...backend_refusal(state, R.backend_did_not_start, error, true),
      continuity_failed: true,
      saved_session_missing: error instanceof SavedSessionMissing,
    };
  if (error instanceof BackendSpawnFailed)
    return backend_refusal(state, R.backend_did_not_start, error, true);
  if (error instanceof SessionLoadFailed) {
    // A worker step retries a lost session. The same failure is recorded and logged once.
    const detail = recorded_failure_detail(error.message);
    if (detail !== null && detail === state.last_session_load_refusal_detail)
      return result({ refusal_reason: R.session_did_not_load, refusal_detail: detail });
    state.last_session_load_refusal_detail = detail;
    return backend_refusal(state, R.session_did_not_load, error, true);
  }
  throw error;
}

/** An agent accepted this prompt. Save its rows and its running turn together. */
async function save_started_turn(
  host: DeliveryServices,
  state: ConversationState,
  running: RunningTurn,
  messages: readonly Message[],
  options: {
    mode: PromptDeliveryMode;
    composed_content_delivered: boolean;
    owner_read_through_sequence: number | null;
  },
): Promise<ModelChangedEventPayload | null> {
  const [first, ...rest] = messages;
  const selected =
    first.selection_change ?? (!state.record.model ? state.child_selection?.selection : null);
  const change = selected?.model
    ? new ModelChangedEventPayload({
        model: selected.model,
        reasoning_effort: selected.reasoning_effort,
      })
    : null;
  const boundary = options.owner_read_through_sequence;
  const written = await host.persist(
    state,
    () =>
      host.options.store.append_delivered_prompt(state.record.conversation_id, {
        prompt: prompt_row(first, options.mode),
        extra_prompts: rest.map((message) => prompt_row(message, options.mode)),
        model_change: change,
        lifecycle: [
          turn_fact(running.token, S.running),
          ...open_prompt_fact(host, running.token, S.started),
        ],
        composed_content_delivered: options.composed_content_delivered,
        recording_receipt: first.recording_receipt,
        extra_recording_receipts: rest.flatMap((message) =>
          message.recording_receipt ? [message.recording_receipt] : [],
        ),
        owner_read_through_sequence: boundary,
      }),
    [field_mutation(state, 'running_turn', running)],
  );
  host.note_written(state, written);
  const owner_rows = written.filter(
    (row) => row.payload.kind === 'prompt' && row.payload.sender?.kind === 'owner',
  );
  if (owner_rows.length > 0)
    state.record = new ConversationRecord({
      ...state.record,
      owner_read_through_sequence: Math.max(
        state.record.owner_read_through_sequence,
        boundary ?? Math.max(...owner_rows.map((row) => row.sequence)),
      ),
    });
  state.has_delivered_prompt = true;
  state.delivery_uncertain = false;
  // A Stop can wait for its result while a replay is accepted. It stays the owner of the ending.
  if (state.phase !== 'ending') set_phase(state, 'running');
  return change;
}
/** The sender of a queued or replayed message is gone, so its choice is remembered here. */
async function announce_started_turn(
  host: DeliveryServices,
  state: ConversationState,
  change_to_remember: ModelChangedEventPayload | null,
): Promise<void> {
  if (host.shutting_down) return;
  host.options.emit_change?.();
  if (change_to_remember)
    await host.options.on_held_model_change?.(
      state.record.conversation_id,
      change_to_remember.model,
      change_to_remember.reasoning_effort,
    );
}
/** The agent has this prompt, but no receipt says so. No sender sends it again. */
function receipt_not_saved(state: ConversationState, error: unknown): string | null {
  if (error instanceof Error && error.name === 'AbortError') throw error;
  console.error(
    `conversation ${state.record.conversation_id} delivered a prompt but could not save its receipt`,
    error,
  );
  return recorded_failure_detail(`Receipt save failed: ${error_text(error)}`);
}

/**
 * Write a prompt that never ran again, on its original turn only. False means that the agent took
 * it, but the home could not save that.
 */
export async function write_replayed_prompt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  running: RunningTurn,
  prompt: import('../record/contracts.ts').UndeliveredTurnPrompt,
  check_owner: () => void,
): Promise<boolean> {
  const { token } = running;
  const start_recorded = new Deferred<void>();
  const reservation: ReservedTurn = {
    token,
    resolved: new Deferred<void>(),
    start_recorded,
    automatic_compaction: prompt.automatic_compaction,
    automatic_notice: false,
    memory_notice_only: false,
    prompt_accepted: false,
    prompt_write_attempted: false,
    messages: [],
    mode: prompt.mode,
    shutdown_owned: false,
    shutdown_fate: null,
  };
  const release = await state.lock.acquire();
  try {
    check_owner();
    state.reserved_turn = reservation;
    // A stop must not wait for this write. The events of the turn wait for `start_recorded`.
    reservation.resolved.resolve();
  } finally {
    release();
  }
  let child = state.child;
  const selection_change = selection_change_from_wire(prompt, state.record);
  const message: Message = {
    held_prompt_id: '',
    content: prompt.sender_content,
    sender_label: prompt.sender_label,
    sender: null,
    recipient: null,
    sender_message_id: null,
    sent_at_unix_milliseconds: null,
    snapshot_sent_at_unix_milliseconds: 0,
    selection_change,
    owner_read_through_sequence: null,
    acknowledge_owner_on_failure: false,
    recovery_references: [],
    recording_receipt: null,
    queue_reason: 'requested',
    delivery_uncertain: false,
    system_generated: true,
  };
  try {
    child ??= await ensure_child(host, state, reservation, message);
    check_owner();
    const reference = state.retained_child_reference;
    if (reference !== null)
      await host.persist(state, () =>
        host.start_admission.bind_child(
          host.options.store.start_admission_database,
          token,
          reference,
        ),
      );
    host.start_admission.bind_source(token, child);
    const accepted = await host.native_operation(() =>
      child!.write_prompt(token, prompt.content, {
        sender_label: prompt.sender_label,
        sender_content: prompt.sender_content,
        sender_message_count: prompt.sender_message_count,
        mode: prompt.mode,
        selection_change,
        automatic_compaction: prompt.automatic_compaction,
      }),
    );
    const { store } = host.options;
    const linked = recipient_messages_for_turn(store.start_admission_database, token);
    const messages = linked.length ? linked : [message];
    let not_saved: { detail: string | null } | null = null;
    await state.lock.run(async () => {
      check_owner();
      const id = state.record.conversation_id;
      if (!store.is_at_intent(id, K.turn, String(token.turn_number))) return;
      const bounds = messages.flatMap((sent) => sent.owner_read_through_sequence ?? []);
      let change: ModelChangedEventPayload | null;
      try {
        change = await save_started_turn(host, state, running, messages, {
          mode: prompt.mode,
          composed_content_delivered: accepted.composed_content_delivered,
          owner_read_through_sequence: bounds.length ? Math.max(...bounds) : null,
        });
      } catch (error) {
        not_saved = { detail: receipt_not_saved(state, error) };
        // As after a normal start, the turn is unknown to the home, and its agent is replaced.
        state.running_turn = null;
        return;
      }
      await announce_started_turn(host, state, change);
    });
    if (not_saved !== null) {
      const { detail } = not_saved as { detail: string | null };
      await record_uncertainty_or_log(host, state, reservation, messages, messages, detail);
      return false;
    }
    if (accepted.agent_acceptance_proven && state.child === child)
      await host.accept_automatic_start(state, token);
    check_owner();
    return true;
  } catch (error) {
    if (error instanceof NeedsRebind) {
      host.start_admission.bind_source(token, null);
      if (child !== null) host.discard_child(state, child);
    }
    check_owner();
    throw error;
  } finally {
    if (state.reserved_turn === reservation) state.reserved_turn = null;
    reservation.resolved.resolve();
    start_recorded.resolve();
  }
}

function turn_fact(token: TurnToken, status: LifecycleFact['status']): LifecycleFact {
  return {
    kind: K.turn,
    identity: String(token.turn_number),
    turn_number: token.turn_number,
    operation: O.turn,
    status,
    provider_identity: null,
  };
}

function prompt_fact(token: TurnToken, status: LifecycleFact['status']): LifecycleFact {
  return {
    kind: K.attempt,
    identity: `prompt:${token.turn_number}`,
    turn_number: token.turn_number,
    operation: O.prompt,
    status,
    provider_identity: null,
  };
}

/** A restart can settle the prompt fact before a replay. A settled fact stays as it is. */
function open_prompt_fact(
  host: DeliveryServices,
  token: TurnToken,
  status: LifecycleFact['status'],
): readonly LifecycleFact[] {
  const fact = prompt_fact(token, status);
  return host.options.store.is_at_intent(token.conversation_id, fact.kind, fact.identity)
    ? [fact]
    : [];
}

export function new_running_turn(
  reservation: Pick<
    ReservedTurn,
    'token' | 'automatic_compaction' | 'automatic_notice' | 'memory_notice_only'
  >,
): RunningTurn {
  return {
    token: reservation.token,
    automatic_compaction: reservation.automatic_compaction,
    automatic_notice: reservation.automatic_notice,
    memory_notice_only: reservation.memory_notice_only,
    compaction_confirmed: false,
    pending_permission_ask_ids: new Set(),
    permission_provider_ids: new Map(),
    user_input_provider_ids: new Map(),
    pending_user_input_questions: new Map(),
    pending_user_input_can_decline: new Set(),
    answering_request_ids: new Set(),
    ended: false,
    callbacks_revoked: false,
    ending_is_the_cores: false,
  };
}

export async function reserve_turn(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  automatic_compaction = false,
  sender_message_ids: readonly (string | null)[] = [],
): Promise<ReservedTurn> {
  const requests = host.start_admission.requests_for(sender_message_ids);
  let number: number;
  try {
    number = await host.persist(state, () =>
      host.options.store.reserve_turn(state.record.conversation_id, requests),
    );
  } catch (error) {
    // A cancel just before this left the phase ending. A save that gave up must not keep it there.
    if (state.phase === 'ending')
      set_phase(state, state.running_turn === null ? 'idle' : 'running');
    throw error;
  }
  host.start_admission.bind(sender_message_ids, {
    conversation_id: state.record.conversation_id,
    turn_number: number,
  });
  const reserved: ReservedTurn = {
    token: { conversation_id: state.record.conversation_id, turn_number: number },
    resolved: new Deferred<void>(),
    automatic_compaction,
    automatic_notice: false,
    memory_notice_only: false,
    prompt_accepted: false,
    prompt_write_attempted: false,
    messages: [],
    mode: PromptDeliveryMode.queue,
    shutdown_owned: false,
    shutdown_fate: null,
  };
  state.model_thinking_shown_at_monotonic = 0;
  state.reserved_turn = reserved;
  set_phase(state, 'starting');
  host.mark_eligible_held(state);
  return reserved;
}

/** True when a save of this conversation gave up, or the database is unusable. */
export function save_gave_up(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): boolean {
  return state.save_failure !== null || host.options.store.database_unusable_error !== null;
}

export async function deliver_and_finalize(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  reservation: ReservedTurn,
  batch: readonly Message[],
  queued: boolean,
  drain_after_delivery_exception = true,
): Promise<PromptDeliveryFate> {
  try {
    return await deliver_and_record(
      host,
      state,
      reservation,
      batch,
      queued,
      drain_after_delivery_exception,
    );
  } catch (error) {
    if (
      (error instanceof Error && error.name === 'AbortError') ||
      host.shutting_down ||
      !host.save_gave_up(state)
    )
      throw error;
    // A save gave up partway through this delivery. Release the reservation, so the
    // conversation settles and a stop does not wait for it.
    await state.lock.run(() => {
      // Release only this delivery's own reservation, never a newer one.
      if (
        state.reserved_turn === reservation ||
        (state.reserved_turn === null && !reservation.resolved.settled)
      )
        host.abandon_reservation(state, reservation, 'idle');
      host.finish_held_deliveries(state, batch);
    });
    // The agent can have this prompt, so the sender must not hear that it was not sent.
    if (reservation.prompt_write_attempted) return new PromptDeliveryUncertain();
    throw error;
  }
}

async function deliver_and_record(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  reservation: ReservedTurn,
  batch: readonly Message[],
  queued: boolean,
  drain_after_delivery_exception: boolean,
): Promise<PromptDeliveryFate> {
  reservation.messages = batch;
  host.start_admission.bind(
    batch.map((message) => message.sender_message_id),
    reservation.token,
  );
  const promoted = queued && reservation.mode === PromptDeliveryMode.send_now;
  let delivery: DeliveryAttempt;
  try {
    await host.persist(state, () =>
      host.start_admission.persist_bindings(
        host.options.store.start_admission_database,
        reservation.token,
      ),
    );
    reservation.automatic_notice = await host.persist(state, () =>
      host.options.store.all_sender_messages_are_manager_notices(
        state.record.conversation_id,
        batch.map((message) => message.sender_message_id),
      ),
    );
    delivery = await with_recipient_attempts(
      recipient_attempts_for(
        host.options.store.start_admission_database,
        state.record.conversation_id,
        batch,
      ),
      () => deliver_prompt(host, state, reservation, batch, queued),
    );
  } catch (error) {
    if (reservation.shutdown_owned)
      return reservation.shutdown_fate ?? new PromptDeliveryUncertain();
    if (host.shutting_down) throw error;
    await host.persist(state, () =>
      host.start_admission.failed_attempt(
        host.options.store.start_admission_database,
        reservation.token,
      ),
    );
    const attempted = reservation.prompt_write_attempted ? reservation.messages : batch;
    // Python records ordinary post-write errors as possible emission, while
    // business cancellation keeps its existing path.
    if (
      error instanceof PromptWriteFailed ||
      (reservation.prompt_write_attempted && !is_shutdown_business_cancellation(error))
    ) {
      // The uncertain row keeps a capped copy of the backend's text, and the log keeps it whole.
      if (error instanceof BackendAdapterError)
        log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
      if (queued && !reservation.prompt_write_attempted)
        await host.settle_automatic_ids(
          state,
          batch.map((message) => message.sender_message_id),
        );
      await record_delivery_uncertainty(
        host,
        state,
        reservation,
        attempted,
        batch,
        error instanceof RemoteCommandUncertain
          ? (error.safe_failure_reason ?? recorded_failure_detail(error.message))
          : error instanceof BackendAdapterError
            ? recorded_failure_detail(error.message)
            : null,
      );
      return new PromptDeliveryUncertain();
    }
    if (
      (state.interrupted_session || (queued && error instanceof SessionLoadFailed)) &&
      !reservation.prompt_write_attempted
    ) {
      return state.lock.run(async () => {
        const session_missing = error instanceof SavedSessionMissing;
        // The identifier can return before this lock. Then nothing else releases the queue.
        const session_returned = session_missing && state.record.vendor_session_cursor !== null;
        state.stop_hold = session_returned
          ? null
          : session_missing
            ? 'session_missing'
            : 'load_failed';
        const drain_continues = session_returned && queued && !promoted;
        host.abandon_reservation(state, reservation, drain_continues ? 'draining' : 'idle');
        host.finish_held_deliveries(state, batch);
        const lifecycle = [
          turn_fact(reservation.token, S.unavailable),
          prompt_fact(reservation.token, S.suppressed),
        ];
        const detail = recorded_failure_detail(error instanceof Error ? error.message : null);
        const notice =
          error instanceof SessionContinuityFailed
            ? new TurnEndedEventPayload({
                ending: 'failed',
                error_summary: 'Messages remain queued. ' + detail,
              })
            : new SystemNoticeEventPayload({
                notice_text:
                  'Messages remain queued. Regular Staff could not verify the original session.' +
                  (detail ? ' ' + detail : ''),
              });
        const rows = await host.persist(state, () =>
          host.options.store.append_events(
            state.record.conversation_id,
            session_missing ? [] : [notice],
            { lifecycle },
          ),
        );
        host.note_written(state, rows);
        if (session_missing && !session_returned) await tell_missing_session_once(host, state);
        for (const message of [...batch].reverse())
          if (!message.dispatch_memory_note) host.hold_prompt(state, message, 0);
        if (session_returned && !drain_continues) host.schedule_drain(state);
        return new PromptDeliveryQueued({ queue_position: 1 });
      });
    }
    const recovery_messages = batch.filter((message) => message.recovery_references.length > 0);
    if (recovery_messages.length > 0) {
      await state.lock.run(async () => {
        for (const [index, message] of recovery_messages.entries()) {
          const rows = await host.persist(state, () =>
            host.options.store.append_events(
              state.record.conversation_id,
              [uncertain_row(message, reservation.mode)],
              {
                lifecycle:
                  index === 0
                    ? [
                        turn_fact(reservation.token, S.unavailable),
                        prompt_fact(reservation.token, S.unknown),
                      ]
                    : [],
                recording_receipt: message.recording_receipt,
              },
            ),
          );
          host.note_written(state, rows);
        }
      });
    } else if (!reservation.prompt_write_attempted) {
      // An ordinary delivery can reserve interruption context before it writes a prompt.
      // A failure before that write releases the reservation for another eligible prompt.
      await host.persist(state, () =>
        host.options.store.transition_lifecycle(state.record.conversation_id, [
          turn_fact(reservation.token, S.unavailable),
          prompt_fact(reservation.token, S.suppressed),
        ]),
      );
    }
    await state.lock.run(() => {
      if (queued) {
        state.child_is_quarantined = true;
        for (const message of [...attempted].reverse())
          if (!message.dispatch_memory_note)
            state.held_prompts.unshift({ ...message, delivery_uncertain: true });
        host.finish_held_deliveries(state, batch);
      }
      host.abandon_reservation(state, reservation, 'idle');
    });
    if (!queued || promoted) {
      if (drain_after_delivery_exception) host.schedule_drain(state);
      throw error;
    }
    return new PromptDeliveryUncertain();
  }
  if (delivery.suppression_reason !== null) {
    await host.settle_automatic_ids(
      state,
      batch.map((message) => message.sender_message_id),
    );
    await state.lock.run(() => {
      host.abandon_reservation(state, reservation, queued && !promoted ? 'draining' : 'idle');
      host.finish_held_deliveries(state, batch);
    });
    if (!queued || promoted) host.schedule_drain(state);
    return new PromptDeliverySuppressed({ reason: delivery.suppression_reason });
  }
  reservation.automatic_notice = delivery.automatic_notice;
  reservation.memory_notice_only = delivery.memory_notice_only;
  const survivors = delivery.messages.length > 0 ? delivery.messages : batch;
  // A drain credits only the successful admission envelopes returned by delivery.
  // A definite refusal returns none. The remaining refused rows never carry read credit.
  const drain_bounds = delivery.messages
    .filter((message) => message.owner_read_through_sequence !== null)
    .map((message) => message.owner_read_through_sequence!);
  const drain_read_through = drain_bounds.length > 0 ? Math.max(...drain_bounds) : null;
  let receipt_save_gave_up = false;
  let receipt_save_detail: string | null = null;
  const fate = await state.lock.run(async () => {
    if (reservation.shutdown_owned)
      return reservation.shutdown_fate ?? new PromptDeliveryUncertain();
    try {
      if (delivery.refusal_reason !== null) {
        // A message can arrive while the check runs. Retirement must not drain it past the failure.
        // With a missing identifier, the drain meets the same check and holds the queue itself.
        if (
          delivery.continuity_failed &&
          !delivery.saved_session_missing &&
          state.held_prompts.length
        )
          state.stop_hold = 'load_failed';
        const lifecycle = [
          turn_fact(reservation.token, S.unavailable),
          prompt_fact(reservation.token, S.refused),
        ];
        if (
          delivery.record_refusal ||
          queued ||
          survivors.some((message) => message.record_refusal)
        ) {
          for (let index = 0; index < survivors.length; index += 1) {
            const message = survivors[index];
            const rows = await host.persist(state, () =>
              host.options.store.append_events(
                state.record.conversation_id,
                [
                  refused_row(
                    message,
                    reservation.mode,
                    delivery.refusal_reason!,
                    delivery.refusal_detail,
                    delivery.saved_session_missing,
                  ),
                  ...(index === 0 && delivery.continuity_failed
                    ? [
                        new TurnEndedEventPayload({
                          ending: 'failed',
                          error_summary: delivery.refusal_detail,
                          saved_session_missing: delivery.saved_session_missing,
                        }),
                      ]
                    : []),
                ],
                {
                  lifecycle: index === 0 ? lifecycle : [],
                  recording_receipt: message.recording_receipt,
                  owner_read_through_sequence:
                    index !== 0
                      ? null
                      : queued && !promoted
                        ? drain_read_through
                        : message.acknowledge_owner_on_failure
                          ? message.owner_read_through_sequence
                          : null,
                },
              ),
            );
            host.note_written(state, rows);
          }
        } else {
          await host.persist(state, () =>
            host.options.store.transition_lifecycle(state.record.conversation_id, lifecycle, {
              failure_reason: recovery_refusal(delivery.refusal_reason!, delivery.refusal_detail),
            }),
          );
        }
        await host.settle_automatic_ids(
          state,
          survivors.map((message) => message.sender_message_id),
        );
        set_phase(state, queued && !promoted ? 'draining' : 'idle');
        return new PromptDeliveryRefused({ refusal_reason: delivery.refusal_reason });
      }
      const first = survivors[0];
      const owner_bounds = survivors
        .filter((message) => message.owner_read_through_sequence !== null)
        .map((message) => message.owner_read_through_sequence!);
      const boundary = queued
        ? owner_bounds.length
          ? Math.max(...owner_bounds)
          : null
        : first.owner_read_through_sequence;
      const running = new_running_turn(reservation);
      let change: ModelChangedEventPayload | null;
      try {
        change = await save_started_turn(host, state, running, survivors, {
          mode: reservation.mode,
          composed_content_delivered: delivery.composed_content_delivered,
          owner_read_through_sequence: boundary,
        });
      } catch (error) {
        receipt_save_detail = receipt_not_saved(state, error);
        receipt_save_gave_up = true;
        return new PromptDeliveryUncertain();
      }
      host.finish_held_deliveries(state, reservation.messages);
      await announce_started_turn(host, state, queued ? change : null);
      return new PromptDeliveryStarted();
    } finally {
      if (state.phase !== 'starting') {
        state.reserved_turn = null;
        reservation.resolved.resolve();
      }
    }
  });
  if (receipt_save_gave_up) {
    // The agent has this prompt, but its receipt save gave up. Record it as possibly
    // delivered, so no sender resends it.
    await record_uncertainty_or_log(
      host,
      state,
      reservation,
      survivors,
      batch,
      receipt_save_detail,
    );
    await state.lock.run(() => host.abandon_reservation(state, reservation, 'idle'));
  }
  await state.lock.run(() => host.finish_held_deliveries(state, batch));
  if (fate instanceof PromptDeliveryRefused && (!queued || promoted)) host.schedule_drain(state);
  return fate;
}

export function abandon_reservation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  reservation: ReservedTurn,
  phase: 'idle' | 'draining',
): void {
  if (state.reserved_turn === reservation) state.reserved_turn = null;
  set_phase(state, phase);
  reservation.resolved.resolve();
}

async function record_uncertainty_or_log(
  ...values: Parameters<typeof record_delivery_uncertainty>
): Promise<void> {
  const [, state] = values;
  await record_delivery_uncertainty(...values).catch((failure: unknown) =>
    console.error(
      `conversation ${state.record.conversation_id} could not record an uncertain delivery`,
      failure,
    ),
  );
}
async function record_delivery_uncertainty(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  reservation: ReservedTurn,
  batch: readonly Message[],
  settle_messages: readonly Message[] = batch,
  failure_detail: string | null = null,
): Promise<void> {
  await state.lock.run(async () => {
    for (const message of batch)
      if (message.sender_message_id !== null)
        host.start_admission.uncertain(message.sender_message_id);
    state.child_is_quarantined = true;
    state.delivery_uncertain = true;
    for (const message of batch) {
      const rows = await host.persist(state, () =>
        host.options.store.append_events(
          state.record.conversation_id,
          [uncertain_row(message, reservation.mode, failure_detail)],
          {
            lifecycle: open_prompt_fact(host, reservation.token, S.unknown),
            recording_receipt: message.recording_receipt,
          },
        ),
      );
      host.note_written(state, rows);
    }
    host.finish_held_deliveries(state, settle_messages);
    const present = new Set(state.held_prompts.map((message) => message.held_prompt_id));
    for (const message of [...batch].reverse()) {
      if (message.dispatch_memory_note) continue;
      if (message.held_prompt_id && !present.has(message.held_prompt_id))
        state.held_prompts.unshift({ ...message, delivery_uncertain: true });
    }
    set_phase(state, 'idle');
    host.mark_eligible_held(state);
    host.publish_held_prompts_changed(state);
  });
}

export async function wait_for_reservation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken | null,
  retry_later_at?: number,
): Promise<void> {
  while (state.reserved_turn && same_turn(state.reserved_turn.token, token)) {
    const recorded = state.reserved_turn.start_recorded ?? state.reserved_turn.resolved;
    if (recorded.settled || host.shutting_down) return;
    await wait_for_item(recorded.promise, retry_later_at);
  }
}
