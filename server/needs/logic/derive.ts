/**
 * Each key holds the kind, Ticket and causing occasion, so a need for an occasion never repeats
 * and a new occasion is a new key.
 */
import type { Principal } from '../../core/contracts.ts';
import type { DerivedNeed } from '../contracts.ts';
import { stageReviewer } from '../../shared/agentReviewer.ts';

export interface TicketNeedFacts {
  readonly ticket_id: string;
  readonly title: string;
  readonly stage: string;
  readonly parked_field: string | null;
  readonly holder: Principal;
  readonly supervisor: Principal | null;
  readonly holder_can_receive: boolean;
  readonly open_attempt: {
    readonly attempt_id: number;
    readonly state: string;
    readonly error_reason: string | null;
    readonly error_detail?: string | null;
    /** The attempt is a run of a command stage's command. */
    readonly runs_command: boolean;
    /** The Ticket's Worker asked for this run. */
    readonly rerun_by_worker: boolean;
    readonly opener_message_id: string | null;
    readonly resumed_by_message: boolean;
    readonly compacted_through_sequence: number | null;
  } | null;
  readonly last_closed_attempt_id: number | null;
}

/**
 * A review notice is keyed by parked field and holder, not proposal id, because proposal-id keys
 * would resend it.
 */
export function review_notice_key(ticket_id: string, parked_field: string, holder: Principal) {
  return `review_notice:${ticket_id}:${parked_field}:${holder.kind}:${holder.id}`;
}

export function step_opener_key(ticket_id: string, attempt_id: number): string {
  return `step_opener:${ticket_id}:${attempt_id}`;
}

export const STEP_ATTEMPT_STATES = ['queued', 'active', 'waiting'];

export function derive_ticket_needs(facts: TicketNeedFacts): DerivedNeed[] {
  const needs: DerivedNeed[] = [];
  if (facts.open_attempt !== null && STEP_ATTEMPT_STATES.includes(facts.open_attempt.state))
    needs.push({
      need_key: step_opener_key(facts.ticket_id, facts.open_attempt.attempt_id),
      kind: 'step_opener',
      recipient: { kind: 'ticket', id: facts.ticket_id },
      summary: null,
    });
  if (
    facts.parked_field !== null &&
    ['manager', 'chief', 'agent'].includes(facts.holder.kind) &&
    facts.holder_can_receive
  )
    needs.push({
      need_key: review_notice_key(facts.ticket_id, facts.parked_field, facts.holder),
      kind: 'review_notice',
      recipient:
        facts.holder.kind === 'agent'
          ? stageReviewer(facts.ticket_id, facts.stage, facts.holder)
          : facts.holder,
      summary: `Ticket \`${facts.ticket_id}\` (${facts.title}) filed a proposal for \`${facts.parked_field}\`.`,
    });
  // The compaction need lasts while the attempt is open, so a sent notice stays done.
  if (
    facts.open_attempt !== null &&
    (facts.open_attempt.state === 'active' || facts.open_attempt.state === 'waiting') &&
    facts.open_attempt.compacted_through_sequence !== null
  )
    needs.push({
      need_key: `memory_notice:${facts.ticket_id}:${facts.open_attempt.attempt_id}:${facts.open_attempt.compacted_through_sequence}`,
      kind: 'memory_notice',
      recipient: { kind: 'ticket', id: facts.ticket_id },
      summary: null,
    });
  const attempt = facts.open_attempt;
  if (attempt?.state === 'errored' && facts.supervisor !== null)
    needs.push({
      need_key: `error_alert:${facts.ticket_id}:${attempt.attempt_id}`,
      kind: 'error_alert',
      recipient: facts.supervisor,
      // A command's reason ends with a path, so no full stop follows it.
      summary: attempt.runs_command
        ? `The command of Ticket \`${facts.ticket_id}\` (${facts.title}) failed. \`panels ticket rerun ${facts.ticket_id}\` runs it again. Reason: ${attempt.error_reason ?? 'unknown'}`
        : attempt.error_detail
          ? `Ticket \`${facts.ticket_id}\` (${facts.title}) entered the explicit worker-error state: ${attempt.error_reason ?? 'unknown'}. ${attempt.error_detail}`
          : `Ticket \`${facts.ticket_id}\` (${facts.title}) entered the explicit worker-error state: ${attempt.error_reason ?? 'unknown'}.`,
    });
  // The Worker that asked for a rerun hears of its fail too. No other fail wakes it.
  if (attempt?.state === 'errored' && attempt.rerun_by_worker)
    needs.push({
      need_key: `error_alert:${facts.ticket_id}:${attempt.attempt_id}:worker`,
      kind: 'error_alert',
      recipient: { kind: 'ticket', id: facts.ticket_id },
      summary: `The command that you reran failed. Reason: ${attempt.error_reason ?? 'unknown'}`,
    });
  return needs;
}
