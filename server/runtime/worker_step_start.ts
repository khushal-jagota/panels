import type { Principal } from '../core/contracts.ts';
import { actor_name } from '../agent_identity/data.ts';
import { WORKER_STEP_SENDER_LABEL, type StepDecision } from '../conversation/events.ts';
import type { DecisionCommand, Ticket } from '../tickets/contracts.ts';
import { recipient_lifecycle } from '../message_delivery/data/lifecycles.ts';
import { apply } from '../tickets/core/apply.ts';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import type { UserDecisionStart } from '../conversation/start_admission/contracts.ts';
/**
 * The per-Ticket start of a Worker step: one guarded write that makes the queued Step Attempt
 * active, start or reuse the Ticket's conversation, compose the opener with the attempt's
 * decision notes, send. The mover calls it for each open step opener, and an
 * explicit start calls it directly.
 */
import { ConversationStartAborted, observe_conversation_operation } from './abort.ts';
import { automatic_ticket_admitted } from './automatic_work.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import {
  PromptDeliveryStarted,
  PromptDeliveryQueued,
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  type PromptDeliveryFate,
  type ConversationSystem,
} from '../conversation/contracts.ts';
import { text_message_content, type MessagePiece } from '../conversation/message_content.ts';
import { MAX_CONVERSATION_IMAGE_BYTES } from '../conversation/file_validation.ts';
import type { CheckedAttachmentUpload } from '../conversation/attachment_uploads/contracts.ts';
import { decision_attachment_admission } from './decision_attachment_admission.ts';
import {
  conversation_message_content,
  inline_image_budget,
  type SentPiece,
} from '../conversation/http.ts';
import type { ConversationMessageFiles } from '../conversation/message_files.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { WorkerTypeRegistry } from '../worker_types/registry.ts';
import * as tickets_data from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { has_note } from '../tickets/data/decision_messages.ts';
import { has_current_filed_text } from '../tickets/data/filed_texts.ts';
import { stage_ownership_mode } from '../tickets/logic/rules/stages.ts';
import * as conversation_start from './conversation_start.ts';
import * as worker_memory from './worker_memory.ts';
import * as needs from '../needs/data.ts';
import { can_execute_machine, machine_was_away_since } from '../tickets/locale_configuration.ts';
import * as worker_step_readiness from './worker_step_readiness.ts';
import { latest_ended_stage_run } from '../command_runs/home.ts';
import {
  compose_worker_step_prompt,
  mid_step_memory_loss_prompt,
} from './logic/worker_step_prompt.ts';
export type WorkerStepDeliveryFate =
  'started' | 'queued' | 'injected' | 'refused' | 'uncertain' | 'suppressed';
export class WorkerStepStartResult {
  readonly started: boolean;
  readonly delivery_fate: WorkerStepDeliveryFate | null;
  constructor(options: { started: boolean; delivery_fate?: WorkerStepDeliveryFate | null }) {
    this.started = options.started;
    this.delivery_fate = options.delivery_fate ?? null;
    if (this.started !== ['started', 'queued', 'injected'].includes(this.delivery_fate ?? '')) {
      throw new Error('started must match the delivery fate');
    }
  }
  static from_delivery_fate(fate: PromptDeliveryFate): WorkerStepStartResult {
    if (fate instanceof PromptDeliveryStarted)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'started' });
    if (fate instanceof PromptDeliveryQueued)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'queued' });
    if (fate instanceof PromptDeliveryInjected)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'injected' });
    if (fate instanceof PromptDeliveryRefused)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'refused' });
    if (fate instanceof PromptDeliverySuppressed)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'suppressed' });
    if (fate instanceof PromptDeliveryUncertain)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'uncertain' });
    throw new Error('unknown delivery fate');
  }
}
export interface WorkerStepStartOptions {
  automatic_tickets_created_after?: number;
  signal?: AbortSignal;
  connect_database: () => Database;
  conversation_system: ConversationSystem;
  worker_type_registry: WorkerTypeRegistry;
  now: () => number;
  /** Keeps the pictures and files that travel with a decision. */
  message_files?: ConversationMessageFiles;
  /** The existing upload owner pins and adopts files from accepted decisions. */
  upload_service?: AttachmentUploadService;
}
/**
 * What the opener's decision notes record about their decisions, for its prompt row. The record
 * stops at a note whose decide operation is missing: its words and the rest stay in the brief.
 */
function step_decisions(
  sql: ReadSql,
  ticket: Ticket,
  feedback: readonly {
    model_text: string;
    decision: { command_json: string; actor_kind: Principal['kind']; actor_id: string } | undefined;
  }[],
): StepDecision[] {
  const recorded: StepDecision[] = [];
  for (const row of feedback) {
    if (row.decision === undefined) break;
    const command = JSON.parse(row.decision.command_json) as Partial<DecisionCommand> & {
      expected_proposal_revision?: number;
    };
    if (command.decision === undefined || command.field === undefined) break;
    const decided_by = { kind: row.decision.actor_kind, id: row.decision.actor_id } as Principal;
    const proposal_id = command.proposal_id ?? command.expected_proposal_revision ?? null;
    recorded.push({
      decision: command.decision,
      field_label:
        ticket.workflow.fields.find((field) => field.id === command.field)?.label ?? command.field,
      proposal_id: proposal_id === null ? null : Number(proposal_id),
      decided_by,
      decided_by_label: actor_name(sql, decided_by),
      note: command.message ? command.message : null,
      attachment_count: command.attachments?.length ?? 0,
      worker_text: row.model_text,
    });
  }
  return recorded;
}
/** The pictures and files a saved decision command carries. */
function decision_attachments(command_json: string | null): SentPiece[] {
  if (command_json === null) return [];
  const command = JSON.parse(command_json) as { attachments?: SentPiece[] };
  return command.attachments ?? [];
}
/** A delivery fate as the step owner reads it. */
function opener_outcome(fate: PromptDeliveryFate): step_attempts.StepOpenerOutcome {
  if (fate instanceof PromptDeliveryRefused)
    return { kind: 'refused', reason: fate.refusal_reason };
  if (fate instanceof PromptDeliverySuppressed)
    return { kind: 'discarded', reason: fate.reason ?? null };
  if (fate instanceof PromptDeliveryUncertain) return { kind: 'uncertain' };
  if (fate instanceof PromptDeliveryStarted) return { kind: 'delivered' };
  if (fate instanceof PromptDeliveryInjected) return { kind: 'joined' };
  return { kind: 'accepted' };
}
/** The last failure logged for each Ticket. The same one is not logged again until a start. */
const logged_failures = new Map<string, string>();
function log_failure(ticket_id: string, failure: string, ...line: unknown[]): void {
  if (logged_failures.get(ticket_id) !== failure) console.error(...line);
  logged_failures.set(ticket_id, failure);
}
/** The decision of the User that the next opener of this Ticket brings, if there is one. */
export function user_decision_start(sql: ReadSql, ticket: Ticket): UserDecisionStart | undefined {
  const decided_at = step_attempts.user_decision_to_deliver_at(sql, ticket);
  return decided_at === null
    ? undefined
    : { waited_for_machine: machine_was_away_since(sql, decided_at * 1000, ticket.machine_id) };
}
export async function start_ready_worker_step(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<WorkerStepStartResult> {
  return options.conversation_system.write_admission.lease('save', async (admitted) => {
    if (!admitted) return new WorkerStepStartResult({ started: false });
    if (
      !options
        .connect_database()
        .read((sql) =>
          automatic_ticket_admitted(sql, ticket_id, options.automatic_tickets_created_after),
        )
    )
      return new WorkerStepStartResult({ started: false });
    return _admitted_start_ready_worker_step(ticket_id, options);
  });
}
async function _admitted_start_ready_worker_step(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<WorkerStepStartResult> {
  // The connection capability is borrowed. Its application owner closes it.
  const database = options.connect_database();
  const system = options.conversation_system;
  const starts = system.start_admission;
  let automatic_identity: string | null = null;
  let automatic_sent = false;
  try {
    return await conversation_start.conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      if (
        database.read((sql) => recipient_lifecycle(sql, { kind: 'ticket', id: ticket_id }).retiring)
      )
        return new WorkerStepStartResult({ started: false });
      // A decision of the User starts at once. One that waited for its machine goes through the line.
      const user_decision = database.read((sql) => user_decision_start(sql, ticket));
      // A busy conversation does not hold the step back. The opener goes in Queue mode, so the
      // conversation holds it until the turn ends, and delivery drops it if its attempt ended.
      let conversation_id = ticket.conversation_id;
      const conversation_is_running =
        conversation_id !== null &&
        (await observe_conversation_operation(
          () => system.is_running(conversation_id!),
          options.signal,
        ));
      const program_runs =
        conversation_id !== null &&
        (await observe_conversation_operation(
          () => system.agent_program_runs(conversation_id!),
          options.signal,
        ));
      if (
        database.read((sql) =>
          conversation_start.configured_ticket_execution_refusal(database, sql, ticket),
        ) !== null
      ) {
        starts?.finish_unbound(`worker-preparation:${ticket.id}`);
        return new WorkerStepStartResult({ started: false });
      }
      if (
        !database.read((sql) =>
          worker_step_readiness.is_ready_for_worker_step(sql, ticket, {
            worker_type_definition: ticket.workflow,
          }),
        )
      )
        return new WorkerStepStartResult({ started: false });
      if (starts && !program_runs) {
        automatic_identity = `worker-preparation:${ticket.id}`;
        if (
          !starts.try_start(
            {
              identity: automatic_identity,
              work_class: 'worker',
              destination: ticket.machine_id,
            },
            user_decision,
          )
        ) {
          automatic_identity = null;
          return new WorkerStepStartResult({ started: false });
        }
      }
      const started = database.write((sql) =>
        apply(sql, 'start_step', ticket_id, {
          // The stage can change between the mover's choice of this start and the lock.
          readiness_check: (sql, current, checked) =>
            stage_ownership_mode(current.stage, checked) !== 'command' &&
            worker_step_readiness.is_ready_for_worker_step(sql, current, checked),
          now: options.now(),
        }),
      );
      if (started === null) return new WorkerStepStartResult({ started: false });
      const claimed = started.ticket;
      const attempt_id = started.attempt_id;
      const paired_opener =
        stage_ownership_mode(claimed.stage, { worker_type_definition: claimed.workflow }) ===
        'user';
      const sender_message_id = started.opener_message_id;
      const note = database.read((sql) => step_attempts.decisions_to_bring(sql, claimed)).at(-1);
      const joins_running_turn = conversation_is_running && note !== undefined;
      const request = {
        identity: sender_message_id,
        work_class: 'worker' as const,
        destination: claimed.machine_id,
      };
      let dispatch_admitted = true;
      if (starts && program_runs) {
        // A program that runs needs no place. If it stops before delivery, the opener asks for one.
        starts.finish_unbound(`worker-preparation:${ticket.id}`);
        starts.register_queued(request, user_decision);
        automatic_identity = sender_message_id;
      } else if (starts && automatic_identity !== null) {
        dispatch_admitted = starts.transfer(automatic_identity, request);
        automatic_identity = sender_message_id;
      }
      if (!dispatch_admitted) {
        database.write((sql) => apply(sql, 'opener_not_sent', attempt_id, options.now()));
        return new WorkerStepStartResult({ started: false });
      }
      let fate: PromptDeliveryFate;
      let admitted = false;
      const feedback_identity_prefix = `${sender_message_id}|decision|`;
      const upload_checks: CheckedAttachmentUpload[] = [];
      const inline_budget = { remaining: MAX_CONVERSATION_IMAGE_BYTES };
      try {
        // The attempt's decision notes go first, each with the pictures and files its decide
        // operation carried. The opener's prompt row records who decided what.
        const feedback = database.read((sql) =>
          step_attempts.decision_notes(sql, attempt_id).map((note) => ({
            decision_id: note.operation_id,
            model_text: note.text,
            decision: sql.get<{
              command_json: string;
              actor_kind: Principal['kind'];
              actor_id: string;
            }>(
              'SELECT command_json,actor_kind,actor_id FROM api_operations WHERE operation_id=? AND ticket_id=?',
              [note.operation_id, ticket_id],
            ),
          })),
        );
        const recorded_decisions = database.read((sql) => step_decisions(sql, claimed, feedback));
        const delivered = await conversation_start.send_to_ticket_conversation(
          system,
          database,
          ticket_id,
          async (sending_into) => {
            inline_budget.remaining = inline_image_budget(
              feedback.flatMap((row) => decision_attachments(row.decision?.command_json ?? null)),
            ).remaining;
            // Read the complete current Brief after any wait for conversation setup.
            const prompt = database.read((sql) => {
              const current_ticket = tickets_data.read_ticket(sql, ticket_id);
              const stages = claimed.workflow.stages;
              const before =
                stages[stages.findIndex((stage) => stage.id === current_ticket.stage) - 1];
              return compose_worker_step_prompt(current_ticket, {
                worker_type_definition: claimed.workflow,
                resume_reason: step_attempts.resume_reason(sql, attempt_id),
                last_decision_has_note: has_note(
                  step_attempts.current_decision(sql, current_ticket),
                ),
                has_last_text: has_current_filed_text(sql, current_ticket),
                previous_command_run:
                  before?.ownership_mode === 'command'
                    ? latest_ended_stage_run(sql, ticket_id, before.id)
                    : null,
              });
            });
            const text = text_message_content(
              [
                ...feedback.map((row) => row.model_text),
                ...(joins_running_turn
                  ? [
                      `This note came during your turn. Name it when you file: --read-note ${note.proposal_id}.`,
                    ]
                  : []),
                prompt.model_text,
              ].join('\n\n'),
            );
            // Pictures and files that came with a decision go after the words, in the order sent.
            const attachments: MessagePiece[] = [];
            for (const row of feedback) {
              if (!row.decision) continue;
              const sent = decision_attachments(row.decision.command_json);
              if (sent.length === 0) continue;
              if (options.message_files === undefined)
                throw new Error('decision attachments need the conversation file service');
              attachments.push(
                ...(await conversation_message_content(options.message_files, sending_into, sent, {
                  sender_message_id: feedback_identity_prefix + row.decision_id,
                  attachment_admission: decision_attachment_admission(
                    options.upload_service,
                    ticket_id,
                    row.decision_id,
                    { kind: row.decision.actor_kind, id: row.decision.actor_id },
                    sent,
                    upload_checks,
                    inline_budget,
                  ),
                })),
              );
            }
            return [...text, ...attachments];
          },
          {
            conversation_id: claimed.conversation_id,
            created_conversation_id: conversation_start.new_conversation_id(),
            sender_label: WORKER_STEP_SENDER_LABEL,
            // A decision with a note changes the work of the turn that runs. Any other opener waits.
            mode: joins_running_turn ? 'steer' : 'queue',
            sender_message_id,
            step_decisions: recorded_decisions,
            recording_receipt: {
              sender_id: '',
              submission_id: sender_message_id,
              in_admission: (tx) => {
                apply(tx, 'opener_dispatched', attempt_id, options.now());
              },
              admitted: () => {
                admitted = true;
              },
            },
            worker_type_registry: options.worker_type_registry,
            retain_definite_start_refusal: !paired_opener,
            now: options.now(),
            signal: options.signal,
          },
        );
        conversation_id = delivered.conversation_id;
        fate = delivered.fate;
        for (const checked of upload_checks) {
          if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
            options.upload_service!.retain_for_retry(checked);
          else
            options.upload_service!.finish(
              checked,
              fate instanceof PromptDeliveryUncertain ? 'uncertain' : 'accepted',
            );
        }
        automatic_sent = true;
      } catch (error) {
        for (const checked of upload_checks) options.upload_service!.finish(checked, 'uncertain');
        if (error instanceof ConversationStartAborted || is_shutdown_business_cancellation(error))
          throw error;
        log_failure(
          ticket_id,
          String(error),
          `worker step could not be started (ticket=${ticket_id} conversation=${conversation_id})`,
          error,
        );
        // Once admitted, the recipient ledger owns the opener and settles its outcome, which
        // reaches the step owner from there. Before admission, nothing was sent.
        if (!admitted)
          database.write((sql) =>
            needs.settle_opener_or_wait(sql, ticket_id, options.now(), () =>
              apply(sql, 'opener_not_sent', attempt_id, options.now()),
            ),
          );
        return new WorkerStepStartResult({ started: false });
      }
      if (starts && automatic_identity !== null) {
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
          starts.finish(automatic_identity);
        else if (fate instanceof PromptDeliveryUncertain) starts.uncertain(automatic_identity);
      }
      if (fate instanceof PromptDeliveryRefused)
        log_failure(
          ticket_id,
          fate.refusal_reason,
          `worker step send was refused (ticket=${ticket_id} conversation=${conversation_id} reason=${fate.refusal_reason})`,
        );
      if (fate instanceof PromptDeliveryUncertain)
        console.error(
          `worker step delivery was uncertain (ticket=${ticket_id} conversation=${conversation_id})`,
        );
      database.write((sql) =>
        needs.settle_opener_or_wait(sql, ticket_id, options.now(), () =>
          apply(sql, 'opener_outcome', attempt_id, opener_outcome(fate), options.now()),
        ),
      );
      const result = WorkerStepStartResult.from_delivery_fate(fate);
      if (result.started) logged_failures.delete(ticket_id);
      return result;
    }, options.signal);
  } finally {
    if (starts && automatic_identity !== null && !automatic_sent)
      starts.finish_unbound(automatic_identity);
  }
}

/**
 * Send a Ticket's open memory notice: the mover's runner for a `memory_notice` need. The notice
 * steers into the running turn, or starts one. It is sent at most once: the need is done when the
 * runner takes it. An answer that already waits for the Worker postpones it.
 */
export async function tell_a_worker_it_lost_its_memory(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<boolean> {
  return options.conversation_system.write_admission.lease('save', async (admitted) => {
    if (!admitted) return false;
    const database = options.connect_database();
    if (
      !database.read((sql) =>
        automatic_ticket_admitted(sql, ticket_id, options.automatic_tickets_created_after),
      )
    )
      return false;
    return conversation_start.conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      const conversation_id = ticket.conversation_id;
      if (
        conversation_id === null ||
        !database.read((sql) => can_execute_machine(ticket.machine_id, sql)) ||
        database.read((sql) => recipient_lifecycle(sql, { kind: 'ticket', id: ticket_id }).retiring)
      )
        return false;
      if (
        worker_memory.an_answer_is_already_waiting(
          await observe_conversation_operation(
            () => options.conversation_system.sender_message_ids_awaiting_outcome(conversation_id),
            options.signal,
          ),
        )
      )
        return false;
      const sender_message_id = worker_memory.new_memory_notice_message_id();
      if (
        !database.write((tx) =>
          needs.take_memory_notice(tx, ticket_id, sender_message_id, options.now()),
        )
      )
        return false;
      try {
        const delivered = await conversation_start.send_to_ticket_conversation(
          options.conversation_system,
          database,
          ticket_id,
          text_message_content(
            mid_step_memory_loss_prompt(
              ticket,
              database.read((sql) => has_current_filed_text(sql, ticket)),
            ),
          ),
          {
            conversation_id,
            sender_label: WORKER_STEP_SENDER_LABEL,
            mode: 'steer',
            sender_message_id,
            worker_type_registry: options.worker_type_registry,
            now: options.now(),
            signal: options.signal,
          },
        );
        return !(
          delivered.fate instanceof PromptDeliveryRefused ||
          delivered.fate instanceof PromptDeliverySuppressed
        );
      } catch (error) {
        if (error instanceof ConversationStartAborted || is_shutdown_business_cancellation(error))
          throw error;
        console.error(
          `memory-loss notice could not be sent (ticket=${ticket_id} conversation=${conversation_id})`,
          error,
        );
        return false;
      }
    }, options.signal);
  });
}
