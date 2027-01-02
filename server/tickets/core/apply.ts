import { supervisor_with_id } from '../../managers/supervisors.ts';
import { end_messages_without_conversation } from '../../message_delivery/data/messages.ts';
import type { CancellationOrigin } from '../../conversation/cancellations.ts';
/**
 * The Ticket core door. Every change to a Ticket goes through `apply()`, inside the caller's
 * SQLite transaction. Each intent names one change, and its writer in `tickets/data/` holds the
 * rules for it. Nothing outside `tickets/core/` and `tickets/data/` writes a Ticket table: the
 * writer guard in `tests/ticket_behavior/writer_guard.test.ts` proves it.
 *
 * After the writer, `apply()` hands the change list to each observer, in order, in the same
 * transaction. The change list names the intent, every Ticket it changed and its time. Each
 * intent says which Tickets it names, before the write. A writer that also changes another
 * Ticket, such as a blocker that reaches Done, reports that Ticket before it writes to it. For
 * each Ticket the list carries its image before and after the write (`tickets/data/images.ts`),
 * so an observer sees what changed. Observers follow from the change list: no writer calls them.
 * They keep every view that Ticket rows feed: navigation, Signal sources, artifact links,
 * conversation history and the Ticket workspace. No SQLite trigger sits on a Ticket table.
 *
 * A Ticket change always emits the change signal, even inside a silent write of the conversation
 * record, so the mover and the screens see it.
 *
 * Reads do not need the door. Read a Ticket with the read functions of `tickets/data/`.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { announce_change_after_commit } from '../../core/database/index.ts';
import { capture_ticket_attention, HELD_BY_SETTLEMENT } from '../../notifications/attention.ts';
import * as data from '../data/index.ts';
import * as blocks from '../data/blocks.ts';
import * as repositories from '../data/repositories.ts';
import * as step_attempts from '../data/step_attempts.ts';
import { has_note, latest_decision, note_after_done_text } from '../data/decision_messages.ts';
import * as worker_setups from '../data/worker_setups.ts';
import { receive_command_result } from '../data/command_results.ts';
import { collect_changed_tickets } from '../data/changed_tickets.ts';
import { read_ticket_image, type TicketImage } from '../data/images.ts';
import * as decide from './decide.ts';
import {
  reconcile_ticket_needs,
  write_assignment_notice,
  write_completion_notice,
} from '../../needs/data.ts';
import { without_part_marks } from '../logic/proposal_parts/plain_text.ts';
import { review_handoff } from '../logic/review_transfer.ts';
import { observe_ticket_workspace } from '../../ticket_workspaces/data.ts';
import { observe_ticket_history } from '../../conversation/history/ticket_catalog.ts';
import { observe_ticket_signal_sources } from '../../conversation/publication/persistence.ts';
import { observe_ticket_artifact_links } from '../../files/catalog/links.ts';
import { observe_ticket_navigation } from '../../navigation/data/ticket_changes.ts';
import { stops_live_turn, type TicketChange as TurnChange } from '../logic/rules/turns.ts';
import type { DecisionOperationResponse } from '../contracts.ts';

type Writer = (tx: TransactionSql, ...rest: never[]) => unknown;
type Rest<F> = F extends (tx: TransactionSql, ...rest: infer R) => unknown ? R : never;
type Named = { ticket_ids: readonly string[]; now: number; actor?: Principal };

function intent<F extends Writer>(
  write: F,
  named: (args: Rest<F>, sql: ReadSql) => Named,
  created?: (result: ReturnType<F>) => string,
) {
  return { write, named, created };
}
const ticket_and_options = ([id, o]: readonly [string, { now: number }, ...unknown[]]): Named => ({
  ticket_ids: [id],
  now: o.now,
});
const waiting_tickets_and_options = (
  [project_id, { now }]: readonly [string, { now: number }, ...unknown[]],
  sql: ReadSql,
): Named => ({ ticket_ids: repositories.waiting_tickets(sql, project_id), now });
const ticket_options_and_actor = ([id, o]: readonly [
  string,
  { now: number; principal: Principal },
  ...unknown[],
]): Named => ({ ticket_ids: [id], now: o.now, actor: o.principal });
function attempt_ticket(sql: ReadSql, attempt_id: number): string[] {
  const row = sql.get<{ ticket_id: string }>(
    'SELECT ticket_id FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row ? [row.ticket_id] : [];
}
const INTENTS = {
  create: intent(
    data.create_ticket,
    ([o]) => ({ ticket_ids: [], now: o.now }),
    (ticket) => ticket.id,
  ),
  propose: intent(data.file_proposal_with_stage, ticket_and_options),
  decide: intent(decide.apply, ([id, , , actor, now]) => ({ ticket_ids: [id], now, actor })),
  sent_back_files_copied: intent(data.finish_sent_back_files, ticket_and_options),
  edit: intent(data.edit_ticket, ticket_options_and_actor),
  /** The agent that reviews ended without a decision, or could not start. */
  review_handed_over: intent(data.hand_over_review, ticket_and_options),
  backlog: intent(data.set_ticket_backlog, ticket_and_options),
  classify: intent(data.classify_ticket, ticket_options_and_actor),
  unclassify: intent(data.unclassify_ticket, ticket_options_and_actor),
  block: intent(blocks.add_ticket_block, ([blocking, blocked, now]) => ({
    ticket_ids: [blocking, blocked],
    now,
  })),
  unblock: intent(blocks.remove_ticket_block, ([blocking, blocked, now]) => ({
    ticket_ids: [blocking, blocked],
    now,
  })),
  repository_added: intent(repositories.add_ticket_repository, ticket_and_options),
  repository_removed: intent(repositories.remove_ticket_repository, ticket_and_options),
  /** Its machine said what its checkouts and pull requests are now. */
  code_read: intent(repositories.write_ticket_code, ticket_and_options),
  project_repository_given: intent(
    repositories.give_repository_to_waiting_tickets,
    waiting_tickets_and_options,
  ),
  project_repository_taken: intent(
    repositories.take_repository_from_waiting_tickets,
    waiting_tickets_and_options,
  ),
  move: intent(data.move_ticket, ticket_and_options),
  /** The machine that the Ticket moved to has its files. */
  files_arrived: intent(data.record_files_arrived, ticket_and_options),
  /** The memory read the finished work. */
  slowed_down_read: intent(data.record_what_slowed, ticket_and_options),
  /** A Worker on that machine took its first message. */
  move_note_read: intent(data.record_move_note_read, ticket_and_options),
  /** The server moved, so another machine is the home now. */
  home_moved: intent(data.relabel_ticket_after_home_move, ticket_and_options),
  delete: intent(data.delete_ticket, ticket_and_options),
  manager_tickets_handed_over: intent(data.hand_over_tickets, ([ticket_ids, o]) => ({
    ticket_ids,
    now: o.now,
    actor: o.principal,
  })),
  /** A Manager that goes still reviewed Tickets of another holder. */
  outside_reviews_returned: intent(data.return_reviews_to_supervisor, ([ticket_ids, o]) => ({
    ticket_ids,
    now: o.now,
    actor: o.principal,
  })),
  manager_project_changed: intent(data.follow_manager_project, ([manager_id, { now }], sql) => ({
    ticket_ids: sql
      .all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [manager_id])
      .map((row) => row.id),
    now,
  })),
  /** The Tickets stop with their Manager, or come back with it. */
  manager_archive_changed: intent(data.follow_manager_archive, ([manager_id, { now }], sql) => ({
    ticket_ids: sql
      .all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [manager_id])
      .map((row) => row.id),
    now,
  })),
  employee_configuration: intent(data.write_employee_configuration, ticket_and_options),
  conversation_started: intent(data.write_ticket_conversation_start, ticket_and_options),
  /** The User went back to an older guidance of a stage of this Worker type. */
  guidance_taken_back: intent(data.take_back_guidance, ([worker_type, o], sql) => ({
    ticket_ids: data.tickets_with_guidance(sql, worker_type, o),
    now: o.now,
  })),
  stages_put_in_files: intent(data.put_stages_in_files, ticket_and_options),
  /** A message told the Worker which stages the Ticket has. */
  stages_told: intent(data.record_told_stages, ticket_and_options),
  conversation_start_removed: intent(data.remove_ticket_conversation_start, ticket_and_options),
  conversation_link_cleared: intent(data.clear_ticket_conversation_link, ticket_and_options),
  last_chosen_configuration: intent(
    data.write_ticket_last_chosen_configuration,
    ticket_and_options,
  ),
  start_step: intent(data.start_queued_step, ticket_and_options),
  opener_dispatched: intent(step_attempts.opener_dispatched, ([attempt_id, now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_not_sent: intent(step_attempts.opener_not_sent, ([attempt_id, now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_outcome: intent(step_attempts.settle_opener, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  unsent_openers_released: intent(step_attempts.release_unsent_openers, ([now]) => ({
    ticket_ids: [],
    now,
  })),
  step_failed: intent(step_attempts.fail_attempt, ([ticket_id, , , now]) => ({
    ticket_ids: [ticket_id],
    now,
  })),
  // The agent runner's reports on the turn an attempt follows, each stamped with the attempt.
  attempt_started: intent(step_attempts.attempt_started, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_waiting: intent(step_attempts.attempt_waiting, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  // A turn completed while the attempt held unread notes.
  notes_after_turn: intent(step_attempts.settle_notes_after_turn, ([attempt_id, now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_failed: intent(step_attempts.attempt_failed, ([attempt_id, , , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  conversation_compacted: intent(
    step_attempts.conversation_compacted,
    ([attempt_id, , , now], sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  attempt_interrupted: intent(step_attempts.attempt_interrupted, ([attempt_id, , , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  // A command run's result, by its attempt: a proposal, a fail or a resume.
  command_run_ended: intent(receive_command_result, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  /** The User did not allow the command, so it does not start. */
  command_refused: intent(step_attempts.command_failed, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  resume_delivery_settled: intent(
    step_attempts.settle_resume_attempt,
    ([attempt_id, , , , now], sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  // Delivery proved that the old Worker stopped, or a command stage runs its command again.
  worker_restarted: intent(data.restart_worker_step, ticket_and_options),
  worker_setup_declared: intent(worker_setups.declare_worker_setup, ticket_and_options),
  worker_setup_closed: intent(worker_setups.close_worker_setup, ticket_and_options),
  integrity_recorded: intent(data.record_integrity_error, ticket_and_options),
} as const;

type Intents = typeof INTENTS;
export type TicketIntent = keyof Intents;

export interface ChangedTicket {
  readonly ticket_id: string;
  readonly before: TicketImage | null;
  readonly after: TicketImage | null;
}

export interface TicketChange {
  readonly intent: TicketIntent;
  readonly ticket_ids: readonly string[];
  readonly tickets: readonly ChangedTicket[];
  readonly now: number;
  readonly actor: Principal | null;
  readonly turn_stop_origin: CancellationOrigin | null;
}
export type TicketObserver = (tx: TransactionSql, change: TicketChange) => void;

/**
 * A saved Ticket that no longer loads keeps its needs and attention, because its stored values
 * may not parse.
 */
function loads(ticket: ChangedTicket): boolean {
  return !ticket.after?.integrity_error_reason;
}

function assignee(image: TicketImage): Principal {
  return supervisor_with_id(image.manager_id);
}

const observe_ticket_needs: TicketObserver = (tx, change) => {
  for (const ticket of change.tickets) {
    if (!loads(ticket)) continue;
    const { before, after } = ticket;
    reconcile_ticket_needs(tx, ticket.ticket_id, change.now, {
      turn_stop_origin: change.turn_stop_origin,
      handoff: review_handoff(before, after, change.actor),
      actor: change.actor,
    });
    if (before === null || after === null) continue;
    const from = assignee(before);
    const to = assignee(after);
    const only_kept = change.intent === 'manager_tickets_handed_over' && after.stage === 'done';
    if ((from.kind !== to.kind || from.id !== to.id) && !only_kept)
      write_assignment_notice(tx, {
        ticket_id: ticket.ticket_id,
        from,
        to,
        actor: change.actor,
        now: change.now,
      });
    if (before.stage === after.stage) continue;
    const updated = data.read_ticket(tx, ticket.ticket_id);
    const end = updated.workflow.stages.find((stage) => stage.id === updated.stage);
    if (!end?.is_terminal) continue;
    end_messages_without_conversation(tx, { kind: 'ticket', id: updated.id }, 'discarded');
    const field = updated.workflow.stages.find((stage) => stage.id === before.stage)?.gating_field;
    if (field == null) continue;
    const decision = latest_decision(tx, updated);
    write_completion_notice(tx, {
      note: has_note(decision) ? note_after_done_text(updated, decision) : null,
      ticket_id: updated.id,
      title: updated.title,
      stage: end.label,
      recipient: to,
      actor: updated.field_approvals[field]?.principal ?? null,
      body: without_part_marks(updated.id, updated.field_values[field] ?? ''),
      now: change.now,
    });
  }
};

/** What a Ticket that leaves a settled Manager brings back to Review. */
function returning_attention(
  tx: TransactionSql,
  intent: TicketIntent,
  { before, after }: ChangedTicket,
): readonly string[] {
  if (intent === 'manager_archive_changed') return HELD_BY_SETTLEMENT;
  if (before === null || after === null || before.manager_id === after.manager_id) return [];
  const from = tx.get<{ settled: number }>('SELECT settled FROM managers WHERE id=?', [
    before.manager_id,
  ]);
  if (!from?.settled) return [];
  // The move can give the User a review that a Manager held. That one is new to the User.
  const owner_held = JSON.parse(before.ceiling_holder).kind === 'owner';
  return HELD_BY_SETTLEMENT.filter((kind) => kind !== 'awaiting_approval' || owner_held);
}

const observe_ticket_attention: TicketObserver = (tx, change) => {
  for (const ticket of change.tickets)
    if (loads(ticket))
      capture_ticket_attention(
        tx,
        ticket.ticket_id,
        change.now,
        undefined,
        returning_attention(tx, change.intent, ticket),
      );
};

/**
 * The turn rule's name for what an intent did, when a decision did it in this call. A replayed
 * decision returns its saved receipt and changes nothing. Restart, move and delete stop their
 * conversation through their own paths, so the mover has nothing to carry for them. A
 * command run needs no rule here: the mover stops any run whose attempt is no longer active.
 */
function turn_change(intent: TicketIntent, result: unknown): TurnChange | null {
  if (intent !== 'decide') return null;
  const response = result as DecisionOperationResponse;
  const receipt = response.receipt;
  const command = decide.decided_in_this_call(response);
  if (receipt === null || receipt.outcome !== 'applied' || command === undefined) return null;
  if (receipt.decision === 'send_back')
    return command.message != null || command.attachments?.length ? null : 'send_back';
  return receipt.transition?.stage === 'done' ? 'done' : 'accept';
}

/**
 * The `apply()` observer that moves the revision an open Ticket workspace reads, for every Ticket
 * a write changed. A new or removed blocker changes the blocked Ticket, so its revision moves too.
 */
const observe_ticket_resource_versions: TicketObserver = (tx, change) => {
  for (const { ticket_id } of change.tickets)
    tx.run(
      "INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('workspace-ticket',?,1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1",
      [ticket_id],
    );
};

/** The observers, in the order they run. Attention runs first. */
const OBSERVERS: readonly TicketObserver[] = [
  observe_ticket_attention,
  observe_ticket_needs,
  observe_ticket_workspace,
  observe_ticket_history,
  observe_ticket_signal_sources,
  observe_ticket_artifact_links,
  observe_ticket_navigation,
  observe_ticket_resource_versions,
];

export function apply<K extends TicketIntent>(
  tx: TransactionSql,
  intent: K,
  ...args: Rest<Intents[K]['write']>
): ReturnType<Intents[K]['write']> {
  const entry = INTENTS[intent] as unknown as {
    write: (tx: TransactionSql, ...rest: unknown[]) => ReturnType<Intents[K]['write']>;
    named: (args: unknown[], sql: ReadSql) => Named;
    created?: (result: unknown) => string;
  };
  const named = entry.named(args, tx);
  const before = new Map<string, TicketImage | null>();
  const take_before = (ticket_id: string) => {
    if (!before.has(ticket_id)) before.set(ticket_id, read_ticket_image(tx, ticket_id));
  };
  for (const ticket_id of named.ticket_ids) take_before(ticket_id);
  const { result, ticket_ids } = collect_changed_tickets(take_before, () =>
    entry.write(tx, ...args),
  );
  const created = entry.created?.(result);
  // A writer that adds a blocker to the new Ticket reports it after the insert.
  if (created !== undefined) before.set(created, null);
  const ids = [
    ...new Set([...named.ticket_ids, ...(created === undefined ? [] : [created]), ...ticket_ids]),
  ];
  const turn = turn_change(intent, result);
  const change: TicketChange = {
    intent,
    ticket_ids: ids,
    tickets: ids.map((ticket_id) => ({
      ticket_id,
      before: before.get(ticket_id) ?? null,
      after: read_ticket_image(tx, ticket_id),
    })),
    now: named.now,
    actor: named.actor ?? null,
    turn_stop_origin:
      turn !== null && stops_live_turn(turn)
        ? {
            reason: turn === 'done' ? 'ticket_completed' : 'ticket_sent_back',
            principal: named.actor,
            subsystem: 'worker_mover',
          }
        : null,
  };
  for (const observe of OBSERVERS) observe(tx, change);
  if (change.ticket_ids.length > 0) announce_change_after_commit(tx);
  return result;
}
